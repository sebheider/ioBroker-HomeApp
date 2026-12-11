/**
 * Default configuration of a fresh installation and the allowed values of the app settings.
 *
 * The config store (store.js) merges a loaded or submitted configuration over {@link defaults}, so every
 * section and field exists afterwards; most sections bring their defaults from the sanitizer of their
 * module (called without arguments). {@link sanitizeAppSettings} cleans the `app` section on save.
 */
import crypto from 'node:crypto';
import { sanitizeBambu } from '../bambu.js';
import { sanitizeDashboard } from '../dashboard.js';
import { sanitizeFrigate } from '../frigate/config.js';
import { sanitizeLanguageSetting } from '../i18n/index.js';
import { sanitizeKiosk } from '../kiosk.js';
import { sanitizeLayouts } from '../layouts.js';
import { sanitizeModules } from '../modules.js';
import { sanitizeOctoPrint } from '../octoprint.js';
import { sanitizeRules } from '../popup-rules.js';
import { sanitizePushover } from '../pushover.js';
import { sanitizeSpotify } from '../spotify.js';
import { clampNumber } from '../util/number.js';
import { sanitizeVentilation } from '../ventilation.js';
import { sanitizeWaste } from '../waste.js';

/** Format version of config.json. */
export const CONFIG_VERSION = 1;

/** Where the camera pop-up appears and how large it is. */
export const POPUP_POSITIONS = ['center', 'corner'];
export const POPUP_SIZES = ['medium', 'large', 'full'];

/** Allowed range of the camera picture refresh intervals (seconds). */
const REFRESH_MIN = 0.5;
const REFRESH_MAX = 300;

/** Bytes of a generated webhook / kiosk token. */
const TOKEN_BYTES = 16;
const newToken = () => crypto.randomBytes(TOKEN_BYTES).toString('hex');

/**
 * Refresh interval in seconds within the allowed range.
 *
 * @param {unknown} v
 * @param {number} fallback for missing or invalid values
 * @returns {number}
 */
export const refreshSeconds = (v, fallback) => clampNumber(v, REFRESH_MIN, REFRESH_MAX, fallback);

/**
 * Optional systems the setup assistant of the frontend asks for (client lib/setupGuide.ts, SystemId); the
 * choice is remembered so a restarted assistant starts from it.
 */
export const SETUP_SYSTEMS = Object.freeze([
  'pv',
  'weather',
  'mower',
  'ventilation',
  'waste',
  'cameras',
  'alerts',
  'pushover',
  'printer',
  'spotify',
  'kiosk',
]);

/**
 * The `setup` section: whether the setup assistant was completed (or skipped), when, and the chosen systems.
 *
 * @param {unknown} [value] stored or submitted section
 * @returns {{completed: boolean, completedAt: string|null, systems: string[]}}
 */
export function sanitizeSetup(value) {
  const input = value && typeof value === 'object' && !Array.isArray(value) ? value : {};
  const completedAt =
    typeof input.completedAt === 'string' && !Number.isNaN(Date.parse(input.completedAt)) ? input.completedAt.slice(0, 40) : null;
  const systems = Array.isArray(input.systems) ? [...new Set(input.systems.filter((id) => SETUP_SYSTEMS.includes(id)))] : [];
  return { completed: input.completed === true, completedAt, systems };
}

/** Default `app` section: name, language and the camera pop-ups. */
const appDefaults = () => ({
  name: '', // empty = the localized default name of the frontend ("Home")
  language: 'auto', // default language: 'auto' (browser / ioBroker system language), 'de' or 'en', see i18n/index.js
  motionPopup: true, // pop-up for normal motion
  motionPopupSeconds: 30,
  peoplePopup: true, // pop-up for advanced detection (people)
  peoplePopupSeconds: 60,
  popupRules: [], // schedule rules for the pop-ups, see popup-rules.js
  popupPosition: 'center', // 'center' (dialog in the middle) or 'corner' (small window bottom right)
  popupSize: 'large', // 'medium', 'large' or 'full' (almost the whole screen)
  snapshotRefreshSeconds: 3, // camera pictures inside the app (overview, camera page)
  popupSnapshotRefreshSeconds: 1, // camera picture of the motion pop-up (without live video or as fallback)
  popupLiveVideo: true, // motion pop-up shows the MJPEG live stream instead of refreshing pictures
});

