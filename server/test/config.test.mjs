// The configuration store: loading and saving config.json, the settings editor (write-only secrets, cleaned
// sections), the demo mode and the upgrade of config files written by older versions.
import { test, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'homeapp-cfg-'));
// config/paths.js reads the data directory from this symbol once, when it is imported
globalThis[Symbol.for('homeapp.dataDir')] = dir;
const { ConfigStore, refreshSeconds } = await import('../src/config.js');
const { migrateConfig } = await import('../src/config/migrate.js');
const { History } = await import('../src/history.js');
const { getServerLocale, setServerLocale } = await import('../src/i18n/index.js');
const file = path.join(dir, 'config.json');

const editor = (store) => structuredClone(store.editableConfig());
const readSaved = () => JSON.parse(fs.readFileSync(file, 'utf8'));

beforeEach(() => {
  fs.rmSync(file, { force: true });
  fs.rmSync(`${file}.broken`, { force: true });
});

after(() => fs.rmSync(dir, { recursive: true, force: true }));

test('fresh install: live mode with the defaults; the generated tokens are stored once', () => {
  const store = new ConfigStore();
  assert.equal(store.isDemo, false);
  assert.equal(store.raw.demo, false);
  assert.equal(store.raw.app.language, 'auto');
  assert.deepEqual(store.effective.devices, []);
  assert.ok(store.raw.webhookToken && store.raw.kioskToken);
  assert.deepEqual([readSaved().webhookToken, readSaved().kioskToken], [store.raw.webhookToken, store.raw.kioskToken]);
  const again = new ConfigStore();
  assert.equal(again.raw.webhookToken, store.raw.webhookToken, 'tokens survive a restart');
  assert.equal(again.raw.kioskToken, store.raw.kioskToken);
});

test('optional modules survive restart', () => {
  const store = new ConfigStore();
  const cfg = editor(store);
  cfg.modules.printer = false;
  cfg.modules.mower = false;
  store.update(cfg);
  const again = new ConfigStore();
  assert.equal(again.effective.modules.printer, false);
  assert.equal(again.editableConfig().modules.mower, false);
});

test('demo mode shows the sample installation in the effective configuration only', () => {
  const store = new ConfigStore();
  assert.deepEqual(store.effective.alerts, [], 'no sample notifications without demo mode');
  const cfg = editor(store);
  cfg.demo = true;
  store.update(cfg);
  assert.equal(store.isDemo, true);
  assert.equal(readSaved().demo, true);
  assert.ok(store.effective.devices.length > 0, 'sample devices');
  assert.ok(store.effective.alerts.length > 0, 'demo mode shows sample notifications');
  assert.deepEqual(store.editableConfig().devices, [], 'the stored devices stay untouched');
  assert.equal(new ConfigStore().isDemo, true, 'survives a restart');
  const odd = editor(store);
  odd.demo = 'yes';
  store.update(odd);
  assert.equal(store.isDemo, false, 'only true switches the demo mode on');
  assert.equal(store.raw.demo, false);
});

test('disabled mower module filters devices only from effective configuration', () => {
  const store = new ConfigStore();
  const cfg = editor(store);
  cfg.devices = [{ id: 'm', type: 'mower', states: {} }];
  cfg.modules.mower = false;
  store.update(cfg);
  assert.equal(store.effective.devices.length, 0);
  assert.equal(store.editableConfig().devices.length, 1);
  const enabled = editor(store);
  enabled.modules.mower = true;
  store.update(enabled);
  assert.equal(store.effective.devices.length, 1);
});

test('app.language is cleaned: unknown values become "auto"', () => {
  fs.writeFileSync(file, JSON.stringify({ app: { language: 'fr' } }));
  const store = new ConfigStore();
  assert.equal(store.raw.app.language, 'auto');
  const cfg = editor(store);
  cfg.app.language = 'en';
  store.update(cfg);
  assert.equal(store.raw.app.language, 'en');
  cfg.app.language = 'klingon';
  store.update(cfg);
  assert.equal(store.raw.app.language, 'auto');
  assert.equal(readSaved().app.language, 'auto');
  cfg.app.language = 42;
  store.update(cfg);
  assert.equal(store.raw.app.language, 'auto');
});

