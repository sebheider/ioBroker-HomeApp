// Automatic device discovery against a small sample installation (see fixtures/discovery-objects.mjs).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { discover } from '../src/discovery.js';
import { applyScope, discoveryScopes, normalizeScope } from '../src/discovery/scope.js';
import { objects, read } from './fixtures/discovery-objects.mjs';
import { fakeAdapter, settle } from './fixtures/fake-adapter.mjs';
import { IoBrokerSource } from '../src/iobroker.js';

const result = await discover(objects, read);
const device = (id) => result.devices.find((d) => d.id === id);
/**
 * The device a datapoint belongs to.
 *
 * @param {string} id datapoint id
 * @param {Array<{states: Record<string, string>}>} [list] devices to search (default: all discovered devices)
 * @returns {object|undefined} the device, undefined if none uses the datapoint
 */
const byState = (id, list = result.devices) => list.find((d) => Object.values(d.states).includes(id));

test('every datapoint belongs to one device only', () => {
  const ids = result.devices.flatMap((d) => Object.values(d.states));
  assert.equal(new Set(ids).size, ids.length);
});

test('hue: lamps through the standard roles, the scene buttons of room groups from the hue code', () => {
  assert.deepEqual(byState('hue.0.Stehlampe.level'), {
    id: 'auto_hue_0_stehlampe_level',
    type: 'light',
    name: 'Stehlampe',
    room: 'sonstiges',
    icon: 'lamp',
    states: { power: 'hue.0.Stehlampe.on', brightness: 'hue.0.Stehlampe.level' },
    options: { brightnessMax: 100 },
  });
  assert.equal(byState('hue.0.Esstisch.bri').name, 'Esstisch', 'the state name is cut off the object name');
  assert.equal(byState('hue.0.Esstisch.bri').options.brightnessMax, 254);
  // the adapter gives the plug the role of a light; only its icon comes from the name
  assert.deepEqual([byState('hue.0.Kaffee_Steckdose.on').type, byState('hue.0.Kaffee_Steckdose.on').icon], ['light', 'coffee']);
  assert.equal(
    result.devices.some((d) => /entertainment/i.test(d.name)),
    false,
    'entertainment areas are skipped',
  );
  const night = result.scenes.find((s) => s.id === 'hue_wohnzimmer_nachtlicht');
  assert.deepEqual(night, {
    id: 'hue_wohnzimmer_nachtlicht',
    name: 'Wohnzimmer: Nachtlicht',
    icon: 'moon',
    actions: [{ state: 'hue.0.Bridge.Wohnzimmer.scene_Nachtlicht', value: true }],
  });
  assert.equal(result.scenes.find((s) => s.id === 'hue_esszimmer_lesen').icon, 'desk');
});

test('homematic: thermostat, blinds, switches, dimmer and sensors through the standard roles, without duplicates', () => {
  const thermo = byState('hm-rpc.0.THERM1.1.SET_POINT_TEMPERATURE');
  assert.deepEqual([thermo.type, thermo.name, thermo.room], ['thermostat', 'Heizung', 'kueche'], '"floor - room - device" names');
  assert.deepEqual(thermo.options, { min: 4.5, max: 30.5, step: 0.5 });
  assert.equal(thermo.states.current, 'hm-rpc.0.THERM1.1.ACTUAL_TEMPERATURE');
  const humidity = byState('hm-rpc.0.THERM1.1.HUMIDITY');
  assert.deepEqual([humidity.name, humidity.room, humidity.options.kind], ['Luftfeuchte', 'kueche', 'humidity']);

  // one blind per actuator: the read-only status channel 3 is no second blind
  const blinds = result.devices.filter((d) => d.type === 'blind');
  assert.deepEqual(blinds.map((d) => d.states.position).sort(), ['hm-rpc.0.BLIND1.4.LEVEL', 'hm-rpc.0.BLIND2.4.LEVEL']);
  // a room that exists on two floors gets the floor appended
  assert.deepEqual([byState('hm-rpc.0.BLIND1.4.LEVEL').room, byState('hm-rpc.0.BLIND2.4.LEVEL').room], ['flur_eg', 'flur_kg']);
  assert.equal(byState('hm-rpc.0.OTHER.4.LEVEL'), undefined, 'a plain level is no blind');

  // switch actuators are switches (what they switch is unknown); channels of one actuator are numbered and the
  // room prefix is stripped from the name
  assert.deepEqual(
    ['hm-rpc.0.SW1.3.STATE', 'hm-rpc.0.SW1.4.STATE'].map((id) => [byState(id).type, byState(id).name, byState(id).room]),
    [
      ['switch', 'Schrank 3', 'wohnzimmer'],
      ['switch', 'Schrank 4', 'wohnzimmer'],
    ],
  );
  assert.equal(byState('hm-rpc.0.HEAT1.3.STATE'), undefined, 'heating actuators are left out');

  const dimmer = byState('hm-rpc.0.DIM1.1.LEVEL');
  assert.deepEqual([dimmer.type, dimmer.icon, dimmer.room, dimmer.options.brightnessMax], ['light', 'lamp', 'schlafzimmer', 1.01]);

  // sensors without a room in their name are not placed by guesswork
  assert.equal(byState('hm-rpc.0.LUX1.1.AVERAGE_ILLUMINATION').room, 'sonstiges');
  assert.equal(byState('hm-rpc.0.TEMP1.1.TEMPERATURE').room, 'sonstiges');
  assert.equal(byState('hm-rpc.0.TEMP1.1.HUMIDITY').name, 'Temperatursensor Feuchte');
});

