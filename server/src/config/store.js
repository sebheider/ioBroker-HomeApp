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
import { getServerLocale, sanitizeLanguageSetting } from '../i18n/index.js';
import { writeFileAtomic } from '../util/fs.js';
import { getPath, isObj, merge, setPath } from '../util/object.js';
import { POPUP_POSITIONS, POPUP_SIZES, defaults, refreshSeconds } from './defaults.js';
import { buildEffective, collectStateIds, maskSecrets } from './effective.js';
import { TRACKED, applyEnv, envKey, envSources, inferUserSet } from './env.js';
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

/** Writes config.json: the stored configuration plus the sorted list of fields set by hand. */
function writeConfigFile(raw, userSet) {
  writeFileAtomic(CONFIG_FILE, JSON.stringify({ ...raw, userSet: [...userSet].sort() }, null, 2), { retries: PERSIST_RETRIES });
}

/** Persistent configuration with environment defaults; emits `change` after every {@link update}. */
export class ConfigStore extends EventEmitter {
  /** Cached effective configuration and its state ids (see {@link ConfigStore#effective}). */
  #cache = null;
  /** Installed external modules (see {@link setExtensions}); null until the registry is attached. */
  #extensions = null;

  constructor() {
    super();
    fs.mkdirSync(DATA_DIR, { recursive: true });
    this.fileExisted = fs.existsSync(CONFIG_FILE);
    let loaded = {};
    if (this.fileExisted) {
      try {
        loaded = JSON.parse(fs.readFileSync(CONFIG_FILE, 'utf8'));
        // valid JSON that is no object (`null`, a list, a number) is as unusable as broken JSON
        if (!isObj(loaded)) throw new Error('Inhalt ist kein JSON-Objekt');
      } catch (err) {
        console.error('config.json konnte nicht gelesen werden:', err.message);
        // keep the unreadable file for the user; the defaults below replace it
        fs.copyFileSync(CONFIG_FILE, CONFIG_FILE + '.broken');
        loaded = {};
      }
    }
    const stored = Array.isArray(loaded.userSet) ? loaded.userSet : null;
    delete loaded.userSet;
    /** The stored configuration (defaults filled in, sections cleaned). Replaced as a whole by {@link commit}. */
    this.raw = merge(defaults(), loaded);
    for (const [key, sanitize] of LOAD_SANITIZERS) this.raw[key] = sanitize(this.raw[key]);
    this.raw.app.language = sanitizeLanguageSetting(this.raw.app.language);
    if (!isObj(this.raw.extensions)) this.raw.extensions = {};
    // files from before the tracking: derive the manually set fields once and remember them
    /** Paths of the fields set by hand in the settings (they win over the environment), see config/env.js. */
    this.userSet = stored ? new Set(stored) : this.fileExisted ? inferUserSet(this.raw) : new Set();
    const migrated = this.#dropHomeAssistant();
    // a newly generated token must be stored, otherwise it would change with every restart
    if (!this.fileExisted || !stored || !loaded.kioskToken || migrated) this.persist();
  }