/**
 * Cleans the `app` section submitted by the settings editor: allowed values, ranges and schedule rules;
 * invalid values fall back to the defaults. Other fields are kept as they are.
 *
 * @param {object} app
 * @returns {object}
 */
export function sanitizeAppSettings(app) {
  const fallback = appDefaults();
  return {
    ...app,
    language: sanitizeLanguageSetting(app.language),
    popupRules: sanitizeRules(app.popupRules),
    popupPosition: POPUP_POSITIONS.includes(app.popupPosition) ? app.popupPosition : fallback.popupPosition,
    popupSize: POPUP_SIZES.includes(app.popupSize) ? app.popupSize : fallback.popupSize,
    snapshotRefreshSeconds: refreshSeconds(app.snapshotRefreshSeconds, fallback.snapshotRefreshSeconds),
    popupSnapshotRefreshSeconds: refreshSeconds(app.popupSnapshotRefreshSeconds, fallback.popupSnapshotRefreshSeconds),
    popupLiveVideo: app.popupLiveVideo !== false,
  };
}

/**
 * Default configuration of a fresh installation (live data of the ioBroker that runs the web adapter).
 * Every call returns a new object with newly generated tokens.
 */
export const defaults = () => ({
  version: CONFIG_VERSION,
  demo: false, // true: simulated sample installation instead of the ioBroker states (preview, see demo.js)
  app: appDefaults(),
  modules: sanitizeModules(),
  surveillance: {
    enabled: false,
    host: '',
    port: 5000,
    https: false,
    account: '',
    password: '',
    deviceId: '', // device token issued by DSM after a successful 2-factor login
    verifySsl: false,
    pollSeconds: 5,
    motionCooldownSeconds: 60,
    eventReasons: '2,3,9', // event "reason" codes that count as normal motion (2 motion, 3 alarm, 9 action rule)
    peopleReasons: '7', // reason codes that count as advanced detection / people (7 analytics)
  },
  // Frigate NVR: connection (`password` is a secret) and the ioBroker.frigate instance of the detections, see frigate.js
  frigate: sanitizeFrigate(),
  // 3D printer: kind (`type`), OctoPrint connection (`apiKey` is a secret), overview display and webcam pop-ups, see octoprint.js
  octoprint: sanitizeOctoPrint(),
  // Bambu Lab printer (`octoprint.type: 'bambu'`): LAN connection (`accessCode` is a secret), camera, control, see bambu.js
  bambu: sanitizeBambu(),
  // Spotify Connect: client id of the own Spotify app; `refreshToken` (secret) and `account` come from the login, see spotify.js
  spotify: sanitizeSpotify(),
  // Surveillance Station action rules call the camera webhook with this token, see app/http.js
  webhookToken: newToken(),
  // the Raspberry Pi agents of wall displays report their sensors with this token, see kiosk.js
  kioskToken: newToken(),
  kiosk: sanitizeKiosk(), // settings sent to the kiosk agents (screen off, brightness, sensors)
  waste: sanitizeWaste(), // waste collection calendar (ICS) and its hints, see waste.js
  ventilation: sanitizeVentilation(), // ventilation advice, see ventilation.js
  // push notifications via Pushover (`user` and `token` are secrets), see pushover.js
  pushover: sanitizePushover(),
  rooms: [],
  devices: [],
  energy: { enabled: false, states: {}, gridInvert: false, batteryInvert: false },
  weather: {
    enabled: true,
    name: '', // display name of the location
    latitude: null, // null = location not set yet
    longitude: null,
    radar: true,
    windUnit: 'kmh', // unit of the local wind sensors: 'kmh' or 'ms'
    // local weather station (ioBroker datapoints), see WEATHER_STATE_KEYS
    states: {},
  },
  cameras: [],
  scenes: [],
  alerts: [], // user-defined notifications, see alerts.js
  layouts: sanitizeLayouts(), // grouping and order of the pages "Lights", "Climate" and "Rooms", see layouts.js
  customDashboard: sanitizeDashboard(), // freely designable start page (widgets in a grid), see dashboard.js
  // external modules: { <id>: { enabled, settings } }, the packages live in the modules folder, see extensions.js
  extensions: {},
  // setup assistant of the frontend: opens by itself on the first start until it was completed or skipped
  setup: sanitizeSetup(),
});