test('secrets: the Surveillance Station password is write-only and kept when not sent', () => {
  const store = new ConfigStore();
  assert.equal(editor(store).surveillance.passwordSet, false);
  const cfg = editor(store);
  cfg.surveillance = { ...cfg.surveillance, enabled: true, host: '192.168.178.10', account: 'homeapp', password: 'typed' };
  store.update(cfg);
  assert.equal(store.raw.surveillance.password, 'typed');
  for (const view of [store.editableConfig(), store.publicConfig()]) {
    assert.equal(view.surveillance.password, undefined, 'never sent to the browser');
    assert.equal(view.surveillance.passwordSet, true);
  }
  // the editor sends the masked config back: the password stays
  store.update(editor(store));
  assert.equal(store.raw.surveillance.password, 'typed');
  assert.equal('passwordSet' in store.raw.surveillance, false);
  const replaced = editor(store);
  replaced.surveillance.password = 'new';
  store.update(replaced);
  assert.equal(store.raw.surveillance.password, 'new');
});

test('secrets: the Frigate password is write-only and kept when not sent; the section is cleaned', () => {
  const store = new ConfigStore();
  assert.equal(editor(store).frigate.passwordSet, false);
  const cfg = editor(store);
  cfg.frigate = {
    ...cfg.frigate,
    enabled: true,
    host: 'https://frigate.local:8971/',
    username: 'viewer',
    password: 'typed',
    instance: 'frigate.0',
  };
  store.update(cfg);
  assert.deepEqual(
    [store.raw.frigate.host, store.raw.frigate.port, store.raw.frigate.https, store.raw.frigate.password],
    ['frigate.local', 8971, true, 'typed'],
  );
  for (const view of [store.editableConfig(), store.publicConfig()]) {
    assert.equal(view.frigate.password, undefined, 'never sent to the browser');
    assert.equal(view.frigate.passwordSet, true);
  }
  store.update(editor(store));
  assert.equal(store.raw.frigate.password, 'typed');
  assert.equal('passwordSet' in store.raw.frigate, false);
});

test('unchanged account does not reset the device token', () => {
  const store = new ConfigStore();
  store.setDeviceId('token');
  const cfg = editor(store);
  cfg.surveillance.account = 'homeapp';
  store.update(cfg);
  assert.equal(store.raw.surveillance.deviceId, '');
  store.setDeviceId('token');
  store.update(editor(store));
  assert.equal(store.raw.surveillance.deviceId, 'token');
});

test('pop-up options, notifications and page layouts are cleaned on save; alerts are subscribed', () => {
  fs.writeFileSync(file, JSON.stringify({ demo: true }));
  const store = new ConfigStore();
  assert.equal(store.raw.app.popupPosition, 'center');
  assert.equal(store.raw.app.popupSize, 'large');
  assert.ok(store.effective.alerts.length > 0, 'demo mode shows sample notifications');
  const cfg = editor(store);
  cfg.app.popupPosition = 'somewhere';
  cfg.app.popupSize = 'full';
  cfg.alerts = [{ name: 'Frost', state: 'demo.0.custom.temp', op: '<', value: '3' }];
  cfg.layouts = { lights: { groupBy: 'none' } };
  store.update(cfg);
  assert.equal(store.raw.app.popupPosition, 'center');
  assert.equal(store.raw.app.popupSize, 'full');
  assert.equal(store.raw.alerts[0].value, 3);
  assert.equal(store.raw.layouts.lights.groupBy, 'none');
  assert.equal(store.raw.layouts.climate.groupBy, 'default');
  assert.equal(store.effective.alerts.length, 1, 'own notifications replace the samples');
  assert.ok(store.stateIds().has('demo.0.custom.temp'));
});

test('camera refresh rates for the app and the pop-up are separate, with defaults and limits', () => {
  const store = new ConfigStore();
  assert.equal(store.raw.app.snapshotRefreshSeconds, 3);
  assert.equal(store.raw.app.popupSnapshotRefreshSeconds, 1);
  assert.equal(store.publicConfig().app.popupSnapshotRefreshSeconds, 1);
  const cfg = editor(store);
  cfg.app.snapshotRefreshSeconds = 10;
  cfg.app.popupSnapshotRefreshSeconds = 2;
  store.update(cfg);
  assert.equal(store.raw.app.snapshotRefreshSeconds, 10);
  assert.equal(store.raw.app.popupSnapshotRefreshSeconds, 2);
  const bad = editor(store);
  bad.app.snapshotRefreshSeconds = 0;
  delete bad.app.popupSnapshotRefreshSeconds;
  store.update(bad);
  assert.equal(store.raw.app.snapshotRefreshSeconds, 0.5);
  assert.equal(store.raw.app.popupSnapshotRefreshSeconds, 1, 'missing value falls back to the default');
  assert.equal(refreshSeconds('abc', 1), 1);
  assert.equal(refreshSeconds(null, 3), 3);
  assert.equal(refreshSeconds(9999, 3), 300);
});

