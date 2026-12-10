/**
 * Event wiring: connects the integrations with each other and with the outside world.
 *
 * {@link wireEvents} registers every listener once at start-up (the integrations live as long as the app;
 * applying a new configuration reconfigures them but keeps these listeners):
 *   - state sources (ioBroker and demo) and the wall display sensors -> live push of the values, motion
 *     states, notification rules and ventilation advice,
 *   - Surveillance Station, Frigate and the motion hub -> live push, wall display wake-ups and push
 *     notifications; the camera list of Frigate -> subscriptions of its detector datapoints,
 *   - notification rules, waste calendar and ventilation advice -> live push and the notification fan-out
 *     (notifications.js),
 *   - 3D printer and Spotify -> live push, wake-ups and push notifications,
 *   - credentials an integration renews on its own (DSM device token, Spotify refresh token) -> config store.
 *
 * Push notifications to phones and wall display wake-ups have no browser that could pick a language, so
 * their texts are localized texts rendered in the server language (see i18n/index.js).
 */
import { tr } from '../i18n/index.js';
import { PrintProgressTimer, printerMessage, printerProgressMessage } from '../pushover.js';

/** Quality of the camera picture attached to a motion push notification (see synology.js / frigate.js `snapshot`). */
const PUSH_SNAPSHOT_QUALITY = 'balanced';

/**
 * @typedef {object} EventDeps
 * @property {ReturnType<import('./live.js').createLivePush>} live push channel to the browsers
 * @property {ReturnType<import('./notifications.js').createAlertFanout>} alertFanout notification fan-out
 * @property {import('./demo-kiosk.js').DemoKiosk} demoKiosk simulated wall display of the demo mode
 */

/**
 * Registers every event listener between the integrations (called once at start-up).
 *
 * @param {ReturnType<import('./context.js').createContext>} ctx
 * @param {EventDeps} deps
 */
export function wireEvents(ctx, { live, alertFanout, demoKiosk }) {
  const broadcastStatus = () => live.broadcast({ t: 'status', status: ctx.statusPayload() });
  wireStateSources(ctx, live, broadcastStatus);
  wireWallDisplays(ctx, live, demoKiosk);
  wireCameras(ctx, live, broadcastStatus);
  wireNotifications(ctx, live, alertFanout);
  wirePrinter(ctx, live, broadcastStatus);
  wireSpotify(ctx, live, broadcastStatus);
}

/**
 * Value changes of the state sources and of the wall display sensors.
 *
 * @param {ReturnType<import('./context.js').createContext>} ctx integrations of the app
 * @param {import('../iobroker.js').IoBrokerSource} ctx.iobroker ioBroker state source
 * @param {import('../demo.js').DemoSource} ctx.demo simulated state source of the demo mode
 * @param {import('../kiosk.js').KioskHub} ctx.kiosk wall display agents and their datapoints
 * @param {import('../motion.js').MotionHub} ctx.motion motion signals of all sources
 * @param {import('../alerts.js').AlertMonitor} ctx.alerts user-defined notifications
 * @param {import('../ventilation.js').VentilationService} ctx.ventilation ventilation advice
 * @param {ReturnType<import('./live.js').createLivePush>} live push channel to the browsers
 * @param {() => void} broadcastStatus sends the connection status to every browser
 */
function wireStateSources({ iobroker, demo, kiosk, motion, alerts, ventilation }, live, broadcastStatus) {
  // both sources are wired for good; only the active one runs (see apply-config.js)
  for (const source of [iobroker, demo]) {
    source.on('state', (id, entry) => {
      live.queueState(id, entry);
      motion.onState(id, entry);
      alerts.onState(id, entry);
      ventilation.onState(id);
    });
    source.on('connection', broadcastStatus);
  }
  // the local datapoints of the wall displays (homeapp.kiosk.*) are no camera motion states
  kiosk.on('state', (id, entry) => {
    live.queueState(id, entry);
    alerts.onState(id, entry);
    ventilation.onState(id);
  });
}