test('e3dc: energy block with only the datapoints that exist', () => {
  assert.deepEqual(result.energy, {
    enabled: true,
    batteryInvert: true,
    gridInvert: false,
    states: {
      production: 'e3dc-rscp.0.EMS.POWER_PV',
      consumption: 'e3dc-rscp.0.EMS.POWER_HOME',
      grid: 'e3dc-rscp.0.EMS.POWER_GRID',
      batterySoc: 'e3dc-rscp.0.EMS.BAT_SOC',
    },
  });
});

test('daikin: air conditioner modes / fan speeds and heat pump', () => {
  const ac = device('daikin_12345678_1234_1234_1234_123456789abc');
  assert.equal(ac.name, 'Klima Büro');
  assert.equal(ac.room, 'buero');
  assert.deepEqual(ac.options.modes, [
    { value: 'heating', label: 'Heizen', icon: 'flame', target: 'targetHeat' },
    { value: 'cooling', label: 'Kühlen', icon: 'snowflake', target: 'targetCool' },
    { value: 'fanOnly', label: 'Lüften', icon: 'fan' },
    { value: 'special', label: 'special', icon: 'sparkles' },
  ]);
  assert.deepEqual(ac.options.fanModes, [
    { value: 'auto', label: 'Auto' },
    { value: 'quiet', label: 'Leise' },
    { value: 'turbo', label: 'turbo' },
  ]);
  assert.ok(ac.states.targetHeat && ac.states.targetCool && !ac.states.targetAuto);

  const hp = device('daikin_abcdefab_cdef_abcd_efab_cdefabcdefab');
  assert.equal(hp.type, 'heatpump');
  assert.equal(hp.room, 'technik');
  assert.deepEqual(hp.options, {
    dhwMin: 30,
    dhwMax: 60,
    modes: [
      { value: 'heating', label: 'Heizen', icon: 'flame' },
      { value: 'auto', label: 'Auto', icon: 'sparkles' },
    ],
  });
});

test('weather station: sensors and dashboard datapoint mapping', () => {
  assert.ok(device('weather_temperatur'));
  assert.ok(device('weather_lux'));
  assert.deepEqual(result.weather, {
    states: { temperature: 'mqtt.0.WeatherMan.temperatur', windGust: 'mqtt.0.WeatherMan.wind_spitze', lux: 'mqtt.0.WeatherMan.lux' },
  });
});