test('config files without the pop-up refresh rate keep the previous behaviour', () => {
  fs.writeFileSync(file, JSON.stringify({ app: { name: 'Alt', snapshotRefreshSeconds: 5 } }));
  const store = new ConfigStore();
  assert.equal(store.raw.app.snapshotRefreshSeconds, 5);
  assert.equal(store.raw.app.popupSnapshotRefreshSeconds, 1);
  assert.equal(store.raw.app.popupLiveVideo, true, 'live video is on for existing installations');
});

test('the live video of the pop-up can be switched off', () => {
  const store = new ConfigStore();
  assert.equal(store.publicConfig().app.popupLiveVideo, true);
  const cfg = editor(store);
  cfg.app.popupLiveVideo = false;
  store.update(cfg);
  assert.equal(store.raw.app.popupLiveVideo, false);
  const missing = editor(store);
  delete missing.app.popupLiveVideo;
  store.update(missing);
  assert.equal(store.raw.app.popupLiveVideo, true);
});

test('effective configuration is cached until the file or the server language changes', () => {
  const store = new ConfigStore();
  assert.equal(store.effective, store.effective, 'repeated reads share one object');
  assert.equal(store.stateIds(), store.stateIds());
  const before = store.effective;
  const cfg = editor(store);
  cfg.app.name = 'Neu';
  store.update(cfg);
  assert.notEqual(store.effective, before, 'saving rebuilds it');
  assert.equal(store.effective.app.name, 'Neu');
  const saved = store.effective;
  store.setDeviceId('token');
  assert.notEqual(store.effective, saved, 'a new device token rebuilds it');
  // the sample installation of the demo mode is worded in the server language
  const current = store.effective;
  const ids = store.stateIds();
  const locale = getServerLocale();
  setServerLocale(locale === 'en' ? 'de' : 'en');
  try {
    assert.notEqual(store.effective, current, 'another server language rebuilds it');
    assert.notEqual(store.stateIds(), ids);
    assert.equal(store.effective, store.effective);
  } finally {
    setServerLocale(locale);
  }
});

test('the custom start page is saved on its own and kept when the settings are saved', () => {
  const store = new ConfigStore();
  assert.deepEqual(store.raw.customDashboard, { widgets: [] });
  let pushed = null;
  store.on('dashboard', (d) => (pushed = d));
  let restarted = false;
  store.on('change', () => (restarted = true));
  const saved = store.setDashboard({ widgets: [{ id: 'a', type: 'clock', x: 0, y: 0, w: 4, h: 3 }, { type: 'evil' }] });
  assert.deepEqual(
    saved.widgets.map((w) => w.id),
    ['a'],
  );
  assert.equal(pushed, saved);
  assert.equal(restarted, false, 'saving the start page does not restart the integrations');
  assert.equal(store.publicConfig().customDashboard.widgets.length, 1);
  // a settings page opened before the start page was designed sends the old (empty) start page
  const cfg = editor(store);
  cfg.customDashboard = { widgets: [] };
  store.update(cfg);
  assert.equal(store.raw.customDashboard.widgets.length, 1);
  assert.equal(JSON.parse(fs.readFileSync(file, 'utf8')).customDashboard.widgets[0].type, 'clock');
});