/**
 * Live radar frames of the wall displays.
 *
 * @param {ReturnType<import('./context.js').createContext>} ctx integrations of the app
 * @param {import('../kiosk.js').KioskHub} ctx.kiosk wall display agents and their datapoints
 * @param {ReturnType<import('./live.js').createLivePush>} live push channel to the browsers
 * @param {import('./demo-kiosk.js').DemoKiosk} demoKiosk simulated wall display of the demo mode
 */
function wireWallDisplays({ kiosk }, live, demoKiosk) {
  kiosk.on('radar', live.sendRadar);
  // the simulated wall display of the demo mode only sends frames while a browser shows the radar page
  kiosk.on('radarWatch', () => demoKiosk.syncRadar());
}

/**
 * Motion detection: Surveillance Station and detector datapoints -> motion hub -> browsers, wall displays
 * and phones. A new camera list of Frigate changes the detector datapoints the state source delivers.
 *
 * @param {ReturnType<import('./context.js').createContext>} ctx integrations of the app
 * @param {import('../config.js').ConfigStore} ctx.store configuration store
 * @param {import('../synology.js').SurveillanceClient} ctx.surveillance Synology Surveillance Station client
 * @param {import('../frigate.js').FrigateClient} ctx.frigate Frigate client
 * @param {(id: string) => {snapshot: (id: string, quality?: string) => Promise<{body: Buffer, type: string}>}} ctx.cameraSource
 *   the integration that serves the pictures of a camera
 * @param {() => string[]} ctx.sourceStateIds datapoints the state source has to deliver
 * @param {import('../motion.js').MotionHub} ctx.motion motion signals of all sources
 * @param {import('../kiosk.js').KioskHub} ctx.kiosk wall display agents (wake-ups)
 * @param {import('../pushover.js').PushoverService} ctx.pushover push notifications to phones
 * @param {ReturnType<import('./live.js').createLivePush>} live push channel to the browsers
 * @param {() => void} broadcastStatus sends the connection status to every browser
 */
function wireCameras(ctx, live, broadcastStatus) {
  const { store, surveillance, frigate, motion, kiosk, pushover } = ctx;
  surveillance.on('status', broadcastStatus);
  frigate.on('status', broadcastStatus);
  // the detectors of the Frigate cameras are only known once Frigate reported its cameras
  frigate.on('cameras', () => ctx.source.setIds(ctx.sourceStateIds()));
  surveillance.on('motion', (event) => motion.trigger(event));
  // after a 2-factor login DSM issues a device token; saving it makes the code a one-time matter
  surveillance.on('deviceId', (id) => store.setDeviceId(id));
  motion.on('motion', (event) => {
    live.broadcast({ t: 'motion', event });
    const people = event.kind === 'people';
    if (event.popup) {
      kiosk.wake({ reason: 'camera', severity: people ? 'alarm' : 'warning', title: event.name });
    }
    // with `cameraFollowPopup` only the detections that pop up in the app reach the phones
    if (!event.popup && pushover.cfg.cameraFollowPopup) {
      return;
    }
    pushover.notify(people ? 'people' : 'motion', {
      title: event.name,
      message: tr(people ? 'pushover.cameraPersonDetected' : 'pushover.cameraMotionDetected', { camera: event.name }),
      view: 'cameras',
      image: () => ctx.cameraSource(event.cameraId).snapshot(event.cameraId, PUSH_SNAPSHOT_QUALITY),
    });
  });
}

/**
 * Notification rules and the hints of the waste calendar and the ventilation advice.
 *
 * @param {ReturnType<import('./context.js').createContext>} ctx integrations of the app
 * @param {import('../alerts.js').AlertMonitor} ctx.alerts user-defined notifications
 * @param {import('../waste.js').WasteService} ctx.waste waste collection calendar
 * @param {import('../ventilation.js').VentilationService} ctx.ventilation ventilation advice
 * @param {ReturnType<import('./live.js').createLivePush>} live push channel to the browsers
 * @param {ReturnType<import('./notifications.js').createAlertFanout>} alertFanout notification fan-out
 * @param {() => void} alertFanout.broadcastAlerts sends the current notifications and reacts to new / ended ones
 */