test('navimow: mower with state, map, commands and the cloud connection', () => {
  const m = device('navimow_0_s4rea2532k1983');
  const base = 'navimow.0.S4REA2532K1983';
  assert.equal(m.type, 'mower');
  assert.equal(m.name, 'Navimow i105');
  assert.equal(m.room, 'garten');
  assert.deepEqual(m.states, {
    state: `${base}.status.vehicleState`,
    battery: `${base}.status.battery`,
    progress: `${base}.location.mowingPercentage`,
    area: `${base}.location.subtotalArea`,
    weekArea: `${base}.location.mowingWeekArea`,
    x: `${base}.location.postureX`,
    y: `${base}.location.postureY`,
    heading: `${base}.location.postureTheta`,
    positionTime: `${base}.location.time`,
    track: `${base}.mapTrack`,
    frame: `${base}.mapFrame`,
    station: `${base}.dockPosition`,
    updated: `${base}.status.timestamp`,
    model: `${base}.general.model`,
    firmware: `${base}.general.firmware`,
    start: `${base}.remote.start`,
    pause: `${base}.remote.pause`,
    resume: `${base}.remote.resume`,
    home: `${base}.remote.dock`,
    refresh: `${base}.remote.Refresh`,
    resetMap: `${base}.remote.resetMap`,
    online: 'navimow.0.info.connection',
  });
  assert.deepEqual(
    result.rooms.find((r) => r.id === 'garten'),
    { id: 'garten', name: 'Garten', icon: 'trees' },
  );
});

test('"all lights off" scene, sorting and room list', () => {
  const off = result.scenes[0];
  assert.equal(off.id, 'alle_lichter_aus');
  assert.equal(
    off.actions.some((a) => a.state.startsWith('hm-rpc.0.SW1.')),
    false,
    'switch actuators and sockets are no lights',
  );
  assert.ok(
    off.actions.some((a) => a.state === 'hm-rpc.0.DIM1.1.LEVEL' && a.value === 0),
    'dimmers are switched off via their level',
  );
  const rooms = result.rooms.map((r) => r.name);
  assert.deepEqual(
    rooms,
    [...rooms].sort((a, b) => a.localeCompare(b, 'de')),
  );
  assert.deepEqual(
    result.rooms.find((r) => r.id === 'kueche'),
    { id: 'kueche', name: 'Küche', icon: 'cooking' },
  );
  const ids = result.devices.map((d) => d.room);
  assert.deepEqual(
    ids,
    [...ids].sort((a, b) => a.localeCompare(b)),
    'devices are grouped by room',
  );
});

test('an English run names rooms, devices, modes and scenes in English; device ids stay the same', async () => {
  const en = await discover(objects, read, { locale: 'en' });
  const byId = (id) => en.devices.find((d) => d.id === id);
  assert.deepEqual(en.devices.map((d) => d.id).sort(), result.devices.map((d) => d.id).sort());
  assert.deepEqual(
    en.rooms.find((r) => r.id === 'other'),
    { id: 'other', name: 'Other', icon: 'home' },
  );
  assert.equal(byState('hm-rpc.0.TEMP1.1.TEMPERATURE', en.devices).room, 'other');
  assert.equal(byState('hm-rpc.0.THERM1.1.HUMIDITY', en.devices).name, 'Humidity', 'invented names follow the language');
  assert.equal(byState('hm-rpc.0.TEMP1.1.TEMPERATURE', en.devices).name, 'Temperatursensor', 'object names are user data');
  const ac = byId('daikin_12345678_1234_1234_1234_123456789abc');
  assert.equal(ac.name, 'AC Büro');
  assert.deepEqual(
    ac.options.modes.map((m) => m.label),
    ['Heat', 'Cool', 'Fan', 'special'],
  );
  assert.deepEqual(
    ac.options.fanModes.map((m) => m.label),
    ['Auto', 'Quiet', 'turbo'],
  );
  assert.deepEqual(
    en.rooms.find((r) => r.id === 'garden'),
    { id: 'garden', name: 'Garden', icon: 'trees' },
  );
  assert.equal(byId('weather_temperatur').name, 'Outdoor temperature');
  assert.deepEqual([en.scenes[0].id, en.scenes[0].name], ['alle_lichter_aus', 'All lights off']);
});

