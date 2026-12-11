/**
 * Views derived from the stored configuration: the effective configuration the app works with, the state
 * ids it needs and the masked form for the browser. Used by the config store (store.js), which caches the
 * results until the configuration or the server language changes.
 */
import { demoContent } from '../demo-content.js';
import { sanitizeModules } from '../modules.js';
import { ventilationStateIds } from '../ventilation.js';

/**
 * Secret fields (`[section, field, flag]`): in the browser's view each is replaced by a flag that tells
 * whether a value exists, without revealing it.
 */
const SECRET_FLAGS = [
  ['surveillance', 'password', 'passwordSet'],
  ['surveillance', 'deviceId', 'deviceIdSet'],
  ['frigate', 'password', 'passwordSet'],
  ['octoprint', 'apiKey', 'apiKeySet'],
  ['bambu', 'accessCode', 'accessCodeSet'],
  ['spotify', 'refreshToken', 'connected'],
  ['pushover', 'user', 'userSet'],
  ['pushover', 'token', 'tokenSet'],
];

/**
 * Effective configuration: the stored values; in demo mode the sample installation (worded in the server
 * language) replaces rooms, devices, energy, scenes, cameras and the weather station. Switched-off modules
 * drop what belongs to them.
 *
 * @param {object} raw stored configuration
 * @param {import('../extensions/registry.js').ExtensionRegistry|null} extensions installed external modules
 * @returns {object} a new object (`raw` is not modified)
 */
export function buildEffective(raw, extensions) {
  const cfg = structuredClone(raw);
  cfg.modules = sanitizeModules(cfg.modules);
  // only installed, valid external modules (disabled ones included, they are filtered where used)
  cfg.extensions = extensions ? extensions.sanitizeConfig(cfg.extensions) : {};
  if (cfg.demo) {
    const demo = demoContent();
    cfg.rooms = demo.rooms;
    cfg.devices = demo.devices;
    cfg.energy = demo.energy;
    cfg.scenes = demo.scenes;
    cfg.cameras = demo.cameras;
    cfg.weather = { ...cfg.weather, states: demo.weatherStates };
    // sample notifications, unless the user already defined own ones
    if (!cfg.alerts.length) {
      cfg.alerts = demo.alerts;
    }
  }
  if (!cfg.modules.weather) {
    cfg.weather.enabled = false;
  }
  if (!cfg.modules.mower) {
    cfg.devices = cfg.devices.filter((device) => device.type !== 'mower');
  }
  return cfg;
}

/**
 * Every state id a configuration refers to (devices, energy, weather, camera motion states, scene actions,
 * alerts, ventilation advice, datapoints of enabled external modules). Local kiosk datapoints
 * (homeapp.kiosk.*) are included; they are not requested from ioBroker.
 *
 * @param {object} cfg effective configuration
 * @param {import('../extensions/registry.js').ExtensionRegistry|null} extensions
 * @returns {Set<string>}
 */
export function collectStateIds(cfg, extensions) {
  const ids = new Set();
  const add = (id) => id && ids.add(id);
  for (const device of cfg.devices) {
    Object.values(device.states || {}).forEach(add);
  }
  Object.values(cfg.energy?.states || {}).forEach(add);
  if (cfg.modules?.weather !== false) {
    Object.values(cfg.weather?.states || {}).forEach(add);
  }
  for (const camera of cfg.cameras) {
    add(camera.motionState);
    add(camera.peopleState);
  }
  for (const scene of cfg.scenes) {
    for (const action of scene.actions || []) {
      add(action.state);
    }
  }
  for (const alert of cfg.alerts || []) {
    add(alert.state);
  }
  ventilationStateIds(cfg).forEach(add);
  extensions?.stateIds(cfg.extensions).forEach(add);
  return ids;
}

/**
 * Replaces the secrets of a configuration (in place) by flags: `passwordSet` / `deviceIdSet` /
 * `apiKeySet` / `accessCodeSet` / `connected` / `userSet` / `tokenSet` tell the browser whether a value
 * exists without revealing it.
 *
 * @param {object} cfg a copy of the stored or effective configuration
 * @returns {object} `cfg`
 */
export function maskSecrets(cfg) {
  for (const [section, field, flag] of SECRET_FLAGS) {
    cfg[section][flag] = Boolean(cfg[section][field]);
    delete cfg[section][field];
  }
  return cfg;
}
