/**
 * The configuration store: loads and persists config.json and applies the changes of the settings page.
 *
 * Flow: app/context.js creates one ConfigStore at start-up; the settings page saves through
 * `PUT /api/config` -> {@link ConfigStore#update}, which persists the file and emits `change`; app/apply-config.js
 * listens to `change` and restarts the integrations. The start page has its own `PUT /api/dashboard`
 * -> {@link ConfigStore#setDashboard} (event `dashboard`), so the two editors cannot overwrite each other.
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
import { LocalizedError, getServerLocale, sanitizeLanguageSetting } from '../i18n/index.js';
import { sanitizeKiosk } from '../kiosk.js';
import { sanitizeLayouts } from '../layouts.js';
import { sanitizeModules } from '../modules.js';
import { sanitizeOctoPrint } from '../octoprint.js';
import { sanitizeRules } from '../popup-rules.js';
import { sanitizePushover } from '../pushover.js';
import { sanitizeSpotify } from '../spotify.js';
import { sanitizeVentilation } from '../ventilation.js';
import { sanitizeWaste } from '../waste.js';
import { sanitizeWeather } from '../weather.js';
import { writeFileAtomic } from '../util/fs.js';
import { isObj, merge } from '../util/object.js';
import { POPUP_POSITIONS, POPUP_SIZES, defaults, refreshSeconds } from './defaults.js';
import { buildEffective, collectStateIds, maskSecrets } from './effective.js';
import { migrateConfig } from './migrate.js';
import { CONFIG_FILE, DATA_DIR } from './paths.js';

/** How often a busy config.json is renamed again before saving fails (see writeFileAtomic). */
const PERSIST_RETRIES = 6;

/** Sections cleaned whenever config.json is loaded (older or hand-edited files may lack fields). */
const LOAD_SANITIZERS = [
  ['customDashboard', sanitizeDashboard],
  ['octoprint', sanitizeOctoPrint],
  ['bambu', sanitizeBambu],
  ['spotify', sanitizeSpotify],
  ['kiosk', sanitizeKiosk],
  ['waste', sanitizeWaste],
  ['ventilation', sanitizeVentilation],
  ['pushover', sanitizePushover],
  ['modules', sanitizeModules],
];

/** Writes config.json atomically (temp file + rename, retried while the file is busy). */
function writeConfigFile(raw) {
  writeFileAtomic(CONFIG_FILE, JSON.stringify(raw, null, 2), { retries: PERSIST_RETRIES });
}

/**
 * Reads config.json. An unreadable file is kept as `config.json.broken` for the user and replaced by the
 * defaults.
 * @returns {{loaded: Record<string, unknown>, existed: boolean}}
 */
function readConfigFile() {
  if (!fs.existsSync(CONFIG_FILE)) return { loaded: {}, existed: false };
  try {
    const loaded = JSON.parse(fs.readFileSync(CONFIG_FILE, 'utf8'));
    // valid JSON that is no object (`null`, a list, a number) is as unusable as broken JSON
    if (!isObj(loaded)) throw new Error('the content is not a JSON object');
    return { loaded, existed: true };
  } catch (err) {
    console.error(`config.json could not be read, starting with the defaults: ${err.message}`);
    fs.copyFileSync(CONFIG_FILE, `${CONFIG_FILE}.broken`);
    return { loaded: {}, existed: true };
  }
}

/** Persistent configuration; emits `change` after every {@link update} and `dashboard` after {@link setDashboard}. */
export class ConfigStore extends EventEmitter {
  /** Cached effective configuration and its state ids (see {@link ConfigStore#effective}). */
  #cache = null;
  /** Installed external modules (see {@link setExtensions}); null until the registry is attached. */
  #extensions = null;

