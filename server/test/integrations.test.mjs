import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { translate } from '../src/i18n/index.js';
import { RoomBook } from '../src/discovery/names.js';
import { IntegrationRegistry, applyProfiles, compileProfile, loadProfiles, unitsOf } from '../src/integrations/index.js';
import { IoBrokerSource } from '../src/iobroker.js';
import { fakeAdapter } from './fixtures/fake-adapter.mjs';

const { profiles } = loadProfiles();
const profile = (id) => profiles.find((p) => p.id === id);

/**
 * A discovery context over the given states (id -> common info) and values (for names read at runtime).
 *
 * @param {Record<string, object>} states common info of the states by id
 * @param {Record<string, unknown>} [values] current values of the states by id
 * @returns {{ctx: object, devices: object[]}}
 */
function context(states, values = {}) {
  const byId = new Map(Object.entries(states).map(([id, common]) => [id, { ...common, id }]));
  const t = (key, vals) => translate('en', key, vals);
  const devices = [];
  const ctx = {
    byId,
    rooms: new RoomBook(t),
    add: (device, room) => devices.push({ ...device, room: room.room }),
    read: async (id) => values[id],
    t,
  };
  return { ctx, devices };
}

test('the built-in profiles are valid and cover the generic areas', () => {
  assert.deepEqual(profiles.map((p) => p.id).sort(), ['daikin-cloud', 'e3dc-rscp', 'mqtt-weatherman', 'navimow']);
  const areas = new Set(profiles.flatMap((p) => p.categories));
  for (const area of ['mower', 'pv', 'heatpump', 'climate', 'weatherStation']) {
    assert.ok(areas.has(area), area);
  }
  for (const p of profiles) {
    assert.ok(p.vendor && p.adapter, p.id);
  }
});

test('a lawn mower profile maps the datapoints of each unit, reads the name and names the instance connection', async () => {
  const base = 'navimow.0.ABC123';
  const { ctx, devices } = context(
    {
      [`${base}.status.vehicleState`]: {},
      [`${base}.status.battery`]: {},
      [`${base}.remote.start`]: {},
      [`${base}.remote.refresh`]: {},
      'navimow.0.info.connection': {},
      'navimow.1.XYZ.status.battery': {},
    },
    { [`${base}.general.name`]: 'Rasenrudi' },
  );
  assert.deepEqual(unitsOf(profile('navimow'), ctx.byId), [{ base, instance: 'navimow.0' }]);
  const result = await applyProfiles([profile('navimow')], ctx);
  assert.deepEqual(devices, [
    {
      id: 'navimow_0_abc123',
      type: 'mower',
      name: 'Rasenrudi',
      states: {
        state: `${base}.status.vehicleState`,
        battery: `${base}.status.battery`,
        start: `${base}.remote.start`,
        refresh: `${base}.remote.refresh`,
        online: 'navimow.0.info.connection',
      },
      options: {},
      room: translate('en', 'names.garden'),
    },
  ]);
  assert.deepEqual(result.found, [{ id: 'navimow', vendor: 'Segway Navimow', adapter: 'navimow', areas: ['mower'], units: 1, devices: 1 }]);
});

test('a PV profile provides the energy section of the first unit, with its sign conventions', async () => {
  const { ctx, devices } = context({ 'e3dc-rscp.1.EMS.POWER_PV': {}, 'e3dc-rscp.0.EMS.POWER_PV': {}, 'e3dc-rscp.0.EMS.BAT_SOC': {} });
  const { energy } = await applyProfiles([profile('e3dc-rscp')], ctx);
  assert.deepEqual(energy, {
    enabled: true,
    batteryInvert: true,
    gridInvert: false,
    states: { production: 'e3dc-rscp.0.EMS.POWER_PV', batterySoc: 'e3dc-rscp.0.EMS.BAT_SOC' },
  });
  assert.deepEqual(devices, []);
});

test('heat pump and air conditioner templates build modes, setpoints and options from the objects', async () => {
  const unit = 'daikin-cloud.0.11111111-2222-3333-4444-555555555555';
  const ac = 'daikin-cloud.0.aaaaaaaa-2222-3333-4444-555555555555';
  const dhw = `${unit}.domesticHotWaterTank.temperatureControl.operationModes.heating.setpoints.domesticHotWaterTemperature`;
  const { ctx, devices } = context(
    {
      [`${unit}.climateControlMainZone.onOffMode`]: {},
      [`${unit}.climateControlMainZone.operationMode`]: { states: { 0: 'heating', 1: 'cooling' } },
      [`${unit}.domesticHotWaterTank.onOffMode`]: {},
      [dhw]: { min: 40, max: 60 },
      [`${ac}.climateControl.onOffMode`]: {},
      [`${ac}.climateControl.operationMode`]: { states: { 0: 'heating', 1: 'turbo' } },
      [`${ac}.climateControl.temperatureControl.operationModes.heating.setpoints.roomTemperature`]: {},
    },
    { [`${ac}.climateControl.name`]: 'Bedroom' },
  );
  await applyProfiles([profile('daikin-cloud')], ctx);
  const climate = devices.find((d) => d.type === 'climate');
  const heatpump = devices.find((d) => d.type === 'heatpump');
  assert.equal(climate.name, translate('en', 'discovery.airConditionerNamed', { name: 'Bedroom' }));
  assert.equal(climate.room, 'Bedroom');
  assert.deepEqual(climate.options.modes, [
    { value: '0', label: translate('en', 'names.modeHeat'), icon: 'flame', target: 'targetHeat' },
    { value: '1', label: 'turbo', icon: 'sparkles' },
  ]);
  assert.deepEqual(climate.options.fanModes, []);
  assert.equal(climate.states.targetHeat, `${ac}.climateControl.temperatureControl.operationModes.heating.setpoints.roomTemperature`);
  assert.equal(climate.states.targetCool, undefined);
  assert.equal(heatpump.id, 'daikin_11111111_2222_3333_4444_555555555555');
  assert.equal(heatpump.states.dhwTarget, dhw);
  assert.equal(heatpump.options.dhwMin, 40);
  assert.equal(heatpump.options.dhwMax, 60);
});

