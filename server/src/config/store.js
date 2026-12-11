/**
 * The configuration store: loads and persists config.json and applies the changes of the settings page.
 *
 * Flow: app/context.js creates one ConfigStore at start-up; the settings page saves through
 * `PUT /api/config` -> {@link ConfigStore#update}, which persists the file and emits `change`; the runtime
 * (app/runtime.js) then re-applies the configuration (app/apply-config.js). The start page has its own
 * `PUT /api/dashboard` -> {@link ConfigStore#setDashboard} (event `dashboard`), so the two editors cannot
 * overwrite each other. Integrations store what they obtain themselves (DSM device token, Spotify login)
 * without a restart ({@link ConfigStore#setDeviceId}, {@link ConfigStore#setSpotifyAuth}).
 *
 * Every write goes through {@link ConfigStore#commit}: the new state is written to disk first (atomically)
 * and only then becomes the in-memory state. A failed write therefore leaves memory and file in agreement
 * instead of running with a configuration that is lost on the next restart.
 */
import fs from 'node:fs';
import { EventEmitter } from 'node:events';
import { sanitizeAlerts } from '../alerts.js';
import { sanitizeBambu } from '../bambu.js';
import { sanitizeDashboard } from '../dashboard.js';
import { sanitizeFrigate } from '../frigate/config.js';
import { LocalizedError, getServerLocale, sanitizeLanguageSetting } from '../i18n/index.js';
import { sanitizeKiosk } from '../kiosk.js';
import { sanitizeLayouts } from '../layouts.js';
import { sanitizeModules } from '../modules.js';
import { sanitizeOctoPrint } from '../octoprint.js';
import { sanitizePushover } from '../pushover.js';
import { sanitizeSpotify } from '../spotify.js';
import { sanitizeVentilation } from '../ventilation.js';
import { sanitizeWaste } from '../waste.js';
import { sanitizeWeather } from '../weather.js';
import { writeFileAtomic } from '../util/fs.js';
import { isObj, merge } from '../util/object.js';
import { CONFIG_VERSION, defaults, sanitizeAppSettings, sanitizeSetup } from './defaults.js';
import { buildEffective, collectStateIds, maskSecrets } from './effective.js';
import { migrateConfig } from './migrate.js';
import { CONFIG_FILE, DATA_DIR } from './paths.js';

/** How often a busy config.json is renamed again before saving fails (see writeFileAtomic). */
const PERSIST_RETRIES = 6;
/** Longest Spotify account name stored. */
const MAX_ACCOUNT_LENGTH = 100;

/** Sections cleaned whenever config.json is loaded (older or hand-edited files may lack fields). */
const LOAD_SANITIZERS = [
  ['customDashboard', sanitizeDashboard],
  ['frigate', sanitizeFrigate],
  ['octoprint', sanitizeOctoPrint],
  ['bambu', sanitizeBambu],
  ['spotify', sanitizeSpotify],
  ['kiosk', sanitizeKiosk],
  ['waste', sanitizeWaste],
  ['ventilation', sanitizeVentilation],
  ['pushover', sanitizePushover],
  ['modules', sanitizeModules],
  ['setup', sanitizeSetup],
];

/** Sections cleaned whenever the settings editor saves (the `app` section: see sanitizeAppSettings). */
const SAVE_SANITIZERS = [
  ['frigate', sanitizeFrigate],
  ['octoprint', sanitizeOctoPrint],
  ['bambu', sanitizeBambu],
  ['pushover', sanitizePushover],
  ['spotify', sanitizeSpotify],
  ['kiosk', sanitizeKiosk],
  ['waste', sanitizeWaste],
  ['ventilation', sanitizeVentilation],
  ['modules', sanitizeModules],
  ['weather', sanitizeWeather],
  ['alerts', sanitizeAlerts],
  ['layouts', sanitizeLayouts],
  ['setup', sanitizeSetup],
];

/**
 * Write-only secrets of the settings editor (`[section, field]`): the browser only learns whether they are
 * set (see maskSecrets) and sends them empty unless the user typed a new value.
 */
const EDITOR_SECRETS = [
  ['surveillance', 'password'],
  ['frigate', 'password'],
  ['octoprint', 'apiKey'],
  ['bambu', 'accessCode'],
  ['pushover', 'user'],
  ['pushover', 'token'],
];

