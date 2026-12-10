/**
 * Motion events of the Surveillance Station: the event list (SYNO.SurveillanceStation.Event List) is polled
 * and every NEW entry is classified by its `reason` code:
 *   - reasons in `peopleReasons` -> advanced detection (kind "people")
 *   - reasons in `eventReasons`  -> normal motion (kind "motion")
 *   - everything else (e.g. reason 0 = continuous recording, a new block every 30 min) is ignored.
 *
 * Cameras that record continuously produce no motion entries here at all; the webhook (a Surveillance
 * Station action rule, see app/http.js) covers them. The first poll only remembers what already exists.
 * Every reason code seen is counted, so the settings page can show what the station delivers.
 */

/** @typedef {import('./session.js').DsmSession} DsmSession */

const EVENT_API = 'SYNO.SurveillanceStation.Event';
const EVENT_API_VERSION = 5;
/** Entries requested per poll and how far back they may start. */
const EVENT_LIMIT = 50;
const EVENT_WINDOW_S = 300;
/** The ids of processed events are bounded: above SEEN_LIMIT only the newest SEEN_KEEP are kept. */
const SEEN_LIMIT = 500;
const SEEN_KEEP = 200;

/**
 * Parses a reason code list of the configuration.
 *
 * @param {unknown} list e.g. `"2, 3,9"`
 * @returns {Set<string>} e.g. `Set {'2', '3', '9'}`
 */
export const parseReasonCodes = (list) =>
  new Set(
    String(list || '')
      .split(',')
      .map((code) => code.trim())
      .filter(Boolean),
  );

/**
 * Loads the events of the last few minutes.
 *
 * @param {DsmSession} session
 * @param {number} [now] current time in ms
 * @returns {Promise<object[]>} raw entries (`id`, `reason`, `cameraId` …)
 */
export async function fetchRecentEvents(session, now = Date.now()) {
  const params = { offset: 0, limit: EVENT_LIMIT, fromTime: Math.floor(now / 1000) - EVENT_WINDOW_S, toTime: 0 };
  const data = await session.call(EVENT_API, 'List', params, EVENT_API_VERSION);
  return data?.events || [];
}

/** Remembers the processed events and turns new ones into motion events (see the file comment). */
export class MotionEventTracker {
  /** Starts unprimed: the first poll only records the existing events. */
  constructor() {
    /** Ids of the events processed so far. */
    this.seen = new Set();
    /** False until the first poll, which only records the existing events. */
    this.primed = false;
    /** Reason code -> { count, last } of every new event, shown in the settings. */
    this.reasonStats = {};
  }

  /**
   * Processes one poll result.
   *
   * @param {object[]} list raw entries of the event list
   * @param {{peopleReasons?: string, eventReasons?: string}} cfg reason codes of the configuration
   * @param {number} [now] current time in ms
   * @returns {{cameraId: string, kind: 'motion'|'people', reason: string}[]} motion of the new events
   */
  update(list, cfg, now = Date.now()) {
    const fresh = list.filter((entry) => !this.seen.has(String(entry.id)));
    for (const entry of list) {
      this.seen.add(String(entry.id));
    }
    if (this.seen.size > SEEN_LIMIT) {
      this.seen = new Set([...this.seen].slice(-SEEN_KEEP));
    }
    if (!this.primed) {
      this.primed = true;
      return [];
    }
    const people = parseReasonCodes(cfg.peopleReasons);
    const motion = parseReasonCodes(cfg.eventReasons);
    const events = [];
    for (const entry of fresh) {
      const reason = String(entry.reason ?? '');
      const stat = (this.reasonStats[reason] ??= { count: 0, last: 0 });
      stat.count++;
      stat.last = now;
      const cameraId = String(entry.cameraId ?? entry.camera_id ?? entry.camId ?? '');
      const kind = people.has(reason) ? 'people' : motion.has(reason) ? 'motion' : null;
      if (cameraId && kind) {
        events.push({ cameraId, kind, reason });
      }
    }
    return events;
  }
}
