/**
 * Applying the configuration: (re)starts every integration according to the current configuration.
 *
 * {@link applyConfig} runs once at start-up and again whenever the settings are saved (`change` event of the
 * config store, see runtime.js). Connections are not torn down needlessly: the ioBroker subscriptions stay
 * and only change by difference, the printer and Spotify only reconnect when their connection settings
 * changed. At the end every browser gets a `config` message and reloads its start-up data.
 */
import { sanitizeAlerts } from '../alerts.js';
import { setServerLocale } from '../i18n/index.js';

/**
 * (Re)starts all integrations according to the current configuration.
 *
 * @param {ReturnType<import('./context.js').createContext>} ctx
 * @param {import('./events.js').EventDeps} deps
 */
export function applyConfig(ctx, { live, alertFanout, demoKiosk }) {
  const { store } = ctx;
  // first: the effective configuration (the demo content is worded in it) and every text without a
  // receiving browser follow the server language
  setServerLocale(store.raw.app.language, ctx.systemLanguage);
  const cfg = store.effective;
  const isDemo = store.isDemo;
  live.dropPendingStates(); // browsers reload all values after the `config` message below
  ctx.motion.prev.clear(); // the first values after a change must not count as "motion started"
  activateSource(ctx, cfg, isDemo);
  configureDevices(ctx, cfg, isDemo);
  restartNotifications(ctx, cfg, isDemo, alertFanout);
  // demo mode: a simulated wall display reports its sensors like a real kiosk agent
  demoKiosk.configure(isDemo);
  live.broadcast({ t: 'config' });
}

/**
 * Makes ioBroker or the demo simulation the active state source and tells it which datapoints are needed.
 *
 * @param {ReturnType<import('./context.js').createContext>} ctx integrations of the app
 * @param {object} cfg effective configuration (`store.effective`)
 * @param {boolean} isDemo whether the demo mode is active
 */
function activateSource(ctx, cfg, isDemo) {
  const { iobroker, demo } = ctx;
  if (isDemo) {
    iobroker.stop();
    ctx.source = demo;
    demo.start({ mower: cfg.modules.mower });
  } else {
    demo.stop();
    ctx.source = iobroker;
    // the ioBroker states stay subscribed across saves; setIds below only changes what differs
    if (!iobroker.connected) {
      iobroker.start();
    }
  }
  // the kiosk datapoints are local, the source does not know them; the Frigate cameras add their detectors
  // once their list is loaded (see app/events.js)
  ctx.source.setIds(ctx.sourceStateIds());
}

/**
 * A section of a switchable module, disabled while the module is switched off.
 *
 * @param {boolean} moduleOn whether the module is switched on
 * @param {object} section settings section of the module (e.g. `cfg.octoprint`)
 * @returns {object} `section` itself, or a copy with `enabled: false`
 */
const unlessSwitchedOff = (moduleOn, section) => (moduleOn ? section : { ...section, enabled: false });

/**
 * Cameras, 3D printer and Spotify (none of them depends on ioBroker; the detections of the Frigate cameras
 * arrive as ioBroker datapoints, see app/events.js).
 *
 * @param {ReturnType<import('./context.js').createContext>} ctx integrations of the app
 * @param {object} cfg effective configuration (`store.effective`)
 * @param {boolean} isDemo whether the demo mode is active
 */
function configureDevices(ctx, cfg, isDemo) {
  const { store, surveillance, frigate, printer, spotify } = ctx;
  // the demo cameras need neither Surveillance Station nor Frigate; a pending 2-factor code is used by the
  // next real login
  if (isDemo) {
    surveillance.configure(null);
    frigate.configure(null);
  } else {
    surveillance.configure(cfg.surveillance, store.takeOtp());
    frigate.configure(cfg.frigate);
  }
  const { printer: printerOn, spotify: spotifyOn } = cfg.modules;
  printer.configure(unlessSwitchedOff(printerOn, cfg.octoprint), { demo: printerOn && isDemo, bambu: cfg.bambu });
  spotify.configure(unlessSwitchedOff(spotifyOn, cfg.spotify), { demo: spotifyOn && isDemo });
}

/**
 * Notification rules, push notifications, waste calendar and ventilation advice. The rules are evaluated
 * anew (the demo has all its values right away); alarms that still wait for their acknowledgement are kept.
 *
 * @param {ReturnType<import('./context.js').createContext>} ctx integrations of the app
 * @param {object} cfg effective configuration (`store.effective`)
 * @param {boolean} isDemo whether the demo mode is active
 * @param {ReturnType<import('./notifications.js').createAlertFanout>} alertFanout notification fan-out
 */
function restartNotifications(ctx, cfg, isDemo, alertFanout) {
  const { alerts, kiosk, pushover, waste, ventilation } = ctx;
  ctx.alertRules = sanitizeAlerts(cfg.alerts);
  pushover.configure(cfg.pushover, { demo: isDemo });
  // before the rules are evaluated: re-evaluated notifications are no news for the user
  alertFanout.settle();
  alerts.reset();
  alerts.evaluateAll(ctx.source.states);
  alerts.evaluateAll(kiosk.states);
  waste.configure(cfg.waste, { demo: isDemo });
  ventilation.configure();
}