test('English object names: rooms are guessed, translated names follow the language of the run', async () => {
  const list = new Map([
    ['hue.0.Coffee.on', { id: 'hue.0.Coffee.on', name: 'Kitchen coffee machine.on', role: 'switch.light', type: 'boolean', write: true }],
    [
      'hue.0.Coffee.reachable',
      { id: 'hue.0.Coffee.reachable', name: 'Kitchen coffee machine.reachable', role: 'indicator.reachable', type: 'boolean' },
    ],
    ['hue.0.Lamp.on', { id: 'hue.0.Lamp.on', name: 'Living room lamp.on', role: 'switch.light', type: 'boolean', write: true }],
    [
      'hue.0.Lamp.reachable',
      { id: 'hue.0.Lamp.reachable', name: 'Living room lamp.reachable', role: 'indicator.reachable', type: 'boolean' },
    ],
    ['hue.0.Lamp.level', { id: 'hue.0.Lamp.level', name: 'Living room lamp.level', role: 'level.dimmer', type: 'number', write: true }],
    [
      'hue.0.Bridge.Office.scene_Cinema',
      { id: 'hue.0.Bridge.Office.scene_Cinema', name: 'Scene Cinema', role: 'button', type: 'boolean', write: true },
    ],
    ['enum.rooms.office', { type: 'enum', common: { name: { de: 'Arbeitszimmer', en: 'Study' }, members: ['hue.0.Lamp'] } }],
  ]);
  const en = await discover(list, async () => undefined, { locale: 'en' });
  const coffee = byState('hue.0.Coffee.on', en.devices);
  assert.deepEqual(
    [coffee.name, coffee.icon, coffee.room],
    ['Coffee machine', 'coffee', 'kitchen'],
    'room words count; the room prefix is stripped',
  );
  assert.equal(byState('hue.0.Lamp.level', en.devices).room, 'study');
  assert.deepEqual(
    en.rooms.map((r) => [r.name, r.icon]),
    [
      ['Kitchen', 'cooking'],
      ['Study', 'desk'],
    ],
  );
  assert.equal(en.scenes.find((s) => s.name === 'Office: Cinema').icon, 'clapperboard');
  assert.deepEqual(
    en.scenes[0].actions.map((a) => a.state),
    ['hue.0.Coffee.on', 'hue.0.Lamp.on'],
  );
  const de = await discover(list, async () => undefined, { locale: 'de' });
  assert.equal(byState('hue.0.Lamp.level', de.devices).room, 'arbeitszimmer');
  assert.equal(de.rooms.find((r) => r.id === 'kueche').name, 'Küche');
});

const installation = (list) => new Map(list.map((o) => [o._id, o]));
const state = (_id, role, type, write, extra = {}) => ({
  _id,
  type: 'state',
  common: { name: _id.split('.').pop(), role, type, read: true, write, ...extra },
});

test('generic controls use roles, function enums and inherited room enums without duplicates', async () => {
  const list = [
    { _id: 'zigbee.2.lamp', type: 'device', common: { name: 'Stehlampe' } },
    state('zigbee.2.lamp.on', 'switch.light', 'boolean', true),
    state('zigbee.2.lamp.level', 'level.dimmer', 'number', true, { min: 0, max: 254 }),
    { _id: 'shelly.3.relay', type: 'channel', common: { name: 'Deckenlampe' } },
    state('shelly.3.relay.on', 'switch', 'boolean', true),
    state('custom.4.shutter.position', 'level.blind', 'number', true, { min: 0, max: 1 }),
    state('custom.4.heating.target', 'level.temperature', 'number', true, { min: 7, max: 28, step: 0.25 }),
    state('custom.4.heating.current', 'value.temperature', 'number', false, { unit: '°C' }),
    state('custom.4.heating.humidity', 'value.humidity', 'number', false, { unit: '%' }),
    state('custom.4.sensor.temperature', 'value.temperature', 'number', false),
    state('custom.4.sensor.humidity', 'value.humidity', 'number', false),
    state('custom.4.contact.open', 'sensor.window', 'boolean', false),
    { _id: 'enum.functions.light', type: 'enum', common: { name: { de: 'Licht', en: 'Light' }, members: ['shelly.3.relay'] } },
    {
      _id: 'enum.rooms.study',
      type: 'enum',
      common: { name: { de: 'Arbeitsraum' }, members: ['zigbee.2.lamp', 'shelly.3.relay', 'custom.4'] },
    },
    { _id: 'enum.rooms.hall', type: 'enum', common: { name: 'Eingang', members: ['custom.4.contact.open'] } },
  ];
  const proposal = await discover(installation(list), async () => undefined);
  const byState = (id) => proposal.devices.find((d) => Object.values(d.states).includes(id));
  const lamp = byState('zigbee.2.lamp.level');
  assert.equal(lamp.type, 'light');
  assert.equal(lamp.name, 'Stehlampe');
  assert.deepEqual(lamp.states, { power: 'zigbee.2.lamp.on', brightness: 'zigbee.2.lamp.level' });
  assert.equal(lamp.options.brightnessMax, 254);
  assert.equal(lamp.room, 'arbeitsraum', 'enum room overrides the old Stehlampe -> Wohnzimmer guess');
  assert.equal(byState('shelly.3.relay.on').type, 'light', 'function enum distinguishes a light from a socket');
  assert.deepEqual(byState('custom.4.shutter.position').options, { positionMin: 0, positionMax: 1 });
  const thermostat = byState('custom.4.heating.target');
  assert.deepEqual(thermostat.states, { target: 'custom.4.heating.target', current: 'custom.4.heating.current' });
  assert.deepEqual(thermostat.options, { min: 7, max: 28, step: 0.25 });
  assert.equal(byState('custom.4.heating.humidity').options.kind, 'humidity');
  assert.equal(byState('custom.4.sensor.temperature').options.kind, 'temperature');
  assert.equal(byState('custom.4.sensor.humidity').options.kind, 'humidity');
  assert.equal(byState('custom.4.contact.open').options.kind, 'window');
  assert.equal(byState('custom.4.contact.open').room, 'eingang');
  const ids = proposal.devices.flatMap((d) => Object.values(d.states));
  assert.equal(new Set(ids).size, ids.length);
});