test('a weather station profile adds sensors (keeping the short ids of the default topic) and the weather mapping', async () => {
  const { ctx, devices } = context({
    'mqtt.0.WeatherMan.temperatur': {},
    'mqtt.0.WeatherMan.wind_mittel': {},
    'mqtt.0.garden.temperatur': {},
    'mqtt.0.garden.barometer': {},
    // no station: a temperature topic without any other weather datapoint
    'mqtt.0.fridge.temperatur': {},
  });
  const { weatherStates } = await applyProfiles([profile('mqtt-weatherman')], ctx);
  assert.deepEqual(devices.map((d) => d.id).sort(), [
    'weather_mqtt_0_garden_barometer',
    'weather_mqtt_0_garden_temperatur',
    'weather_temperatur',
    'weather_wind_mittel',
  ]);
  assert.deepEqual(weatherStates, { temperature: 'mqtt.0.WeatherMan.temperatur', windSpeed: 'mqtt.0.WeatherMan.wind_mittel' });
});

test('own profiles add manufacturers without code, replace built-in ones and invalid files are reported', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'homeapp-profiles-'));
  try {
    const own = {
      id: 'acme-mower',
      categories: ['mower'],
      vendor: 'ACME',
      adapter: 'acme',
      units: { anchor: ['^acme\\.\\d+\\.[^.]+\\.activity$'], base: 'strip:.activity' },
      devices: [
        {
          type: 'mower',
          id: 'acme_{path}',
          name: { fallback: 'My mower' },
          room: { named: 'names.garden' },
          states: { state: 'activity', command: 'command' },
          options: { commandValues: [{ value: 'start', label: 'START' }] },
        },
      ],
    };
    fs.writeFileSync(path.join(dir, 'acme.json'), JSON.stringify(own));
    fs.writeFileSync(path.join(dir, 'broken.json'), JSON.stringify({ id: 'x', categories: ['toaster'] }));
    fs.writeFileSync(path.join(dir, 'navimow.json'), JSON.stringify({ ...own, id: 'navimow', vendor: 'Replaced' }));
    const registry = new IntegrationRegistry({ ownDir: dir });
    assert.equal(registry.profiles.find((p) => p.id === 'navimow').vendor, 'Replaced');
    assert.deepEqual(
      registry.errors.map((e) => e.file),
      ['broken.json'],
    );
    const { ctx, devices } = context({ 'acme.0.m1.activity': {}, 'acme.0.m1.command': {} });
    await applyProfiles(registry.profiles, ctx);
    assert.deepEqual(devices.find((d) => d.id === 'acme_0_m1')?.options, { commandValues: [{ value: 'start', label: 'START' }] });
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('profiles are validated', () => {
  assert.throws(
    () => compileProfile({ id: 'x', categories: ['mower'], vendor: 'X', adapter: 'x', units: { anchor: ['('] }, devices: [] }),
    /regular expression/,
  );
  assert.throws(
    () => compileProfile({ id: 'x', categories: ['mower'], vendor: 'X', adapter: 'Not An Adapter', units: { anchor: ['x'] }, devices: [] }),
    /adapter/,
  );
  assert.throws(
    () => compileProfile({ id: 'x', categories: ['mower'], vendor: 'X', adapter: 'x', units: { anchor: ['x'] } }),
    /provides nothing/,
  );
});

test('the status tells which adapters are installed and running and how many devices they feed', async () => {
  const adapter = fakeAdapter({
    states: { 'system.adapter.navimow.0.alive': { val: true }, 'system.adapter.hue.0.alive': { val: false } },
    views: {
      instance: [
        { _id: 'system.adapter.navimow.0', common: { enabled: true } },
        { _id: 'system.adapter.hue.0', common: { enabled: false } },
        { _id: 'system.adapter.web.0', common: { enabled: true } },
      ],
    },
  });
  const source = new IoBrokerSource(adapter);
  const registry = new IntegrationRegistry();
  const config = {
    devices: [{ states: { state: 'navimow.0.ABC.status.vehicleState' } }, { states: { power: 'hue.0.lamp.on' } }],
    energy: { states: { production: 'e3dc-rscp.0.EMS.POWER_PV' } },
    weather: { states: {} },
  };
  const status = await registry.status({ source, config, demo: false });
  const byId = Object.fromEntries(status.integrations.map((i) => [i.id, i]));
  assert.deepEqual(byId.navimow.instances, [{ id: 'navimow.0', enabled: true, alive: true }]);
  assert.deepEqual(byId.hue.instances, [{ id: 'hue.0', enabled: false, alive: false }]);
  assert.deepEqual(byId['e3dc-rscp'].instances, []);
  assert.equal(byId.navimow.devices, 1);
  assert.equal(byId['e3dc-rscp'].devices, 1);
  assert.equal(byId.homematic.discovery, 'code');
  // demo mode and sources without ioBroker know no adapter instances
  const demo = await registry.status({ source, config, demo: true });
  assert.ok(demo.integrations.every((i) => i.instances === null));
});
