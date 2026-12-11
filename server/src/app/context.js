/**
 * The integrations of the app and the state they share at runtime.
 *
 * {@link createContext} builds every integration once – the configuration first, because the others read
 * it – and returns them together with the shared state (the active state source, the alert rules of the
 * current configuration) and a few helpers that combine several integrations. The other modules of app/
 * get this context instead of module-level variables; runtime.js wires them together.
 *
 * Nothing connects while the context is created: app/apply-config.js starts the integrations according to
 * the configuration, {@link stopIntegrations} stops them again.
 */
import path from 'node:path';
import { AlertMonitor, jsonFileStore } from '../alerts.js';
import { buildCameraList } from '../cameras.js';
import { ConfigStore, DATA_DIR } from '../config.js';
import { DemoSource } from '../demo.js';
import { ExtensionRegistry } from '../extensions.js';
import { FrigateClient } from '../frigate.js';
import { History } from '../history.js';
import { IntegrationRegistry } from '../integrations/index.js';
import { IoBrokerSource } from '../iobroker.js';
import { WebComponentBridge } from '../webcomponents/bridge.js';
import { KIOSK_PREFIX, KioskHub, isKioskId } from '../kiosk.js';
import { MotionHub } from '../motion.js';
import { PrinterService } from '../octoprint.js';
import { AlertTracker, PushoverService } from '../pushover.js';
import { SpotifyService } from '../spotify.js';
import { SurveillanceClient } from '../synology.js';
import { VentilationService } from '../ventilation.js';
import { WasteService } from '../waste.js';
import { WeatherService, demoForecast, validCoords } from '../weather.js';

/** Unacknowledged alarms are kept here, so they survive a restart. */
const ALERTS_FILE = 'alerts.json';
/** Folder of the user's own integration profiles (see integrations/profiles.js). */
const PROFILES_DIR = 'profiles';

/**
 * Creates the integrations; nothing is connected before the configuration is applied (see apply-config.js).
 *
 * @param {object} [options]
 * @param {ioBroker.Adapter|null} [options.adapter] the adapter object web gave the extension (null without
 *   ioBroker, e.g. the development server)
 * @param {string} [options.systemLanguage] the ioBroker system language (texts without a browser, see
 *   i18n/index.js)
 * @param {string} [options.moduleDir] folder of the installed external modules (default `<DATA_DIR>/modules`)
 */
