/**
 * The authenticated HTTP API of the app: everything below /api except health, camera webhook and the
 * reports of the kiosk agents, which app/http.js serves without login.
 *
 * app/http.js registers these routes behind the login of the web adapter. The integrations are passed in
 * as {@link ApiDeps}, so the routes can be tested with stubs (test/api.test.mjs). Error answers carry
 * localized texts (see respond.js and i18n/index.js): every answer is worded in the language of the
 * requesting browser.
 *
 * Route modules by feature area:
 *   routes/core.js       start-up data, configuration, datapoints, scenes, history, search, discovery,
 *                        write permissions, notifications, status, wall displays
 *   routes/weather.js    forecast, place search, rain radar
 *   routes/cameras.js    camera list, snapshots, MJPEG streams
 *   routes/printer.js    3D printer state, webcam and commands
 *   routes/spotify.js    Spotify Connect playback, search and login
 *   routes/household.js  waste calendar, ventilation advice, Pushover
 *   routes/integrations.js  ioBroker adapters the discovery knows and their state
 */
import { MjpegHub } from '../mjpeg.js';
import { registerCameraRoutes } from './cameras.js';
import { registerCoreRoutes } from './core.js';
import { registerHouseholdRoutes } from './household.js';
import { registerIntegrationRoutes } from './integrations.js';
import { registerPrinterRoutes } from './printer.js';
import { fail } from './respond.js';
import { registerSpotifyRoutes } from './spotify.js';
import { registerWeatherRoutes } from './weather.js';

/**
 * Built-in modules whose whole API (`/api/<id>/…`) is switched off together with the module (Settings →
 * Modules). The mower module has no API of its own.
 */
const SWITCHABLE_MODULES = ['weather', 'printer', 'spotify'];

/**
 * Everything the routes work with. Only `store`, `getSource`, `motion`, `alerts`, `printer`, `spotify`,
 * `statusPayload` and `cameraList` are required; the rest has neutral defaults (see {@link registerApiRoutes}).
 *
 * @typedef {object} ApiDeps
 * @property {import('../config/store.js').ConfigStore} store
 * @property {() => import('../iobroker.js').IoBrokerSource | import('../demo.js').DemoSource} getSource the active state source
 * @property {(req: import('express').Request) => string|undefined} userOf ioBroker user id whose rights apply to a write
 * @property {(req: import('express').Request) => Promise<boolean>} isAdmin whether the user of a request may change
 *   the app (see app/access.js; the routes of ADMIN_ROUTES are checked before they are reached)
 * @property {import('../demo.js').DemoSource} demo
 * @property {import('../history.js').History} history
 * @property {import('../weather.js').WeatherService} weather
 * @property {(lat: unknown, lon: unknown) => {lat: number, lon: number}|null} validCoords sanitizes coordinates
 *   (see weather.js)
 * @property {(now?: number) => object} demoForecast synthetic forecast of the demo mode (see weather.js)
 * @property {(objects: Map<string, object>, read: (id: string) => Promise<unknown>) => Promise<object>} discover
 *   device discovery over the ioBroker objects (see discovery.js)
 * @property {import('../integrations/index.js').IntegrationRegistry|null} integrations integration profiles and adapter state
 * @property {(cfg: {devices?: object[], scenes?: object[]}) => string[]} controlIds state ids the app writes to
 *   (see permissions.js)
 * @property {(ids: string[]) => string} buildFixScript script that grants write access to states (see permissions.js)
 * @property {() => object[]} cameraList
 * @property {import('../alerts.js').AlertMonitor} alerts
 * @property {() => object[]} allAlerts
 * @property {import('../motion.js').MotionHub} motion
 * @property {import('../octoprint.js').PrinterService} printer
 * @property {import('../spotify.js').SpotifyService} spotify
 * @property {import('../synology.js').SurveillanceClient} surveillance
 * @property {import('../frigate.js').FrigateClient|null} frigate
 * @property {(app: object|undefined, kind: 'motion'|'people', cameraId: string|number, now?: Date) => boolean} kindPopupAllowed
 *   whether a detection may pop up (see popup-rules.js)
 * @property {() => object} statusPayload
 * @property {(msg: object) => void} broadcast
 * @property {(n: unknown) => string} demoCoverSvg SVG cover of the demo catalogue (see spotify/demo.js)
 * @property {MjpegHub} streams
 * @property {import('../kiosk.js').KioskHub|null} kiosk
 * @property {import('../waste.js').WasteService|null} waste
 * @property {import('../ventilation.js').VentilationService|null} ventilation
 * @property {import('../pushover.js').PushoverService|null} pushover
 * @property {() => object[]} extensionManifests
 * @property {((req: import('express').Request) => string)|null} wsToken issues a one-time WebSocket ticket for the
 *   user of a request
 */

/**
 * Registers every API route on `app`.
 *
 * @param {import('express').Express} app
 * @param {Partial<ApiDeps>} deps
 */
export function registerApiRoutes(app, deps) {
  const full = {
    streams: new MjpegHub(),
    kiosk: null,
    waste: null,
    ventilation: null,
    pushover: null,
    frigate: null,
    integrations: null,
    wsToken: null,
    extensionManifests: () => [],
    allAlerts: () => deps.alerts.list(),
    ...deps,
    // also when passed as undefined (createApp without a user resolver, e.g. the dev server)
    userOf: deps.userOf ?? (() => undefined),
    isAdmin: deps.isAdmin ?? (async () => true),
  };

  // a switched-off built-in module answers none of its requests
  for (const id of SWITCHABLE_MODULES) {
    app.use(`/api/${id}`, (_req, res, next) =>
      full.store.effective?.modules?.[id] === false ? fail(res, 404, 'api.moduleDisabled', { id }) : next(),
    );
  }

  registerCoreRoutes(app, full);
  registerWeatherRoutes(app, full);
  registerCameraRoutes(app, full);
  registerPrinterRoutes(app, full);
  registerSpotifyRoutes(app, full);
  registerHouseholdRoutes(app, full);
  registerIntegrationRoutes(app, full);
}
