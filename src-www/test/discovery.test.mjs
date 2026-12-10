import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mergeById, mergeDevices } from '../src/lib/discovery.ts';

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
