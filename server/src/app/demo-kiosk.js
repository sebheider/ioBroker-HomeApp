/**
 * Demo mode: a simulated wall display reports its sensors like a real kiosk agent and sends live radar
 * frames while a browser shows the radar page.
 *
 * lib/web.js creates one DemoKiosk next to the context; app/apply-config.js calls {@link DemoKiosk#configure}
 * whenever the configuration is applied, app/events.js calls {@link DemoKiosk#syncRadar} when the radar page
 * is opened or closed.
 */
import { DEMO_KIOSK_ID, demoKioskReport, demoRadarFrame } from '../kiosk.js';
import * as timers from '../util/timers.js';

/** Report interval of the simulated agent (a real one reports every few seconds). */
const REPORT_MS = 10000;
/** Live frames of the simulated radar (about four per second, like a real agent). */
const RADAR_MS = 250;

/** The simulated kiosk agent. */
export class DemoKiosk {
  /** @param {{store: import('../config/store.js').ConfigStore, kiosk: import('../kiosk/hub.js').KioskHub}} ctx */
  constructor({ store, kiosk }) {
    this.store = store;
    this.kiosk = kiosk;
    this.reportTimer = null;
    this.radarTimer = null;
  }

  /** Presence limit of the kiosk settings (cm): the simulated agent applies it like a real one. */
  radarLimit() {
    return this.store.effective.kiosk?.presenceMaxDistance ?? 0;
  }

  /** Sends one report of the simulated agent to the hub. */
  report() {
    this.kiosk.report(demoKioskReport(Date.now(), this.radarLimit()));
  }

  /**
   * Starts the simulated agent in demo mode and removes it otherwise.
   *
   * @param {boolean} demo whether the demo mode is active
   */
  configure(demo) {
    timers.clearInterval(this.reportTimer);
    this.reportTimer = null;
    if (demo) {
      this.report();
      this.reportTimer = timers.setInterval(() => this.report(), REPORT_MS);
    } else {
      this.kiosk.remove(DEMO_KIOSK_ID);
    }
    this.syncRadar();
  }

  /** Sends live frames like a real agent while the radar page is open in demo mode. */
  syncRadar() {
    const run = this.kiosk.radarWatched && this.store.isDemo;
    if (run && !this.radarTimer) {
      this.radarTimer = timers.setInterval(() => this.kiosk.radar(DEMO_KIOSK_ID, demoRadarFrame(Date.now(), this.radarLimit())), RADAR_MS);
    } else if (!run && this.radarTimer) {
      timers.clearInterval(this.radarTimer);
      this.radarTimer = null;
    }
  }

  /** Stops the reports and the live radar (when the extension stops). */
  stop() {
    timers.clearInterval(this.reportTimer);
    timers.clearInterval(this.radarTimer);
    this.reportTimer = null;
    this.radarTimer = null;
  }
}