test('air conditioners of any adapter are found through the standard roles, with modes and setpoints', async () => {
  const list = [
    { _id: 'midea.0.bedroom', type: 'channel', common: { name: 'Schlafzimmer Klima' } },
    state('midea.0.bedroom.power', 'switch.power', 'boolean', true),
    state('midea.0.bedroom.mode', 'level.mode.airconditioner', 'number', true, { states: { 0: 'AUTO', 3: 'COOL', 7: 'HEAT', 8: 'OFF' } }),
    state('midea.0.bedroom.target', 'level.temperature', 'number', true, { min: 17, max: 30, step: 1 }),
    state('midea.0.bedroom.current', 'value.temperature', 'number', false),
    state('midea.0.bedroom.fan', 'level.mode.fan', 'number', true, { states: { 0: 'AUTO', 2: 'LOW', 4: 'QUIET' } }),
  ];
  const proposal = await discover(installation(list), async () => undefined, { locale: 'en' });
  const ac = proposal.devices.find((d) => d.type === 'climate');
  assert.ok(ac, 'an air conditioner is proposed');
  assert.deepEqual(ac.states, {
    power: 'midea.0.bedroom.power',
    mode: 'midea.0.bedroom.mode',
    current: 'midea.0.bedroom.current',
    target: 'midea.0.bedroom.target',
    fan: 'midea.0.bedroom.fan',
  });
  assert.deepEqual(
    ac.options.modes.map((m) => [m.value, m.label, m.icon]),
    [
      ['0', 'Auto', 'sparkles'],
      ['3', 'Cool', 'snowflake'],
      ['7', 'Heat', 'flame'],
      ['8', 'OFF', 'sparkles'],
    ],
  );
  assert.deepEqual(
    ac.options.fanModes.map((m) => m.label),
    ['Auto', 'LOW', 'Quiet'],
  );
  assert.deepEqual([ac.options.min, ac.options.max, ac.options.step], [17, 30, 1]);
});