test('OctoPrint: the API key is write-only, kept when not sent and the section is cleaned', () => {
  const store = new ConfigStore();
  assert.equal(store.raw.octoprint.enabled, false);
  assert.equal(editor(store).octoprint.apiKeySet, false);
  const cfg = editor(store);
  cfg.octoprint = { ...cfg.octoprint, enabled: true, host: 'http://192.168.178.15/', apiKey: 'SECRET', popupMinutes: 0 };
  store.update(cfg);
  assert.equal(store.raw.octoprint.apiKey, 'SECRET');
  assert.equal(store.raw.octoprint.host, '192.168.178.15');
  assert.equal(store.raw.octoprint.popupMinutes, 1);
  for (const view of [store.editableConfig(), store.publicConfig()]) {
    assert.equal(view.octoprint.apiKey, undefined, 'never sent to the browser');
    assert.equal(view.octoprint.apiKeySet, true);
  }
  // the editor sends the masked config back: the key stays
  const again = editor(store);
  again.octoprint.popupMinutes = 30;
  store.update(again);
  assert.equal(store.raw.octoprint.apiKey, 'SECRET');
  assert.equal(store.raw.octoprint.popupMinutes, 30);
  assert.equal('apiKeySet' in store.raw.octoprint, false);
  const replaced = editor(store);
  replaced.octoprint.apiKey = 'NEW';
  store.update(replaced);
  assert.equal(store.raw.octoprint.apiKey, 'NEW');
  // a config file from before the printer existed gets the defaults
  fs.writeFileSync(file, JSON.stringify({ app: { name: 'Alt' } }));
  assert.equal(new ConfigStore().raw.octoprint.popupMinutes, 15);
});

test('Pushover: user key and token are write-only and kept when not sent', () => {
  const store = new ConfigStore();
  const cfg = editor(store);
  cfg.pushover = { ...cfg.pushover, enabled: true, user: 'USERKEY', token: 'APPTOKEN' };
  store.update(cfg);
  for (const view of [store.editableConfig(), store.publicConfig()]) {
    assert.equal(view.pushover.user, undefined, 'never sent to the browser');
    assert.equal(view.pushover.token, undefined);
    assert.equal(view.pushover.userSet && view.pushover.tokenSet, true);
  }
  const again = editor(store);
  again.pushover.events.motion.enabled = true;
  store.update(again);
  assert.deepEqual(
    [store.raw.pushover.user, store.raw.pushover.token, store.raw.pushover.events.motion.enabled],
    ['USERKEY', 'APPTOKEN', true],
  );
  assert.equal('userSet' in store.raw.pushover, false);
});

test('Bambu Lab: the access code is write-only and kept when not sent', () => {
  const store = new ConfigStore();
  assert.equal(store.raw.bambu.camera, 'auto');
  const cfg = editor(store);
  cfg.octoprint = { ...cfg.octoprint, enabled: true, type: 'bambu' };
  cfg.bambu = { ...cfg.bambu, host: '192.168.178.20', serial: '01p00a123', accessCode: 'CODE1234' };
  store.update(cfg);
  assert.equal(store.raw.octoprint.type, 'bambu');
  assert.equal(store.raw.bambu.serial, '01P00A123');
  assert.equal(store.raw.bambu.accessCode, 'CODE1234');
  const view = store.editableConfig();
  assert.equal(view.bambu.accessCode, undefined, 'never sent to the browser');
  assert.equal(view.bambu.accessCodeSet, true);
  const again = editor(store);
  again.bambu.camera = 'off';
  store.update(again);
  assert.equal(store.raw.bambu.accessCode, 'CODE1234');
  assert.equal(store.raw.bambu.camera, 'off');
  assert.equal('accessCodeSet' in store.raw.bambu, false);
});

test('Spotify: the login is stored by the login only, never sent to the browser and dropped with another client id', () => {
  const store = new ConfigStore();
  assert.equal(store.raw.spotify.enabled, false);
  const cfg = editor(store);
  cfg.spotify = { ...cfg.spotify, enabled: true, clientId: 'cid', refreshToken: 'FROM-BROWSER', account: 'Fake' };
  store.update(cfg);
  assert.equal(store.raw.spotify.refreshToken, '', 'the browser can not set the token');
  assert.equal(store.raw.spotify.account, '');
  store.setSpotifyAuth({ refreshToken: 'RT', account: 'Alex' });
  assert.equal(new ConfigStore().raw.spotify.refreshToken, 'RT', 'persisted');
  for (const view of [store.editableConfig(), store.publicConfig()]) {
    assert.equal(view.spotify.refreshToken, undefined);
    assert.equal(view.spotify.connected, true);
    assert.equal(view.spotify.account, 'Alex');
  }
  assert.equal(store.effective.spotify.refreshToken, 'RT');
  const again = editor(store);
  again.spotify.device = 'AV-Receiver';
  store.update(again);
  assert.equal(store.raw.spotify.refreshToken, 'RT', 'kept when other settings are saved');
  assert.equal(store.raw.spotify.device, 'AV-Receiver');
  store.setSpotifyAuth({ refreshToken: 'RT2' });
  assert.equal(store.raw.spotify.account, 'Alex', 'null keeps the account');
  const other = editor(store);
  other.spotify.clientId = 'other';
  store.update(other);
  assert.equal(store.raw.spotify.refreshToken, '');
  assert.equal(store.raw.spotify.account, '');
});