  constructor() {
    super();
    fs.mkdirSync(DATA_DIR, { recursive: true });
    const { loaded, existed } = readConfigFile();
    const migrated = migrateConfig(loaded);
    /** The stored configuration (defaults filled in, sections cleaned). Replaced as a whole by {@link commit}. */
    this.raw = merge(defaults(), loaded);
    for (const [key, sanitize] of LOAD_SANITIZERS) this.raw[key] = sanitize(this.raw[key]);
    this.raw.demo = this.raw.demo === true;
    this.raw.app.language = sanitizeLanguageSetting(this.raw.app.language);
    if (!isObj(this.raw.extensions)) this.raw.extensions = {};
    // newly generated tokens must be stored, otherwise they would change with every restart
    if (!existed || migrated || !loaded.webhookToken || !loaded.kioskToken) this.persist();
  }

  /**
   * Writes the stored configuration.
   * @throws if the file cannot be written
   */
  persist() {
    writeConfigFile(this.raw);
  }

  /**
   * Makes `raw` the stored configuration: the file is written first, the in-memory state and the cache
   * only change once that succeeded.
   * @param {object} raw complete new stored configuration
   * @throws if the file cannot be written – the store then keeps its previous state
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
    if (this.#cache?.key !== key) this.#cache = { key, cfg: buildEffective(this.raw, this.#extensions), ids: null };
    return this.#cache;
  }

  /**
   * Attaches the registry of the installed external modules (extensions.js). From then on their stored
   * settings are cleaned against the manifests and the datapoints of enabled modules count as known.
   */
  setExtensions(registry) {
    this.#extensions = registry;
    this.raw.extensions = registry.sanitizeConfig(this.raw.extensions, this.raw.extensions);
    this.#cache = null;
  }

