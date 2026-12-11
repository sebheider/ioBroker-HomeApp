import { test } from 'node:test';
import assert from 'node:assert/strict';
import { devicesBelow, mergeById, mergeDevices, mergeScenes, resetInventory } from '../src/lib/discovery.ts';

const dev = (id, states, extra = {}) => ({ id, type: 'light', name: id, room: 'r', states, options: {}, ...extra });

test('a discovered device using a datapoint of an existing device is left out, the existing one keeps its edits', () => {
  const old = [dev('hm_lamp', { power: 'hm-rpc.0.SW1.3.STATE' }, { name: 'Deckenlicht', room: 'flur' })];
  const found = [dev('auto_hm_rpc_0_sw1_3_state', { power: 'hm-rpc.0.SW1.3.STATE' }), dev('auto_new', { power: 'zigbee.0.x.on' })];
  const { devices, skipped } = mergeDevices(old, found);
  assert.equal(skipped, 1);
  assert.deepEqual(
    devices.map((d) => [d.id, d.name]),
    [
      ['hm_lamp', 'Deckenlicht'],
      ['auto_new', 'auto_new'],
    ],
  );
});

test('the same id is replaced by the discovered device, as rooms and scenes are', () => {
  const { devices, skipped } = mergeDevices([dev('a', { power: 'x.0.a' })], [dev('a', { power: 'x.0.a', brightness: 'x.0.b' })]);
  assert.equal(skipped, 0);
  assert.deepEqual(devices[0].states, { power: 'x.0.a', brightness: 'x.0.b' });
  assert.deepEqual(
    mergeById(
      [{ id: 'k', name: 'old' }],
      [
        { id: 'k', name: 'new' },
        { id: 'n', name: 'n' },
      ],
    ),
    [
      { id: 'k', name: 'new' },
      { id: 'n', name: 'n' },
    ],
  );
});

test('a partial discovery adds the actions of new datapoints to a scene that exists already', () => {
  const old = [{ id: 'alle_lichter_aus', name: 'Mein Name', icon: 'power', actions: [{ state: 'a.0.x', value: false }] }];
  const found = [
    {
      id: 'alle_lichter_aus',
      name: 'All lights off',
      icon: 'power',
      actions: [
        { state: 'a.0.x', value: 0 },
        { state: 'b.0.y', value: false },
      ],
    },
    { id: 'neu', name: 'Neu', icon: 'x', actions: [] },
  ];
  const merged = mergeScenes(old, found);
  assert.deepEqual(merged[0], {
    ...old[0],
    actions: [
      { state: 'a.0.x', value: false },
      { state: 'b.0.y', value: false },
    ],
  });
  assert.equal(merged[1].id, 'neu');
});

test('devicesBelow counts devices by object folder; resetInventory empties what the discovery sets up', () => {
  const devices = [dev('a', { power: 'hue.0.A.on' }), dev('b', { power: 'hue.01.B.on' }), dev('c', { power: 'hm-rpc.0.C' })];
  assert.equal(devicesBelow(devices, 'hue.0'), 1);
  const draft = {
    rooms: [{ id: 'r' }],
    devices,
    scenes: [{ id: 's' }],
    energy: { enabled: true, gridInvert: true, batteryInvert: false, states: { pv: 'x' } },
    weather: { enabled: true, name: 'Ort', latitude: 1, longitude: 2, states: { temp: 'y' } },
    alerts: [{ id: 'keep' }],
  };
  const reset = resetInventory(draft);
  assert.deepEqual([reset.rooms, reset.devices, reset.scenes], [[], [], []]);
  assert.deepEqual(reset.energy, { enabled: false, gridInvert: true, batteryInvert: false, states: {} });
  assert.deepEqual(reset.weather, { ...draft.weather, states: {} });
  assert.equal(reset.alerts, draft.alerts);
});