test('config.json with valid JSON that is no object counts as broken and starts with the defaults', () => {
  fs.writeFileSync(file, 'null');
  const store = new ConfigStore();
  assert.equal(fs.readFileSync(`${file}.broken`, 'utf8'), 'null');
  assert.equal(store.raw.version, 1);
  assert.ok(store.raw.kioskToken, 'defaults are complete');
});

test('a failed save leaves the store unchanged', (t) => {
  const store = new ConfigStore();
  const before = structuredClone(store.raw);
  const cfg = editor(store);
  cfg.surveillance.host = 'changed.example';
  cfg.demo = true;
  t.mock.method(fs, 'renameSync', () => {
    throw Object.assign(new Error('disk full'), { code: 'ENOSPC' });
  });
  assert.throws(() => store.update(cfg), { code: 'ENOSPC' });
  assert.throws(() => store.setDashboard({ widgets: [] }), { code: 'ENOSPC' });
  assert.deepEqual(store.raw, before);
  assert.equal(store.isDemo, false);
  assert.equal(store.effective.surveillance.host, before.surveillance.host);
  assert.equal(readSaved().surveillance.host, before.surveillance.host, 'the file keeps the previous state');
});

test('migrateConfig: the demo mode of a legacy iobroker section survives only when it was picked by hand', () => {
  const handPicked = { iobroker: { mode: 'demo', host: '10.0.0.1', password: 'secret' }, userSet: ['iobroker.mode'] };
  assert.equal(migrateConfig(handPicked), true);
  assert.deepEqual(handPicked, { demo: true });

  // the standalone server fell back to the demo mode by itself; inside web the live mode applied instead
  for (const userSet of [[], ['iobroker.host'], undefined, 'iobroker.mode']) {
    const defaulted = { iobroker: { mode: 'demo' }, userSet };
    assert.equal(migrateConfig(defaulted), true);
    assert.deepEqual(defaulted, { demo: false }, `userSet ${JSON.stringify(userSet)}`);
  }

  const live = { iobroker: { mode: 'socketio', host: '192.168.178.10' }, userSet: ['iobroker.mode', 'iobroker.host'] };
  assert.equal(migrateConfig(live), true);
  assert.deepEqual(live, { demo: false });

  // a stored demo setting wins over a stale iobroker section
  const both = { demo: false, iobroker: { mode: 'demo' }, userSet: ['iobroker.mode'] };
  assert.equal(migrateConfig(both), true);
  assert.deepEqual(both, { demo: false });
});

test('migrateConfig: userSet and the Home Assistant section are dropped; current files stay untouched', () => {
  const old = { app: { name: 'Haus' }, userSet: ['app.name'], homeassistant: { url: 'http://example.test:8123', token: 'example-secret' } };
  assert.equal(migrateConfig(old), true);
  assert.deepEqual(old, { app: { name: 'Haus' } });

  const current = { demo: false, app: { name: 'Haus' } };
  assert.equal(migrateConfig(current), false);
  assert.deepEqual(current, { demo: false, app: { name: 'Haus' } });
  assert.equal(migrateConfig({}), false);
});