test('a local weather station of any adapter is recognised by its measurement roles, forecasts are not', async () => {
  const list = [
    state('ecowitt.0.outdoor.temp', 'value.temperature', 'number', false),
    state('ecowitt.0.outdoor.humidity', 'value.humidity', 'number', false),
    state('ecowitt.0.outdoor.wind', 'value.speed.wind', 'number', false),
    state('ecowitt.0.outdoor.gust', 'value.speed.wind.gust', 'number', false),
    state('ecowitt.0.outdoor.rain', 'value.rain.today', 'number', false),
    // an internet forecast has the same measurements plus a weather icon
    state('daswetter.0.today.temp', 'value.temperature', 'number', false),
    state('daswetter.0.today.wind', 'value.speed.wind', 'number', false),
    state('daswetter.0.today.icon', 'weather.icon', 'string', false),
  ];
  const proposal = await discover(installation(list), async () => undefined);
  assert.deepEqual(proposal.weather.states, {
    temperature: 'ecowitt.0.outdoor.temp',
    humidity: 'ecowitt.0.outdoor.humidity',
    windSpeed: 'ecowitt.0.outdoor.wind',
    windGust: 'ecowitt.0.outdoor.gust',
    rainToday: 'ecowitt.0.outdoor.rain',
  });
  const forecastOnly = await discover(installation(list.filter((o) => o._id.startsWith('daswetter'))), async () => undefined);
  assert.equal(forecastOnly.weather, null);
  assert.deepEqual(forecastOnly.integrations, []);
});

test('the hue and homematic code adds the devices whose datapoints carry no roles', async () => {
  const sparse = new Map([...objects].map(([id, o]) => [id, { ...o, role: undefined }]));
  const proposal = await discover(sparse, read);
  assert.ok(proposal.devices.some((d) => d.id === 'hm_hm_rpc_0_therm1_1'));
  assert.ok(proposal.devices.some((d) => d.type === 'climate'));
  assert.ok(proposal.energy);
  assert.ok(proposal.weather);
});

test('explicit room enums also override legacy adapter guesses, including state over channel', async () => {
  const list = new Map(objects);
  list.set('enum.rooms.lamp', { type: 'enum', common: { name: 'Leseraum', members: ['hue.0.Stehlampe'] } });
  list.set('enum.rooms.sensor', { type: 'enum', common: { name: 'Archiv', members: ['hm-rpc.0.TEMP1.1'] } });
  list.set('enum.rooms.state', { type: 'enum', common: { name: 'Labor', members: ['hm-rpc.0.TEMP1.1.TEMPERATURE'] } });
  const proposal = await discover(list, read);
  assert.equal(byState('hue.0.Stehlampe.level', proposal.devices).room, 'leseraum');
  assert.equal(byState('hm-rpc.0.TEMP1.1.TEMPERATURE', proposal.devices).room, 'labor');
  assert.equal(byState('hm-rpc.0.TEMP1.1.HUMIDITY', proposal.devices).room, 'archiv');
});

test('nonzero instances, arbitrary weather topics and Hue scene groups are discovered', async () => {
  const list = new Map([
    ['e3dc-rscp.5.EMS.POWER_PV', { id: 'e3dc-rscp.5.EMS.POWER_PV', name: 'PV', type: 'number' }],
    ['e3dc-rscp.5.EMS.POWER_HOME', { id: 'e3dc-rscp.5.EMS.POWER_HOME', name: 'Haus', type: 'number' }],
    ['e3dc-rscp.7.EMS.POWER_GRID', { id: 'e3dc-rscp.7.EMS.POWER_GRID', name: 'Netz', type: 'number' }],
    ['mqtt.3.Garden.station.temperatur', { id: 'mqtt.3.Garden.station.temperatur', name: 'Temperatur', type: 'number' }],
    ['mqtt.3.Garden.station.wind_spitze', { id: 'mqtt.3.Garden.station.wind_spitze', name: 'Wind', type: 'number' }],
    ['mqtt.4.Other.temperatur', { id: 'mqtt.4.Other.temperatur', name: 'Temperatur', type: 'number' }],
    ['hue.2.Bridge.Buero.scene_Lesen', { id: 'hue.2.Bridge.Buero.scene_Lesen', name: 'Scene Lesen', role: 'button', type: 'boolean' }],
  ]);
  const proposal = await discover(list, async () => undefined);
  assert.deepEqual(proposal.energy.states, { production: 'e3dc-rscp.5.EMS.POWER_PV', consumption: 'e3dc-rscp.5.EMS.POWER_HOME' });
  assert.deepEqual(proposal.weather.states, {
    temperature: 'mqtt.3.Garden.station.temperatur',
    windGust: 'mqtt.3.Garden.station.wind_spitze',
  });
  assert.equal(proposal.scenes.find((s) => s.id === 'hue_buero_lesen').actions[0].state, 'hue.2.Bridge.Buero.scene_Lesen');
});