/** Fields of the `surveillance` section that only exist in the editor (flags and one-time inputs). */
const SURVEILLANCE_EDITOR_FIELDS = ['passwordSet', 'deviceIdSet', 'otp', 'resetDeviceId'];

/**
 * Writes config.json atomically (temp file + rename, retried while the file is busy).
 *
 * @param {object} raw complete stored configuration to write
 */
function writeConfigFile(raw) {
  writeFileAtomic(CONFIG_FILE, JSON.stringify(raw, null, 2), { retries: PERSIST_RETRIES });
}

/**
 * Reads config.json. An unreadable file is kept as `config.json.broken` for the user and replaced by the
 * defaults.
 *
 * @returns {{loaded: Record<string, unknown>, existed: boolean}}
 */
function readConfigFile() {
  if (!fs.existsSync(CONFIG_FILE)) {
    return { loaded: {}, existed: false };
  }
  try {
    const loaded = JSON.parse(fs.readFileSync(CONFIG_FILE, 'utf8'));
    // valid JSON that is no object (`null`, a list, a number) is as unusable as broken JSON
    if (!isObj(loaded)) {
      throw new Error('the content is not a JSON object');
    }
    return { loaded, existed: true };
  } catch (err) {
    console.error(`config.json could not be read, starting with the defaults: ${err.message}`);
    fs.copyFileSync(CONFIG_FILE, `${CONFIG_FILE}.broken`);
    return { loaded: {}, existed: true };
  }
}

/**
 * The stored configuration as loaded: upgraded, defaults filled in, sections cleaned.
 *
 * @returns {{raw: object, outdated: boolean}} `outdated`: the file must be written again (it did not exist,
 *   was upgraded or lacked a token – newly generated tokens would otherwise change with every restart)
 */
function loadStoredConfig() {
  const { loaded, existed } = readConfigFile();
  const migrated = migrateConfig(loaded);
  const raw = merge(defaults(), loaded);
  for (const [key, sanitize] of LOAD_SANITIZERS) {
    raw[key] = sanitize(raw[key]);
  }
  raw.demo = raw.demo === true;
  raw.app.language = sanitizeLanguageSetting(raw.app.language);
  if (!isObj(raw.extensions)) {
    raw.extensions = {};
  }
  return { raw, outdated: !existed || migrated || !loaded.webhookToken || !loaded.kioskToken };
}

/**
 * Keeps the stored value of every write-only secret the editor did not send.
 *
 * @param {Record<string, Record<string, unknown>>} merged the configuration to store (changed in place)
 * @param {Record<string, Record<string, unknown>>} submitted the configuration as sent by the editor
 * @param {Record<string, Record<string, unknown>>} previous the stored configuration
 */
function keepUnsentSecrets(merged, submitted, previous) {
  for (const [section, field] of EDITOR_SECRETS) {
    if (!submitted[section]?.[field]) {
      merged[section][field] = previous[section][field];
    }
  }
}

/**
 * The Spotify login is only written by the login itself (see setSpotifyAuth); another client id ends it.
 *
 * @param {{clientId?: string, refreshToken?: string, account?: string}} spotify the section to store (changed in place)
 * @param {{clientId?: string, refreshToken?: string, account?: string}} previous the stored section
 */
function keepSpotifyLogin(spotify, previous) {
  const sameApp = spotify.clientId === previous.clientId;
  spotify.refreshToken = sameApp ? previous.refreshToken : '';
  spotify.account = sameApp ? previous.account : '';
}

/**
 * Surveillance Station 2-factor login: the device token DSM issued belongs to one account and is dropped
 * when the account changes or when the editor asks for it (`resetDeviceId`); a one-time code (`otp`) is not
 * stored. Removes the editor-only fields from `surveillance`.
 *
 * @param {object} surveillance the section to store (changed in place)
 * @param {object|undefined} submitted the section as sent by the editor
 * @param {object} previous the stored section
 * @returns {string|null} the one-time code for the next login attempt
 */