test('a config.json written by an old version is migrated and saved on load', () => {
  fs.writeFileSync(
    file,
    JSON.stringify({
      webhookToken: 'hook',
      kioskToken: 'kiosk',
      iobroker: { mode: 'demo', host: '192.168.178.10', port: 8082, user: 'homeapp', password: 'iobroker-secret' },
      userSet: ['iobroker.mode', 'surveillance.port'],
      homeassistant: { url: 'http://example.test:8123', token: 'example-secret', verifySsl: true },
      surveillance: { enabled: true, host: '192.168.178.10', port: 50010, https: true },
    }),
  );
  const store = new ConfigStore();
  assert.equal(store.isDemo, true, 'the demo mode chosen by hand is kept');
  assert.deepEqual(
    [store.raw.surveillance.host, store.raw.surveillance.port, store.raw.surveillance.https],
    ['192.168.178.10', 50010, true],
  );
  assert.deepEqual([store.raw.webhookToken, store.raw.kioskToken], ['hook', 'kiosk']);
  const content = readSaved();
  assert.equal(content.demo, true, 'the migrated file is written right away');
  for (const key of ['iobroker', 'userSet', 'homeassistant']) {
    assert.equal(key in store.raw, false, key);
    assert.equal(key in content, false, key);
  }
  assert.doesNotMatch(fs.readFileSync(file, 'utf8'), /secret/, 'the old credentials are gone from the file');
  assert.equal(editor(store).iobroker, undefined);

  // an outdated settings page that still sends the old sections changes nothing
  const cfg = editor(store);
  cfg.iobroker = { mode: 'socketio', host: 'stale.example' };
  cfg.homeassistant = { url: 'http://stale.test', token: 'x' };
  cfg.userSet = ['iobroker.host'];
  store.update(cfg);
  assert.equal(store.isDemo, true);
  for (const key of ['iobroker', 'userSet', 'homeassistant']) {
    assert.equal(key in store.raw, false, key);
    assert.equal(key in readSaved(), false, key);
  }

  // a current file is not written again on load
  const compact = JSON.stringify({ webhookToken: 'hook', kioskToken: 'kiosk', demo: false });
  fs.writeFileSync(file, compact);
  new ConfigStore();
  assert.equal(fs.readFileSync(file, 'utf8'), compact);
});

test('setup assistant: a fresh install starts unconfigured; the state is cleaned and survives a restart', () => {
  const store = new ConfigStore();
  assert.deepEqual(store.raw.setup, { completed: false, completedAt: null, systems: [] });
  assert.deepEqual(store.publicConfig().setup, store.raw.setup, 'the browser learns whether to open the assistant');
  const cfg = editor(store);
  cfg.setup = { completed: true, completedAt: '2026-12-10T09:00:00.000Z', systems: ['pv', 'pv', 'unknown', 'printer'] };
  store.update(cfg);
  assert.deepEqual(new ConfigStore().raw.setup, { completed: true, completedAt: '2026-12-10T09:00:00.000Z', systems: ['pv', 'printer'] });
  cfg.setup = { completed: 'yes', completedAt: 'tomorrow', systems: 'pv' };
  store.update(cfg);
  assert.deepEqual(store.raw.setup, { completed: false, completedAt: null, systems: [] });
});

test('migrateConfig: installations with rooms or devices from before the assistant count as set up', () => {
  const withHome = { devices: [{ id: 'lamp', type: 'light' }] };
  assert.equal(migrateConfig(withHome), true);
  assert.equal(withHome.setup.completed, true);
  const empty = { rooms: [], devices: [] };
  assert.equal(migrateConfig(empty), false);
  assert.equal(empty.setup, undefined, 'an empty installation gets the assistant');
  const decided = { rooms: [{ id: 'k' }], setup: { completed: false } };
  assert.equal(migrateConfig(decided), false);
  assert.equal(decided.setup.completed, false, 'a stored state is kept');
});

test('History drops series that are no longer sampled once they are older than 48 h, and ignores broken entries', () => {
  const historyFile = path.join(dir, 'history.json');
  const old = Date.now() - 49 * 3600 * 1000;
  const recent = Date.now() - 3600 * 1000;
  fs.writeFileSync(
    historyFile,
    JSON.stringify({
      gone: [[old, 1]],
      mixed: [
        [old, 1],
        [recent, 2],
      ],
      broken: 'x',
      live: [],
    }),
  );
  const history = new History();
  assert.equal(history.data.broken, undefined);
  history.getStates = () => [
    ['live', { val: 5 }],
    ['text', { val: 'on' }],
  ];
  history.sample();
  assert.deepEqual(Object.keys(history.data).sort(), ['live', 'mixed']);
  assert.deepEqual(history.data.mixed, [[recent, 2]]);
  assert.equal(history.data.live.length, 1);
  fs.rmSync(historyFile, { force: true });
});
