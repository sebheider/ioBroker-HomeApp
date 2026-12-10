/**
 * Which notifications of the app become push notifications.
 *
 * app/notifications.js feeds every new list of active notifications (own rules, waste and ventilation
 * hints) into an {@link AlertTracker}; the raised ones are pushed with the event of {@link alertEvent}, the
 * ended ones may send an all-clear (event `cleared`).
 */

/**
 * Push event of an active notification: the source of waste / ventilation hints, otherwise the severity
 * of the own rule (`alarm`, `warning`, `info`).
 *
 * @param {{source?: string, severity: string}} alert
 * @returns {string} key of PUSH_EVENTS
 */
export const alertEvent = (alert) => (alert.source === 'waste' || alert.source === 'ventilation' ? alert.source : alert.severity);

/**
 * Follows the list of active notifications and tells which ones are new and which ones are over.
 * An alert is "live" while its condition holds (an acknowledged one, too); a cleared alert that only
 * waits for its acknowledgement is over. A new start time (`since`) counts as a new alert.
 */
export class AlertTracker {
  /** Starts with no live alerts. */
  constructor() {
    /** Id -> live alert. */
    this.live = new Map();
  }

  /**
   * Compares the new list with the previous one.
   *
   * @param {{id: string, since: number, cleared?: boolean, acked?: boolean}[]} list all current notifications
   * @returns {{raised: object[], cleared: object[]}} `raised`: new and not yet acknowledged, `cleared`: over
   *   (in their latest state if they are still in the list, e.g. cleared but unacknowledged)
   */
  update(list) {
    const next = new Map(list.filter((a) => !a.cleared).map((a) => [a.id, a]));
    const raised = [...next.values()].filter((a) => this.live.get(a.id)?.since !== a.since && !a.acked);
    const cleared = [...this.live.values()]
      .filter((a) => next.get(a.id)?.since !== a.since)
      .map((a) => list.find((x) => x.id === a.id && x.since === a.since) ?? a);
    this.live = next;
    return { raised, cleared };
  }
}
