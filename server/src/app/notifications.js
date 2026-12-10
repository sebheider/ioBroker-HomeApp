/**
 * Fan-out of the notifications (own alert rules, waste and ventilation hints) to the browsers, to the wall
 * displays (new notifications wake the screens) and to the phones (Pushover).
 *
 * Every change of a notification source ends in `broadcastAlerts()` (wired in events.js): the complete list
 * goes to the browsers, and the difference to the previous list decides what is new (wake-ups, push
 * notifications) and which own notifications are over (optional all-clear push notification).
 *
 * Right after the configuration was applied, every rule is evaluated anew and the first values and the
 * waste calendar arrive – nothing of that is news for the user, so {@link createAlertFanout}'s `settle()`
 * suppresses wake-ups and push notifications for a while.
 */
import { tr } from '../i18n/index.js';
import { freshAlerts } from '../kiosk.js';
import { alertEvent } from '../pushover.js';

/** How long after (re)applying the configuration notifications neither wake the wall displays nor are pushed. */
const SETTLE_MS = 60 * 1000;

/**
 * Creates the fan-out for one app instance.
 *
 * @param {ReturnType<import('./context.js').createContext>} ctx
 * @param {(msg: object) => void} broadcast sends a message to every browser (see live.js)
 * @returns {{broadcastAlerts: () => void, settle: () => void}}
 *   `broadcastAlerts` sends the current notifications and reacts to new / ended ones;
 *   `settle` starts the quiet period after the configuration was (re)applied
 */
export function createAlertFanout(ctx, broadcast) {
  const { kiosk, pushover, pushTracker } = ctx;
  /** Notifications seen so far (`id:since` keys, see kiosk.js `freshAlerts`): only new ones wake the wall displays. */
  let knownAlerts = new Set();
  /** Before this time nothing wakes the wall displays or is pushed (see `settle`). */
  let quietUntil = 0;

  /**
   * Own rules can be excluded from the push notifications one by one; waste and ventilation hints have no rule.
   *
   * @param {{id: string, source?: string}} alert a notification (`source` is set for waste and ventilation hints)
   * @returns {boolean} whether the notification may be pushed
   */
  const pushable = (alert) => Boolean(alert.source) || ctx.alertRules.find((rule) => rule.id === alert.id)?.push !== false;

  /**
   * Pushes the new notifications and the all-clear of ended own notifications.
   *
   * @param {object[]} raised new notifications, not yet acknowledged (see pushover/alert-tracker.js)
   * @param {object[]} cleared notifications that are over
   */
  function pushAlerts(raised, cleared) {
    for (const alert of raised) {
      if (pushable(alert)) {
        pushover.notify(alertEvent(alert), { title: alert.name, message: alert.message, view: alert.view });
      }
    }
    // only for own rules whose notification was pushed in the first place
    for (const alert of cleared) {
      if (alert.source || !pushable(alert) || !pushover.wants(alertEvent(alert))) {
        continue;
      }
      pushover.notify('cleared', {
        title: tr('pushover.alertClearedTitle', { name: alert.name }),
        message: tr('pushover.alertClearedMessage', { message: alert.message }),
        view: alert.view,
      });
    }
  }

  /** Sends the current notifications to the browsers; new ones wake the wall displays and are pushed. */
  function broadcastAlerts() {
    const list = ctx.allAlerts();
    const { keys, fresh } = freshAlerts(knownAlerts, list);
    knownAlerts = keys;
    // the tracker must see every list, also during the quiet period, to know what is new afterwards
    const { raised, cleared } = pushTracker.update(list);
    if (Date.now() >= quietUntil) {
      for (const alert of fresh) {
        kiosk.wake({ reason: 'alert', severity: alert.severity, title: alert.name });
      }
      pushAlerts(raised, cleared);
    }
    broadcast({ t: 'alerts', alerts: list });
  }

  return {
    broadcastAlerts,
    settle() {
      quietUntil = Date.now() + SETTLE_MS;
    },
  };
}
