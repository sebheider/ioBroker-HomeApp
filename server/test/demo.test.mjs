// Demo source: nothing is emitted once the simulation has been stopped.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DemoSource } from '../src/demo.js';
import { demoContent } from '../src/demo-content.js';
import { getServerLocale, setServerLocale } from '../src/i18n/index.js';

test('mower module can be disabled and re-enabled in demo mode', () => {
  const demo = new DemoSource();
  const mower = demo.content.devices.find((device) => device.type === 'mower');
  demo.start({ mower: false });
  assert.equal(demo.mower, null);
  for (const id of Object.values(mower.states)) {
    assert.equal(demo.states.has(id), false);
    assert.equal(demo.objects.has(id), false);
  }
  demo.start({ mower: true });
  assert.ok(demo.mower);
  assert.ok(demo.states.has(mower.states.state));
  demo.stop();
});

test('stop() cancels pending motion resets and travelling blinds', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval'] });
  const demo = new DemoSource();
  demo.start();
  const blind = demo.content.devices.find((d) => d.type === 'blind');
  const id = blind.states.position;
  demo.states.set(id, { val: 0, ts: 0, ack: true });
  await demo.set(id, 100);
  t.mock.timers.tick(400);
  assert.equal(demo.val(id), 10, 'the blind moves in steps');
  demo.later(() => demo.put('demo.0.x', true), 1000);
  demo.stop();
  let emitted = 0;
  demo.on('state', () => emitted++);
  t.mock.timers.tick(30000);
  assert.equal(emitted, 0);
  assert.equal(demo.travel.size, 0);
  assert.equal(demo.timers.size, 0);
});

test('blinds stop at their target, also for out-of-range values', async (t) => {
  t.mock.timers.enable({ apis: ['setInterval'] });
  const demo = new DemoSource();
  const blind = demo.content.devices.find((d) => d.type === 'blind');
  const id = blind.states.position;
  demo.states.set(id, { val: 90, ts: 0, ack: true });
  await demo.set(id, 150);
  t.mock.timers.tick(400 * 5);
  assert.equal(demo.val(id), 100);
  assert.equal(demo.travel.size, 0);
});

test('the installation is worded in the server language of each start; ids and datapoints stay the same', () => {
  const before = getServerLocale();
  const demo = new DemoSource();
  try {
    setServerLocale('en');
    demo.start();
    const en = demo.content;
    const enObjects = [...demo.objects.keys()];
    assert.equal(en.rooms.find((r) => r.id === 'wohnzimmer').name, 'Living room');
    assert.equal(demo.objects.get('demo.0.wz_decke.power').name, 'Ceiling light power');
    setServerLocale('de');
    demo.start();
    assert.equal(demo.content.rooms.find((r) => r.id === 'wohnzimmer').name, 'Wohnzimmer');
    assert.deepEqual(
      demo.content.devices.map((d) => [d.id, d.states]),
      en.devices.map((d) => [d.id, d.states]),
    );
    assert.deepEqual([...demo.objects.keys()], enObjects);
  } finally {
    demo.stop();
    setServerLocale(before);
  }
});

test('sample notifications keep the {value} placeholder of the alert rules in every language', () => {
  for (const locale of ['de', 'en']) {
    const co2 = demoContent(locale).alerts.find((a) => a.id === 'co2_buero');
    assert.match(co2.message, /\{value\} ppm/, locale);
  }
  assert.equal(demoContent('en').alerts.find((a) => a.id === 'frost').message, 'Risk of frost: {value} °C outside');
});