  /** A module was installed, updated or removed: clean its stored state and restart the integrations. */
  extensionsChanged() {
    const extensions = this.#extensions ? this.#extensions.sanitizeConfig(this.raw.extensions, this.raw.extensions) : this.raw.extensions;
    this.commit({ ...this.raw, extensions });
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
    if (this.#extensions) cfg.extensions = this.#extensions.sanitizeConfig(cfg.extensions);
    return maskSecrets(cfg);
  }

  /**
   * Replaces the stored configuration with the one from the settings editor.
   * Secrets the browser does not know (sent empty) are kept; the webhook and kiosk tokens, the Spotify login
   * and the start page can not be changed from here.
   *
   * Surveillance Station 2-factor login: `surveillance.otp` is a one-time code that is NOT stored, only
   * remembered in memory for the next connection attempt (see {@link takeOtp}). The device token that DSM
   * returns for it is stored via {@link setDeviceId}. It is dropped when the account changes or when
   * `surveillance.resetDeviceId` is set.
   */
  update(next) {
    if (!isObj(next)) throw new LocalizedError('config.invalid', {}, { status: 400 });
    const previous = this.raw;
    // worked on a copy: the store only changes if the file was written (see commit)
    const merged = merge(defaults(), structuredClone(next));
    merged.version = 1;
    merged.demo = merged.demo === true;

    // secrets the browser does not know (empty = unchanged) are kept
    if (!next.surveillance?.password) merged.surveillance.password = previous.surveillance.password;
    merged.octoprint = sanitizeOctoPrint(merged.octoprint);
    if (!next.octoprint?.apiKey) merged.octoprint.apiKey = previous.octoprint.apiKey;
    merged.bambu = sanitizeBambu(merged.bambu);
    if (!next.bambu?.accessCode) merged.bambu.accessCode = previous.bambu.accessCode;
    merged.pushover = sanitizePushover(merged.pushover);
    if (!next.pushover?.user) merged.pushover.user = previous.pushover.user;
    if (!next.pushover?.token) merged.pushover.token = previous.pushover.token;

    // the Spotify login is only written by the login itself; another client id makes it invalid
    merged.spotify = sanitizeSpotify(merged.spotify);
    const spotifyKept = merged.spotify.clientId === previous.spotify.clientId;
    merged.spotify.refreshToken = spotifyKept ? previous.spotify.refreshToken : '';
    merged.spotify.account = spotifyKept ? previous.spotify.account : '';

    // a device token belongs to one DSM account
    const accountChanged = merged.surveillance.account !== previous.surveillance.account;
    merged.surveillance.deviceId = accountChanged || next.surveillance?.resetDeviceId ? '' : previous.surveillance.deviceId;
    const pendingOtp = next.surveillance?.otp ? String(next.surveillance.otp) : null;
    for (const key of ['passwordSet', 'deviceIdSet', 'otp', 'resetDeviceId']) delete merged.surveillance[key];

    merged.webhookToken = previous.webhookToken;
    merged.kioskToken = previous.kioskToken;
    merged.kiosk = sanitizeKiosk(merged.kiosk);
    merged.waste = sanitizeWaste(merged.waste);
    merged.ventilation = sanitizeVentilation(merged.ventilation);
    merged.modules = sanitizeModules(merged.modules);
    merged.extensions = this.#extensions ? this.#extensions.sanitizeConfig(merged.extensions, previous.extensions) : previous.extensions;
    merged.devices = (merged.devices || []).filter((d) => d && d.id && d.type);
    merged.app.language = sanitizeLanguageSetting(merged.app.language);
    merged.app.popupRules = sanitizeRules(merged.app.popupRules);
    if (!POPUP_POSITIONS.includes(merged.app.popupPosition)) merged.app.popupPosition = 'center';
    if (!POPUP_SIZES.includes(merged.app.popupSize)) merged.app.popupSize = 'large';
    merged.app.snapshotRefreshSeconds = refreshSeconds(merged.app.snapshotRefreshSeconds, 3);
    merged.app.popupSnapshotRefreshSeconds = refreshSeconds(merged.app.popupSnapshotRefreshSeconds, 1);
    merged.app.popupLiveVideo = merged.app.popupLiveVideo !== false;
    merged.weather = sanitizeWeather(merged.weather);
    merged.alerts = sanitizeAlerts(merged.alerts);
    merged.layouts = sanitizeLayouts(merged.layouts);
    // the start page has its own endpoint (see setDashboard); an open settings page must not overwrite it
    merged.customDashboard = previous.customDashboard;
    // sections of older versions an outdated browser may still send
    migrateConfig(merged);

    this.commit(merged);
    this.pendingOtp = pendingOtp;
    this.emit('change');
  }

  /**
   * Saves the freely designable start page. Unlike {@link update} this does not restart the
   * integrations; it emits `dashboard` with the cleaned start page instead.
   */
  setDashboard(next) {
    const customDashboard = sanitizeDashboard(next);
    this.commit({ ...this.raw, customDashboard });
    this.emit('dashboard', customDashboard);
    return customDashboard;
  }

  /** Returns the pending one-time 2-factor code (once) and forgets it. */
  takeOtp() {
    const otp = this.pendingOtp ?? null;
    this.pendingOtp = null;
    return otp;
  }

  /** Stores the device token issued by DSM; does not trigger a reconnect. */
  setDeviceId(id) {
    this.commit({ ...this.raw, surveillance: { ...this.raw.surveillance, deviceId: id } });
  }

  /**
   * Stores the Spotify login (refresh token and account name; `null` keeps a value, '' removes it).
   * Like {@link setDeviceId} it does not restart the integrations.
   */
  setSpotifyAuth({ refreshToken = null, account = null } = {}) {
    const spotify = { ...this.raw.spotify };
    if (refreshToken !== null) spotify.refreshToken = String(refreshToken);
    if (account !== null) spotify.account = String(account).slice(0, 100);
    this.commit({ ...this.raw, spotify });
  }

  /**
   * All state ids the app needs (devices, energy, weather, camera motion states, scene actions, alerts,
   * ventilation, external modules); cached, do not modify.
   */
  stateIds() {
    const c = this.#current();
    return (c.ids ??= collectStateIds(c.cfg, this.#extensions));
  }
}