test('partial legacy WeatherMan data still feeds the dashboard without a temperature state', async () => {
  const id = 'mqtt.0.WeatherMan.lux';
  const proposal = await discover(new Map([[id, { id, name: 'lux', type: 'number' }]]), read);
  assert.deepEqual(proposal.weather, { states: { lux: id } });
  assert.equal(proposal.devices[0].id, 'weather_lux');
});

test('generic sockets and color-only lights do not add invalid or appliance actions to lights-off', async () => {
  const proposal = await discover(
    installation([
      state('shelly.0.socket.power', 'switch', 'boolean', true),
      state('zigbee.0.rgb.color', 'level.color.rgb', 'string', true),
      state('zigbee.0.light.power', 'switch.light', 'boolean', true),
    ]),
    read,
  );
  assert.equal(proposal.devices.find((d) => d.states.power === 'shelly.0.socket.power').type, 'switch');
  assert.equal(proposal.devices.find((d) => d.states.color === 'zigbee.0.rgb.color').type, 'light');
  assert.deepEqual(proposal.scenes.find((s) => s.id === 'alle_lichter_aus').actions, [{ state: 'zigbee.0.light.power', value: false }]);
});

test('ioBroker loads full discovery metadata but keeps datapoint search state-only', async () => {
  const adapter = fakeAdapter({
    views: {
      state: [state('custom.0.lamp.on', 'switch.light', 'boolean', true)],
      channel: [{ _id: 'custom.0.lamp', type: 'channel', common: { name: 'Lampe' } }],
      device: [],
      enum: [{ _id: 'enum.rooms.study', type: 'enum', common: { name: 'Büro', members: ['custom.0.lamp'] } }],
    },
  });
  const source = new IoBrokerSource(adapter);
  await source.refreshObjects({ force: true });
  assert.deepEqual(
    adapter.calls.map(([, design, type, range]) => [design, type, range]),
    ['state', 'channel', 'device', 'enum'].map((type) => ['system', type, { startkey: '', endkey: '\u9999' }]),
  );
  assert.equal(source.discoveryObjects.size, 3);
  assert.equal(source.discoveryObjects.get('custom.0.lamp.on').common.role, 'switch.light');
  assert.equal(source.discoveryObjects.get('enum.rooms.study').type, 'enum');
  assert.deepEqual(
    source.search('').map((o) => o.id),
    ['custom.0.lamp.on'],
  );
  assert.equal(adapter.calls.length, 4, 'a fresh object list is not loaded again');
  const proposal = await discover(source.discoveryObjects, (id) => source.read(id));
  assert.equal(proposal.devices.find((d) => d.states.power === 'custom.0.lamp.on').room, 'buero', 'the room enum of the channel applies');
});

test('missing metadata views leave state discovery available and report the read error', async () => {
  const views = {
    state: [state('hue.0.a.on', 'switch.light', 'boolean', true)],
    channel: new Error('metadata unavailable'),
    device: new Error('metadata unavailable'),
    enum: new Error('metadata unavailable'),
  };
  const source = new IoBrokerSource(fakeAdapter({ views }));
  await source.refreshObjects({ force: true });
  assert.equal(source.objects.size, 1);
  assert.equal(source.discoveryObjects.size, 1);
  assert.match(String(source.error), /metadata unavailable/);

  // without the state view nothing is usable: the previous list stays and the error is reported
  views.state = new Error('database offline');
  await source.refreshObjects({ force: true });
  assert.equal(source.objects.size, 1);
  assert.match(String(source.error), /database offline/);
});