function wireNotifications({ alerts, waste, ventilation }, live, { broadcastAlerts }) {
  alerts.on('change', broadcastAlerts);
  waste.on('change', () => {
    live.broadcast({ t: 'waste', waste: waste.data() });
    broadcastAlerts();
  });
  ventilation.on('change', () => {
    live.broadcast({ t: 'ventilation', ventilation: ventilation.data() });
    broadcastAlerts();
  });
}

/**
 * 3D printer: live data, pop-ups, wake-ups, job events and regular status updates while printing.
 *
 * @param {ReturnType<import('./context.js').createContext>} ctx integrations of the app
 * @param {import('../octoprint.js').PrinterService} ctx.printer 3D printer service
 * @param {import('../pushover.js').PushoverService} ctx.pushover push notifications to phones
 * @param {import('../kiosk.js').KioskHub} ctx.kiosk wall display agents (wake-ups)
 * @param {ReturnType<import('./live.js').createLivePush>} live push channel to the browsers
 * @param {() => void} broadcastStatus sends the connection status to every browser
 */
function wirePrinter({ printer, pushover, kiosk }, live, broadcastStatus) {
  /**
   * Picture source for a push notification: the printer webcam, if `data` reports one.
   *
   * @param {{webcam?: {available?: boolean}}} data printer data (see octoprint.js)
   * @returns {(() => Promise<{body: Buffer, type: string}>)|null} loads the webcam picture, null without webcam
   */
  const webcamImage = (data) => (data.webcam?.available ? () => printer.snapshot() : null);
  const progressTimer = new PrintProgressTimer();
  printer.on('data', (data) => {
    live.broadcast({ t: 'printer', printer: data });
    if (progressTimer.due(data, pushover.cfg.printerProgressMinutes) && pushover.wants('printerProgress')) {
      // the webcam picture is the point of a status update, so it is attached in any case
      pushover.notify('printerProgress', { ...printerProgressMessage(data), view: 'printer', image: webcamImage(data), forceImage: true });
    }
  });
  printer.on('status', broadcastStatus);
  printer.on('job', (job) => {
    const msg = printerMessage(job, printer.data.name);
    if (msg) {
      pushover.notify(msg.event, { title: msg.title, message: msg.message, view: 'printer', image: webcamImage(printer.data) });
    }
  });
  printer.on('popup', (popup) => {
    live.broadcast({ t: 'printerPopup', popup });
    // the end of a print is a notification; the progress pop-ups while printing are not
    if (popup.reason === 'interval') {
      return;
    }
    kiosk.wake({ reason: 'printer', severity: popup.reason === 'error' ? 'warning' : 'info', title: tr('kiosk.wakePrinterTitle') });
  });
}

/**
 * Spotify Connect: playback state and the renewed login.
 *
 * @param {ReturnType<import('./context.js').createContext>} ctx integrations of the app
 * @param {import('../spotify.js').SpotifyService} ctx.spotify Spotify Connect service
 * @param {import('../config.js').ConfigStore} ctx.store configuration store (saves the refresh token)
 * @param {ReturnType<import('./live.js').createLivePush>} live push channel to the browsers
 * @param {() => void} broadcastStatus sends the connection status to every browser
 */
function wireSpotify({ spotify, store }, live, broadcastStatus) {
  spotify.on('data', (data) => live.broadcast({ t: 'spotify', spotify: data }));
  spotify.on('status', broadcastStatus);
  // Spotify may rotate the refresh token when renewing the access token
  spotify.on('token', (refreshToken) => store.setSpotifyAuth({ refreshToken }));
}
