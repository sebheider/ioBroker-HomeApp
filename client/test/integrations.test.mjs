import { test } from 'node:test';
import assert from 'node:assert/strict';
import { adapterInstancesOf, adapterState } from '../src/lib/integrations.ts';

test('the adapter instances of a device come from its datapoint ids, without datapoints of the app itself', () => {
  const ids = [
    'navimow.0.m.status.battery',
    'e3dc-rscp.1.EMS.POWER_PV',
    'navimow.0.m.remote.start',
    'homeapp.kiosk.lux',
    '',
    null,
    'javascript',
    'mqtt.x.y',
  ];
  assert.deepEqual(adapterInstancesOf(ids), ['navimow.0', 'e3dc-rscp.1']);
  assert.deepEqual(adapterInstancesOf([]), []);
});

test('an adapter runs if one instance is alive; without instances it is missing, in demo mode unknown', () => {
  assert.equal(
    adapterState({
      instances: [
        { id: 'system.adapter.navimow.0', enabled: true, alive: false },
        { id: 'system.adapter.navimow.1', enabled: true, alive: true },
      ],
    }),
    'running',
  );
  assert.equal(adapterState({ instances: [{ id: 'system.adapter.navimow.0', enabled: false, alive: false }] }), 'stopped');
  assert.equal(adapterState({ instances: [] }), 'missing');
  assert.equal(adapterState({ instances: null }), 'unknown');
});