export function createContext({ adapter = null, systemLanguage = '', moduleDir = path.join(DATA_DIR, 'modules') } = {}) {
  const store = new ConfigStore();
  const extensions = loadExtensions(store, moduleDir);
  // which ioBroker adapters the discovery knows (built-in and own profiles) and their state
  const integrations = new IntegrationRegistry({ ownDir: path.join(DATA_DIR, PROFILES_DIR) });
  const iobroker = new IoBrokerSource(adapter); // the ioBroker states, through the adapter object of web
  // the web components of ioBroker adapters: their calls and subscriptions, with the rights of the user
  const webComponents = new WebComponentBridge({ adapter, rights: iobroker, stateSubscriptions: iobroker.subscriptions });
  const demo = new DemoSource(); // simulated installation of the demo mode
  const surveillance = new SurveillanceClient(); // Synology Surveillance Station: cameras and motion events
  const frigate = new FrigateClient(); // Frigate NVR: cameras (detections come from ioBroker.frigate datapoints)
  const history = new History(); // minute-resolution time series of numeric states
  const weather = new WeatherService(); // internet forecast, place search, radar index
  const printer = new PrinterService(); // 3D printer (OctoPrint or Bambu Lab, or a simulated one in demo mode)
  const spotify = new SpotifyService(); // Spotify Connect (Web API, or a simulated player in demo mode)
  const kiosk = new KioskHub(); // local, read-only datapoints of the wall display agents (homeapp.kiosk.*)
  const waste = new WasteService({ dataDir: DATA_DIR }); // waste collection calendar (ICS) -> hints
  const pushover = new PushoverService(); // push notifications to phones
  /** Live notifications as last seen by the push notifications (new ones are sent, ended ones may send an all-clear). */
  const pushTracker = new AlertTracker();

  /** The active state source: `iobroker` or `demo` (switched by apply-config.js). */
  let source = demo;
  /** Alert rules of the current configuration (cached: they are checked on every state change). */
  let alertRules = [];

  /**
   * Current value of any datapoint: kiosk sensors are local, everything else comes from the source.
   *
   * @param {string} id datapoint id
   * @returns {unknown} the value, undefined if unknown
   */
  const stateValue = (id) => (isKioskId(id) ? kiosk.states.get(id) : source.states.get(id))?.val;

  /** Cameras as shown in the app (Surveillance Station, Frigate / demo + the user's overrides), see cameras.js. */
  const cameraList = () =>
    buildCameraList({
      configured: store.effective.cameras,
      isDemo: store.isDemo,
      reported: [...surveillance.cameras, ...frigate.cameras],
      recentMotion: motion.recent,
    });

  /** Merges motion signals from all sources (Surveillance Station, webhook, ioBroker states). */
  const motion = new MotionHub(
    () => store.effective,
    (id) => cameraList().find((camera) => camera.id === String(id))?.name,
    // the detector datapoints of the configuration plus the defaults of the Frigate cameras
    cameraList,
  );

  /**
   * The integration that serves the pictures of a camera: Frigate for its `frigate-` ids, otherwise the
   * Surveillance Station.
   *
   * @param {string} id camera id
   * @returns {SurveillanceClient|FrigateClient}
   */
  const cameraSource = (id) => (frigate.owns(id) ? frigate : surveillance);

  /**
   * Every datapoint the state source has to deliver: the ids of the configuration and the detector
   * datapoints the Frigate cameras bring along. The local kiosk datapoints are not requested from it.
   *
   * @returns {string[]}
   */
  const sourceStateIds = () => {
    const ids = new Set(store.stateIds());
    for (const camera of cameraList()) {
      [camera.motionState, camera.peopleState].forEach((id) => id && ids.add(id));
    }
    return [...ids].filter((id) => !isKioskId(id));
  };
  /** User-defined notifications. */
  const alerts = new AlertMonitor(() => alertRules, stateValue, jsonFileStore(path.join(DATA_DIR, ALERTS_FILE)));

  /**
   * Outdoor temperature and humidity for the ventilation advice when there is no weather station: the
   * current conditions of the internet weather (the sample forecast in demo mode), null without a location.
   */
  async function outdoorConditions() {
    const cfg = store.effective;
    if (!cfg.modules.weather) {
      return null;
    }
    const position = validCoords(cfg.weather?.latitude, cfg.weather?.longitude);
    const forecast = position ? await weather.forecast(position.lat, position.lon) : store.isDemo ? demoForecast() : null;
    return forecast ? { temperature: forecast.current.temp, humidity: forecast.current.humidity } : null;
  }

  const ventilation = new VentilationService({
    getConfig: () => store.effective,
    getValue: stateValue,
    fetchOutdoor: outdoorConditions,
    // wall displays that ever reported CO₂ take part automatically (an offline one has no current value)
    getKioskAgents: () => kiosk.list().filter((agent) => kiosk.states.has(`${KIOSK_PREFIX}${agent.id}.co2`)),
  });

  /** Connection state of the Surveillance Station; the demo cameras need none. */
  const surveillanceStatus = () =>
    store.isDemo
      ? { enabled: true, connected: true, error: null, cameras: store.effective.cameras.length, demo: true }
      : surveillance.status();

  return {
    store,
    systemLanguage,
    extensions,
    integrations,
    iobroker,
    webComponents,
    demo,
    surveillance,
    frigate,
    history,
    weather,
    printer,
    spotify,
    motion,
    kiosk,
    alerts,
    waste,
    ventilation,
    pushover,
    pushTracker,
    /** The active state source (`iobroker` or `demo`). */
    get source() {
      return source;
    },
    set source(next) {
      source = next;
    },
    /** Alert rules of the current configuration (set by apply-config.js). */
    get alertRules() {
      return alertRules;
    },
    set alertRules(rules) {
      alertRules = rules;
    },
    stateValue,
    cameraList,
    cameraSource,
    sourceStateIds,
    /** Notifications for the browser: the user's rules plus the hints of the waste calendar and the ventilation advice. */
    allAlerts: () => [...alerts.list(), ...waste.hints(), ...ventilation.hints()],
    /** Connection status of all integrations, sent to the browser on every change. */
    statusPayload: () => ({
      demo: store.isDemo,
      source: source.status(),
      surveillance: surveillanceStatus(),
      frigate: frigate.status(),
      printer: printer.status(),
      spotify: spotify.status(),
    }),
  };
}

/**
 * Loads the external modules installed through the settings page and attaches them to the configuration
 * (their settings are cleaned against the manifests). A broken module is logged and listed with its error.
 *
 * @param {ConfigStore} store
 * @param {string} moduleDir
 */
function loadExtensions(store, moduleDir) {
  const extensions = new ExtensionRegistry({ dir: path.resolve(moduleDir) }).load();
  store.setExtensions(extensions);
  for (const item of extensions.list()) {
    if (item.error) {
      console.error(`External module "${item.id}" is broken: ${item.error}`);
    }
  }
  return extensions;
}

/**
 * Stops every integration of a context (timers, connections) and persists the history. The simulated wall
 * display of the demo mode (demo-kiosk.js) is not part of the context and is stopped by its owner
 * (runtime.js).
 *
 * @param {ReturnType<typeof createContext>} ctx
 */
export function stopIntegrations(ctx) {
  ctx.history.stop();
  ctx.webComponents.stop();
  ctx.iobroker.stop();
  ctx.demo.stop();
  ctx.surveillance.stop();
  ctx.frigate.stop();
  ctx.alerts.stop();
  ctx.printer.stop();
  ctx.spotify.stop();
  ctx.waste.stop();
  ctx.ventilation.stop();
  ctx.kiosk.stop();
}