function applySurveillanceLogin(surveillance, submitted, previous) {
  const accountChanged = surveillance.account !== previous.account;
  surveillance.deviceId = accountChanged || submitted?.resetDeviceId ? '' : previous.deviceId;
  for (const key of SURVEILLANCE_EDITOR_FIELDS) {
    delete surveillance[key];
  }
  return submitted?.otp ? String(submitted.otp) : null;
}

/** Persistent configuration; emits `change` after every {@link update} and `dashboard` after {@link setDashboard}. */
export class ConfigStore extends EventEmitter {
  /** Cached effective configuration and its state ids (see {@link ConfigStore#effective}). */
  #cache = null;
  /** Installed external modules (see {@link setExtensions}); null until the registry is attached. */
  #extensions = null;
  /** One-time 2-factor code for the next Surveillance Station login (see {@link takeOtp}). */
  #pendingOtp = null;

  /** Loads config.json (creating the data directory) and writes it back if it was missing or outdated. */
  constructor() {
    super();
    fs.mkdirSync(DATA_DIR, { recursive: true });
    const { raw, outdated } = loadStoredConfig();
    /** The stored configuration (defaults filled in, sections cleaned). Replaced as a whole by {@link commit}. */
    this.raw = raw;
    if (outdated) {
      this.persist();
    }
  }

  /**
   * Writes the stored configuration.
   *
   * @throws {Error} if the file cannot be written
   */
  persist() {
    writeConfigFile(this.raw);
  }

  /**
   * Makes `raw` the stored configuration: the file is written first, the in-memory state and the cache
   * only change once that succeeded.
   *
   * @param {object} raw complete new stored configuration
   * @throws {Error} if the file cannot be written – the store then keeps its previous state
   */
  commit(raw) {
    writeConfigFile(raw);
    this.raw = raw;
    this.#cache = null;
  }