test('discovery readiness waits for all metadata views and tolerates empty views', async () => {
  const pending = new Map();
  const later = (type) => () => new Promise((resolve) => pending.set(type, resolve));
  const source = new IoBrokerSource(
    fakeAdapter({
      views: {
        state: [state('a.0.on', 'switch.light', 'boolean', true)],
        channel: later('channel'),
        device: later('device'),
        enum: later('enum'),
      },
    }),
  );
  const loading = source.refreshObjects({ force: true });
  assert.equal(source.discoveryReady, loading);
  assert.equal(source.refreshObjects({ force: true }), loading, 'concurrent calls share one load');
  let ready = false;
  source.discoveryReady.then(() => {
    ready = true;
  });
  const answer = async (type, view) => {
    while (!pending.has(type)) {
      await settle();
    }
    pending.get(type)(view);
    await settle();
  };
  await answer('channel', { rows: [] });
  await answer('device', null);
  assert.equal(ready, false);
  await answer('enum', { rows: [{ id: 'enum.rooms.office', value: { common: { name: 'Büro', members: ['a.0.on'] } } }] });
  await source.discoveryReady;
  assert.equal(ready, true);
  assert.equal(source.discoveryObjects.has('enum.rooms.office'), true);
  assert.equal(source.discoveryObjects.get('enum.rooms.office').type, 'enum');
  assert.equal(source.error, null);
});

test('a scope limits the proposal to object folders, rooms and functions', async () => {
  const withEnums = new Map([
    ...objects,
    ['hm-rpc.0.THERM1', { type: 'device', common: { name: 'Heizung Küche' } }],
    [
      'enum.rooms.kitchen',
      { type: 'enum', common: { name: { de: 'Küche', en: 'Kitchen' }, members: ['hm-rpc.0.THERM1', 'hue.0.Esstisch'] } },
    ],
    ['enum.rooms.empty', { type: 'enum', common: { name: 'Leer', members: [] } }],
    ['enum.functions.light', { type: 'enum', common: { name: 'Licht', members: ['hue.0.Esstisch.on', 'hue.0.Stehlampe.on'] } }],
  ]);
  const full = await discover(withEnums, read);
  assert.equal(applyScope(full, withEnums, normalizeScope({})), full, 'an empty scope keeps everything');

  const hue = applyScope(full, withEnums, normalizeScope({ folders: ['hue.0'] }));
  assert.ok(hue.devices.length > 0);
  assert.ok(hue.devices.every((d) => Object.values(d.states).some((id) => id.startsWith('hue.0.'))));
  assert.equal(hue.energy, null);
  assert.equal(hue.weather, null);
  assert.deepEqual(
    hue.rooms.map((r) => r.id),
    [...new Set(hue.devices.map((d) => d.room))].sort(),
  );
  assert.ok(hue.scenes.every((s) => s.actions.every((a) => a.state.startsWith('hue.0.'))));
  assert.ok(full.devices.length > hue.devices.length);

  const kitchen = applyScope(full, withEnums, normalizeScope({ rooms: ['enum.rooms.kitchen'] }));
  assert.deepEqual(kitchen.devices.map((d) => d.id).sort(), [
    'auto_hm_rpc_0_therm1_1_humidity',
    'auto_hm_rpc_0_therm1_1_set_point_temperature',
    'auto_hue_0_esstisch_bri',
  ]);
  // the kinds narrow each other: kitchen and lights
  const kitchenLights = applyScope(full, withEnums, normalizeScope({ rooms: ['enum.rooms.kitchen'], functions: ['enum.functions.light'] }));
  assert.deepEqual(
    kitchenLights.devices.map((d) => d.states.power),
    ['hue.0.Esstisch.on'],
  );
  assert.equal(applyScope(full, withEnums, normalizeScope({ rooms: ['enum.rooms.empty'] })).devices.length, 0);
  assert.equal(normalizeScope({ folders: ['', 3, ' hue.0 '], rooms: 'x' }).folders[0], 'hue.0');

  const scopes = discoveryScopes(withEnums, 'en');
  assert.deepEqual(
    scopes.rooms.map((r) => [r.id, r.name, r.count]),
    [['enum.rooms.kitchen', 'Kitchen', 6]],
  );
  assert.deepEqual(scopes.functions, [{ id: 'enum.functions.light', name: 'Licht', count: 2 }]);
  const folder = (id) => scopes.folders.find((f) => f.id === id);
  assert.equal(folder('hue.0').count, [...objects.keys()].filter((id) => id.startsWith('hue.0.')).length);
  assert.deepEqual(folder('hm-rpc.0.THERM1'), { id: 'hm-rpc.0.THERM1', name: 'Heizung Küche', count: 3 });
  assert.equal(folder('navimow.0.info').count, 1);
});