  /**
   * Home Assistant is no longer supported: removes its stored section and hands a Home Assistant
   * connection mode back to the default / environment (inside ioBroker.web: the local ioBroker).
   * @returns {boolean} whether the stored configuration changed
   */
  #dropHomeAssistant() {
    let changed = 'homeassistant' in this.raw;
    delete this.raw.homeassistant;
    for (const p of [...this.userSet]) {
      if (p.startsWith('homeassistant.')) {
        this.userSet.delete(p);
        changed = true;
      }
    }
    if (this.raw.iobroker.mode === 'homeassistant') {
      this.raw.iobroker.mode = defaults().iobroker.mode;
      this.userSet.delete('iobroker.mode');
      changed = true;
    }
    return changed;
  }

  /**
   * Writes the stored configuration atomically (temp file + rename) so a crash cannot corrupt it. A rename
   * that fails because the file is busy for a moment (virus scanner or indexer on Windows) is retried.
   * @throws if the file cannot be written
   */
  persist() {
    writeConfigFile(this.raw, this.userSet);
  }

  /**
   * Makes `raw` (and optionally `userSet`) the stored configuration: the file is written first, the
   * in-memory state and the cache only change once that succeeded.
   * @param {object} raw complete new stored configuration
   * @param {Set<string>} [userSet] new set of fields set by hand (default: unchanged)
   * @throws if the file cannot be written – the store then keeps its previous state
   */
  commit(raw, userSet = this.userSet) {
    writeConfigFile(raw, userSet);
    this.raw = raw;
    this.userSet = userSet;
    this.#cache = null;
  }

  /**
   * Cache entry for the current stored configuration, environment and server language (rebuilt when one of
   * them changes; the sample installation of the demo mode is rendered in the server language).
   */
  #current() {
    const key = `${envKey()}\u0000${getServerLocale()}`;
    if (this.#cache?.key !== key) this.#cache = { key, cfg: buildEffective(this.raw, this.userSet, this.#extensions), ids: null };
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
   * Effective config: file + environment defaults for fields not set by hand. In demo mode the sample
   * installation is shown. It is read on every state change, so it is cached – callers must not modify it.
   */
  get effective() {
    return this.#current().cfg;
  }

  /** True while no ioBroker is used and the sample installation is shown. */
  get isDemo() {
    return this.effective.iobroker.mode === 'demo';
  }

  /** Config as sent to the browser: secrets removed. */
  publicConfig() {
    const cfg = maskSecrets(structuredClone(this.effective));
    delete cfg.surveillance.deviceIdSet;
    delete cfg.webhookToken;
    delete cfg.kioskToken;
    return cfg;
  }

  /**
   * Config for the settings editor: the values the app actually uses (stored value, or the environment's
   * default for fields not set by hand), without the demo content and with secrets masked.
   */
  editableConfig() {
    const cfg = applyEnv(this.raw, this.userSet);
    // every installed module appears with its defaults, so the editor can switch it on
    if (this.#extensions) cfg.extensions = this.#extensions.sanitizeConfig(cfg.extensions);
    return maskSecrets(cfg);
  }

  /**
   * Which fields have an environment default and whether a manual value takes precedence.
   * Secret values are never reported, only that they are set.
   * @returns {{env: string, field: string, manual: boolean, value?: string|number|boolean, secret?: boolean}[]}
   */
  envInfo() {
    return [...envSources()].map(([field, s]) => ({
      env: s.env,
      field,
      manual: s.secret ? Boolean(getPath(this.raw, field)) : this.userSet.has(field),
      ...(s.secret ? { secret: true } : { value: s.value }),
    }));
  }

  /**
   * Replaces the stored configuration with the one from the settings editor.
   * Passwords the browser does not know are kept; the webhook and kiosk tokens can not be changed from outside.
   *
   * Precedence: the editor shows the effective values. A field whose value was changed there (compared
   * with what was shown) becomes "set by hand" and from then on beats the environment; fields that were
   * not touched keep following the environment. `next.resetEnv` lists fields to hand back to the
   * environment (they stop being "set by hand").
   *
   * Surveillance Station 2-factor login: `surveillance.otp` is a one-time code that is NOT stored,
   * only remembered in memory for the next connection attempt (see {@link takeOtp}). The device
   * token that DSM returns for it is stored via {@link setDeviceId}. It is dropped when the account
   * changes or when `surveillance.resetDeviceId` is set.
   */
  update(next) {
    if (!isObj(next)) throw new Error('Ungültige Konfiguration');
    const before = applyEnv(this.raw, this.userSet);
    const incoming = merge(defaults(), next);
    const reset = new Set(Array.isArray(next.resetEnv) ? next.resetEnv : []);
    // worked on a copy: the store only changes if the file was written (see commit)
    const userSet = new Set(this.userSet);
    const merged = structuredClone(incoming);
    delete merged.resetEnv;
    merged.version = 1;
    for (const p of TRACKED) {
      if (reset.has(p)) {
        userSet.delete(p);
        setPath(merged, p, getPath(this.raw, p));
      } else if (userSet.has(p)) {
        // already set by hand: take the incoming value
      } else if (String(getPath(incoming, p)) !== String(getPath(before, p))) {
        userSet.add(p);
      } else {
        // untouched in the editor: keep the stored value, the environment keeps feeding it
        setPath(merged, p, getPath(this.raw, p));
      }
    }
    // secrets the browser does not know (empty = unchanged) are kept
    if (!next.surveillance?.password) merged.surveillance.password = this.raw.surveillance.password;
    if (!next.iobroker?.password) merged.iobroker.password = this.raw.iobroker.password;
    delete merged.homeassistant; // removed Home Assistant support; an outdated browser may still send it
    merged.octoprint = sanitizeOctoPrint(merged.octoprint);
    if (!next.octoprint?.apiKey) merged.octoprint.apiKey = this.raw.octoprint.apiKey;
    merged.bambu = sanitizeBambu(merged.bambu);
    if (!next.bambu?.accessCode) merged.bambu.accessCode = this.raw.bambu.accessCode;
    // the Spotify login is only written by the login itself; another client id makes it invalid
    merged.spotify = sanitizeSpotify(merged.spotify);
    const spotifyKept = merged.spotify.clientId === this.raw.spotify.clientId;
    merged.spotify.refreshToken = spotifyKept ? this.raw.spotify.refreshToken : '';
    merged.spotify.account = spotifyKept ? this.raw.spotify.account : '';
    // a device token belongs to one DSM account
    const accountChanged = incoming.surveillance.account !== before.surveillance.account;
    merged.surveillance.deviceId = accountChanged || next.surveillance?.resetDeviceId ? '' : this.raw.surveillance.deviceId;
    const pendingOtp = next.surveillance?.otp ? String(next.surveillance.otp) : null;
    for (const key of ['passwordSet', 'deviceIdSet', 'otp', 'resetDeviceId']) delete merged.surveillance[key];
    delete merged.iobroker.passwordSet;
    merged.webhookToken = this.raw.webhookToken;
    merged.kioskToken = this.raw.kioskToken;
    merged.kiosk = sanitizeKiosk(merged.kiosk);
    merged.waste = sanitizeWaste(merged.waste);
    merged.ventilation = sanitizeVentilation(merged.ventilation);
    merged.pushover = sanitizePushover(merged.pushover);
    merged.modules = sanitizeModules(merged.modules);
    merged.extensions = this.#extensions ? this.#extensions.sanitizeConfig(merged.extensions, this.raw.extensions) : this.raw.extensions;
    if (!next.pushover?.user) merged.pushover.user = this.raw.pushover.user;
    if (!next.pushover?.token) merged.pushover.token = this.raw.pushover.token;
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
    merged.customDashboard = this.raw.customDashboard;
    this.commit(merged, userSet);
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

  /** All state ids the app needs (devices, energy, weather, camera motion states, scene actions, alerts, ventilation, external modules); cached, do not modify. */
  stateIds() {
    const c = this.#current();
    return (c.ids ??= collectStateIds(c.cfg, this.#extensions));
  }
}
