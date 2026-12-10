import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  AREA_GUIDE,
  AREA_LABELS,
  SETUP_STEPS,
  SYSTEMS,
  applySystems,
  areaConfigured,
  buildSteps,
  completeSetup,
  dependentsOf,
} from '../src/lib/setupGuide.ts';

const draft = (patch = {}) => ({
  modules: { weather: true, printer: true, spotify: true, mower: true },
  rooms: [],
  devices: [],
  scenes: [],
  alerts: [],
  weather: { latitude: null, states: {} },
  energy: { enabled: false },
  surveillance: { enabled: false },
  ...patch,
});

test('the guide names only existing areas, and every step comes after the steps of its prerequisites', () => {
  const areas = Object.keys(AREA_LABELS);
  for (const [area, guide] of Object.entries(AREA_GUIDE)) {
    for (const other of [...guide.requires, ...guide.uses]) assert.ok(areas.includes(other), `${area} -> ${other}`);
  }
  const firstStepOf = (area) => SETUP_STEPS.findIndex((step) => step.area === area);
  for (const [i, step] of SETUP_STEPS.entries()) {
    for (const required of step.area ? AREA_GUIDE[step.area].requires : []) {
      assert.ok(firstStepOf(required) < i, `${step.id} needs ${required} first`);
    }
  }
  assert.ok(
    SYSTEMS.every((system) => SETUP_STEPS.some((step) => step.system === system.id)),
    'every system has a step',
  );
  assert.deepEqual(
    dependentsOf('devices'),
    ['layout', 'ventilation', 'alerts', 'scenes'].sort((a, b) => Object.keys(AREA_GUIDE).indexOf(a) - Object.keys(AREA_GUIDE).indexOf(b)),
  );
});

test('the steps follow the chosen systems; demo mode leaves out the home steps; Pushover comes last', () => {
  const ids = (systems, demo = false) => buildSteps(systems, demo).map((step) => step.id);
  assert.deepEqual(ids([]), ['systems', 'connection', 'discovery', 'rooms', 'devices', 'scenes', 'finish']);
  assert.deepEqual(ids(['pushover', 'cameras', 'weather']), [
    'systems',
    'connection',
    'discovery',
    'rooms',
    'devices',
    'scenes',
    'weather',
    'surveillance',
    'cameras',
    'pushover',
    'finish',
  ]);
  assert.deepEqual(ids(['printer'], true), ['systems', 'connection', 'printer', 'finish']);
});

test('the choice switches the built-in modules and is remembered; finishing marks the setup as done', () => {
  const chosen = applySystems(draft(), ['weather', 'printer']);
  assert.deepEqual(chosen.modules, { weather: true, printer: true, spotify: false, mower: false });
  assert.deepEqual(chosen.setup, { completed: false, completedAt: null, systems: ['weather', 'printer'] });
  const done = completeSetup(chosen, new Date('2026-12-10T09:00:00Z'));
  assert.deepEqual(done.setup, { completed: true, completedAt: '2026-12-10T09:00:00.000Z', systems: ['weather', 'printer'] });
});

test('the state of an area follows the draft; demo mode counts as a home; undecidable areas give null', () => {
  const live = { demo: false, source: { connected: true } };
  assert.equal(areaConfigured('connection', draft(), live), true);
  assert.equal(areaConfigured('connection', draft(), { demo: false, source: { connected: false } }), false);
  assert.equal(areaConfigured('devices', draft(), live), false);
  assert.equal(areaConfigured('devices', draft({ devices: [{ id: 'a' }] }), live), true);
  assert.equal(areaConfigured('devices', draft(), { demo: true, source: { connected: true } }), true);
  assert.equal(areaConfigured('weather', draft({ weather: { latitude: 53.5, states: {} } }), live), true);
  assert.equal(areaConfigured('printer', draft(), live), null);
});
