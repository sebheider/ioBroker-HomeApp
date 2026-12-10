/**
 * Integrations: which ioBroker adapters the app can take devices from automatically, and their state.
 *
 * HomeApp takes all device data from ioBroker. For a few areas it knows where particular adapters keep their
 * datapoints and sets the devices up by itself (automatic discovery):
 *   - profile based (profiles.js / engine.js): lawn mower, PV system, heat pump, air conditioner, weather
 *     station – one JSON profile per adapter, own profiles can be added in the instance data folder,
 *   - code based (discovery/hue.js, discovery/homematic.js): lights of Philips Hue and the Homematic devices.
 * Any other adapter works as well: through the ioBroker standard roles (discovery/generic.js) or by
 * assigning the datapoints by hand in the settings. The app tells the user which adapter an integration
 * needs and whether that adapter is installed and running ({@link IntegrationRegistry#status}, shown in
 * Settings → Help and in the discovery dialog).
 */
import path from 'node:path';
import { loadProfiles } from './profiles.js';

export { applyProfiles, unitsOf } from './engine.js';
export { CATEGORIES, compileProfile, loadProfiles } from './profiles.js';

/** Integrations whose discovery is code (not a profile): areas, manufacturer and adapter. */
const CODE_INTEGRATIONS = Object.freeze([
  { id: 'hue', areas: ['lights'], vendor: 'Philips Hue', adapter: 'hue' },
  { id: 'homematic', areas: ['heating', 'blinds', 'switches', 'sensors'], vendor: 'Homematic / HomematicIP', adapter: 'hm-rpc' },
]);

/**
 * Number of configured devices (the PV system and the weather station count as one each) fed by an adapter.
 *
 * @param {string} adapter adapter name, e.g. `hue`
 * @param {{devices?: Array<{states?: Record<string, string>}>, energy?: {states?: Record<string, string>}, weather?: {states?: Record<string, string>}}} config
 *   the effective configuration
 * @returns {number} number of devices
 */
function devicesOf(adapter, config) {
  const prefix = `${adapter}.`;
  const fed = (states) => Object.values(states ?? {}).some((id) => typeof id === 'string' && id.startsWith(prefix));
  return (
    (config.devices ?? []).filter((device) => fed(device.states)).length +
    (fed(config.energy?.states) ? 1 : 0) +
    (fed(config.weather?.states) ? 1 : 0)
  );
}

/** Integration profiles plus the code-based integrations, with the status of their adapters. */
export class IntegrationRegistry {
  /**
   * @param {{ownDir?: string|null, builtinDir?: string}} [options] `ownDir`: folder of own profiles
   *   (default: none); `builtinDir`: folder of the built-in profiles (tests)
   */
  constructor({ ownDir = null, builtinDir } = {}) {
    this.ownDir = ownDir;
    const { profiles, errors } = loadProfiles({ ownDir, ...(builtinDir ? { builtinDir } : {}) });
    /** Compiled profiles, applied by the discovery. */
    this.profiles = profiles;
    /** Own profile files that could not be used: `{file, error}`. */
    this.errors = errors;
    for (const { file, error } of errors) {
      console.warn(`Integration profile ${path.join(ownDir ?? '', file)} skipped: ${error}`);
    }
  }

  /**
   * Every integration: areas, manufacturer, adapter and how it is discovered.
   *
   * @returns {{id: string, areas: string[], vendor: string, adapter: string, discovery: 'profile'|'code', own: boolean}[]}
   */
  list() {
    return [
      ...this.profiles.map((p) => ({
        id: p.id,
        areas: [...p.categories],
        vendor: p.vendor,
        adapter: p.adapter,
        discovery: 'profile',
        own: p.source === 'own',
      })),
      ...CODE_INTEGRATIONS.map((entry) => ({ ...entry, areas: [...entry.areas], discovery: 'code', own: false })),
    ];
  }

  /**
   * The integrations with the state of their adapter and the number of configured devices they feed.
   *
   * @param {{source: {adapterInstances?: (adapters: string[]) => Promise<Map<string, {id: string, enabled: boolean, alive: boolean}[]>|null>}, config: object, demo: boolean}} options `source`: the active
   *   state source (only the ioBroker source knows adapter instances), `config`: the effective configuration
   * @returns {Promise<{demo: boolean, integrations: object[], profileErrors: {file: string, error: string}[]}>}
   *   per integration additionally `instances` (`[{id, enabled, alive}]`, null when unknown, e.g. in demo mode)
   *   and `devices`
   */
  async status({ source, config, demo }) {
    const entries = this.list();
    const adapters = [...new Set(entries.map((e) => e.adapter))];
    const instances = demo || !source?.adapterInstances ? null : await source.adapterInstances(adapters).catch(() => null);
    return {
      demo,
      integrations: entries.map((entry) => ({
        ...entry,
        instances: instances?.get(entry.adapter) ?? null,
        devices: devicesOf(entry.adapter, config),
      })),
      profileErrors: this.errors,
    };
  }
}