  /**
   * Cache entry for the current stored configuration and server language (the sample installation of the
   * demo mode is worded in the server language); rebuilt when either changes.
   */
  #current() {
    const key = getServerLocale();
    if (this.#cache?.key !== key) {
      this.#cache = { key, cfg: buildEffective(this.raw, this.#extensions), ids: null };
    }
    return this.#cache;
  }

  /**
   * Cleans the stored settings of the external modules against their manifests (kept for unknown ones: `previous`).
   *
   * @param {unknown} extensions settings of the external modules to clean (by module id)
   * @param {Record<string, unknown>} previous the stored settings of the external modules
   * @returns {Record<string, unknown>} the cleaned settings
   */
  #sanitizeExtensions(extensions, previous) {
    return this.#extensions ? this.#extensions.sanitizeConfig(extensions, previous) : previous;
  }

  /**
   * Attaches the registry of the installed external modules (extensions.js). From then on their stored
   * settings are cleaned against the manifests and the datapoints of enabled modules count as known.
   *
   * @param {import('../extensions/registry.js').ExtensionRegistry} registry
   */
  setExtensions(registry) {
    this.#extensions = registry;
    this.raw.extensions = registry.sanitizeConfig(this.raw.extensions, this.raw.extensions);
    this.#cache = null;
  }

  /**
   * A module was installed, updated or removed: clean its stored state and restart the integrations.
   *
   * @throws {Error} if the file cannot be written
   */
  extensionsChanged() {
    this.commit({ ...this.raw, extensions: this.#sanitizeExtensions(this.raw.extensions, this.raw.extensions) });
    this.emit('change');
  }

  /**
   * Effective config: the stored values, in demo mode with the sample installation. It is read on every
   * state change, so it is cached – callers must not modify it.
   */
  get effective() {
    return this.#current().cfg;
  }

  /** True while the sample installation is shown instead of the ioBroker states. */
  get isDemo() {
    return this.raw.demo === true;
  }

  /** Config as sent to the browser: secrets and tokens removed. */
  publicConfig() {
    const cfg = maskSecrets(structuredClone(this.effective));
    delete cfg.surveillance.deviceIdSet;
    delete cfg.webhookToken;
    delete cfg.kioskToken;
    return cfg;
  }

  /** Config for the settings editor: the stored values without the demo content, secrets masked. */
  editableConfig() {
    const cfg = structuredClone(this.raw);
    // every installed module appears with its defaults, so the editor can switch it on
    if (this.#extensions) {
      cfg.extensions = this.#extensions.sanitizeConfig(cfg.extensions);
    }
    return maskSecrets(cfg);
  }

  /**
   * Replaces the stored configuration with the one from the settings editor and emits `change`.
   * Secrets the browser does not know (sent empty) are kept; the webhook and kiosk tokens, the Spotify login
   * and the start page can not be changed from here.
   *
   * Surveillance Station 2-factor login: `surveillance.otp` is a one-time code that is NOT stored, only
   * remembered in memory for the next connection attempt (see {@link takeOtp}). The device token that DSM
   * returns for it is stored via {@link setDeviceId}. It is dropped when the account changes or when
   * `surveillance.resetDeviceId` is set.
   *
   * @param {unknown} next the configuration as edited
   * @throws {LocalizedError} `config.invalid` (status 400) if `next` is no object
   * @throws {Error} if the file cannot be written – the store then keeps its previous state
   */
  update(next) {
    if (!isObj(next)) {
      throw new LocalizedError('config.invalid', {}, { status: 400 });
    }
    const previous = this.raw;
    // worked on a copy: the store only changes if the file was written (see commit)
    const merged = merge(defaults(), structuredClone(next));
    merged.version = CONFIG_VERSION;
    merged.demo = merged.demo === true;
    for (const [key, sanitize] of SAVE_SANITIZERS) {
      merged[key] = sanitize(merged[key]);
    }
    merged.app = sanitizeAppSettings(merged.app);
    merged.devices = (merged.devices || []).filter((d) => d && d.id && d.type);
    merged.extensions = this.#sanitizeExtensions(merged.extensions, previous.extensions);
    keepUnsentSecrets(merged, next, previous);
    keepSpotifyLogin(merged.spotify, previous.spotify);
    const pendingOtp = applySurveillanceLogin(merged.surveillance, next.surveillance, previous.surveillance);
    // tokens and the start page have their own ways of changing (see setDashboard)
    merged.webhookToken = previous.webhookToken;
    merged.kioskToken = previous.kioskToken;
    merged.customDashboard = previous.customDashboard;
    // sections of older versions an outdated browser may still send
    migrateConfig(merged);

    this.commit(merged);
    this.#pendingOtp = pendingOtp;
    this.emit('change');
  }

  /**
   * Saves the freely designable start page. Unlike {@link update} this does not restart the
   * integrations; it emits `dashboard` with the cleaned start page instead.
   *
   * @param {unknown} next start page from the browser
   * @returns {{widgets: object[]}} the cleaned start page
   * @throws {Error} if the file cannot be written
   */
  setDashboard(next) {
    const customDashboard = sanitizeDashboard(next);
    this.commit({ ...this.raw, customDashboard });
    this.emit('dashboard', customDashboard);
    return customDashboard;
  }

  /**
   * Returns the pending one-time 2-factor code (once) and forgets it.
   *
   * @returns {string|null}
   */
  takeOtp() {
    const otp = this.#pendingOtp;
    this.#pendingOtp = null;
    return otp;
  }

  /**
   * Stores the device token issued by DSM; does not trigger a reconnect.
   *
   * @param {string} id
   */
  setDeviceId(id) {
    this.commit({ ...this.raw, surveillance: { ...this.raw.surveillance, deviceId: id } });
  }

  /**
   * Stores the Spotify login (refresh token and account name; `null` keeps a value, '' removes it).
   * Like {@link setDeviceId} it does not restart the integrations.
   *
   * @param {{refreshToken?: string|null, account?: string|null}} [login]
   */
  setSpotifyAuth({ refreshToken = null, account = null } = {}) {
    const spotify = { ...this.raw.spotify };
    if (refreshToken !== null) {
      spotify.refreshToken = String(refreshToken);
    }
    if (account !== null) {
      spotify.account = String(account).slice(0, MAX_ACCOUNT_LENGTH);
    }
    this.commit({ ...this.raw, spotify });
  }

  /**
   * All state ids the app needs (devices, energy, weather, camera motion states, scene actions, alerts,
   * ventilation, external modules); cached, do not modify.
   *
   * @returns {Set<string>}
   */
  stateIds() {
    const c = this.#current();
    return (c.ids ??= collectStateIds(c.cfg, this.#extensions));
  }
}
