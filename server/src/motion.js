/**
 * Motion hub.
 *
 * Motion can be reported by independent sources:
 *   1. the Surveillance Station (polling of its event list, see synology/motion-events.js),
 *   2. a webhook called by a Surveillance Station action rule (fastest, see app/http.js),
 *   3. ioBroker datapoints of a motion detector that is mapped to a camera ({@link MotionHub#onState}),
 *      among them the motion and person datapoints of the ioBroker.frigate adapter for Frigate cameras.
 *
 * Two kinds of detection are kept apart:
 *   - "motion"  normal motion detection,
 *   - "people"  advanced motion detection (person / object recognition of the Surveillance Station).
 *
 * All sources end up in {@link MotionHub#trigger}. It debounces per camera *and kind* (cooldown), so a
 * normal motion event never suppresses a person event, and emits one `motion` event. app/events.js sends
 * it to the browsers (which show a pop-up if `popup` is set), wakes the wall displays and pushes it to the
 * phones. Whether a pop-up is shown can be set per kind (globally and per camera) and by schedule rules
 * (see popup-rules.js: e.g. only people by day, everything at night). The recent events feed the
 * dashboard's activity timeline and the camera list (cameras.js).
 */
import { EventEmitter } from 'node:events';
import { defaultCameraName } from './cameras.js';
import { kindPopupAllowed } from './popup-rules.js';
import { isOn } from './util/states.js';

/**
 * Whether a detector datapoint reports a detection: switched on, or a count above zero (Frigate reports
 * the number of people a camera sees).
 *
 * @param {unknown} v value of the datapoint
 * @returns {boolean}
 */
const detecting = (v) => isOn(v) || (typeof v === 'number' && v > 0);

/** Motion history shown by the dashboard's six-hour activity timeline. */
const RECENT_WINDOW_MS = 6 * 60 * 60 * 1000;
const RECENT_LIMIT = 5000;
/** Cooldown per camera and kind when the configuration has none. */
const DEFAULT_COOLDOWN_SECONDS = 60;

/** Words that mark advanced detection in free input (webhook parameter); German words are accepted too. */
const PEOPLE_WORDS = /people|person|advanced|human|erweitert|personen/;

/**
 * Normalizes free input ("person", "people", "advanced", …) to a known kind.
 *
 * @param {unknown} value
 * @returns {'motion'|'people'}
 */
export function normalizeKind(value) {
  return PEOPLE_WORDS.test(String(value || '').toLowerCase()) ? 'people' : 'motion';
}

/**
 * @typedef {object} MotionEvent
 * @property {string} cameraId
 * @property {string} name display name of the camera
 * @property {number} ts time of the event (ms)
 * @property {string} source reporting source (`Surveillance Station`, `Webhook`, `ioBroker`)
 * @property {'motion'|'people'} kind
 * @property {number|string|null} reason reason code of the Surveillance Station, if any
 * @property {boolean} popup whether the browsers show a pop-up
 */

/** Merges motion signals (Surveillance Station, webhook, ioBroker states) and debounces them per camera and kind. */
export class MotionHub extends EventEmitter {
  /**
   * @param {() => object} getConfig returns the effective configuration
   * @param {(id: string|number) => string|undefined} [getCameraName] display name of a camera (incl. user overrides)
   * @param {() => {id: string|number, motionState?: string|null, peopleState?: string|null}[]} [getDetectors]
   *   cameras with their detector datapoints (default: the configured ones; the app adds the defaults of the
   *   Frigate cameras)
   */
  constructor(getConfig, getCameraName = () => undefined, getDetectors = () => getConfig().cameras) {
    super();
    this.getConfig = getConfig;
    this.getCameraName = getCameraName;
    this.getDetectors = getDetectors;
    /** `<camera>:<kind>` -> time of the last accepted event (cooldown). */
    this.last = new Map();
    /** State id -> previous value, to detect rising edges in {@link onState}. */
    this.prev = new Map();
    /** @type {MotionEvent[]} newest first, no older than RECENT_WINDOW_MS and at most RECENT_LIMIT entries */
    this.recent = [];
  }

  /**
   * Reports motion of a camera; emits `motion` with a {@link MotionEvent} unless it is ignored.
   *
   * @param {{cameraId: string|number, source: string, kind?: string, reason?: number|string}} report
   *   `kind` is normalized with {@link normalizeKind}
   * @returns {boolean} false if it was ignored (hidden camera or cooldown)
   */
  trigger({ cameraId, source, kind = 'motion', reason }) {
    kind = normalizeKind(kind);
    const cfg = this.getConfig();
    const cam = cfg.cameras.find((c) => String(c.id) === String(cameraId));
    if (cam?.hidden) {
      return false;
    }
    const now = Date.now();
    if (this.coolingDown(`${cameraId}:${kind}`, cfg, now)) {
      return false;
    }
    const event = {
      cameraId: String(cameraId),
      name: this.getCameraName(cameraId) || cam?.name || defaultCameraName(cameraId),
      ts: now,
      source,
      kind,
      reason: reason ?? null,
      popup: popupWanted(cfg, cam, kind, cameraId, now),
    };
    this.recent = [event, ...this.recent.filter((e) => now - e.ts < RECENT_WINDOW_MS)].slice(0, RECENT_LIMIT);
    this.emit('motion', event);
    return true;
  }

  /**
   * True while the last accepted event of `key` is younger than the cooldown; otherwise starts a new one.
   *
   * @param {string} key `<camera>:<kind>`
   * @param {{surveillance: {motionCooldownSeconds?: number}}} cfg effective configuration
   * @param {number} now current time in ms
   * @returns {boolean} true if the event is suppressed
   */
  coolingDown(key, cfg, now) {
    const cooldownMs = (cfg.surveillance.motionCooldownSeconds ?? DEFAULT_COOLDOWN_SECONDS) * 1000;
    if (now - (this.last.get(key) || 0) < cooldownMs) {
      return true;
    }
    this.last.set(key, now);
    return false;
  }

  /**
   * Called for every state change; fires for cameras whose motion / people datapoint switches on.
   *
   * @param {string} id state id
   * @param {{val: unknown}} entry new state
   */
  onState(id, entry) {
    const cams = this.getDetectors().filter((c) => c.motionState === id || c.peopleState === id);
    // only motion datapoints are remembered: storing every state would duplicate the whole state cache
    if (!cams.length) {
      this.prev.delete(id);
      return;
    }
    const val = entry.val;
    const prev = this.prev.get(id);
    this.prev.set(id, val);
    // only a rising edge (off -> on) counts; the very first value after (re)connecting is ignored
    if (prev === undefined || detecting(prev) || !detecting(val)) {
      return;
    }
    for (const cam of cams) {
      if (cam.motionState === id) {
        this.trigger({ cameraId: cam.id, source: 'ioBroker', kind: 'motion' });
      }
      if (cam.peopleState === id) {
        this.trigger({ cameraId: cam.id, source: 'ioBroker', kind: 'people' });
      }
    }
  }
}

/**
 * Whether an event shows a pop-up: the global switch of the kind and the schedule rules, the master switch
 * of the camera and its switch for the kind must all allow it.
 *
 * @param {{app: object}} cfg effective configuration
 * @param {{popup?: boolean, popupMotion?: boolean, popupPeople?: boolean}|undefined} cam camera configuration, if any
 * @param {'motion'|'people'} kind kind of detection
 * @param {string|number} cameraId camera id
 * @param {number} now time of the event in ms
 * @returns {boolean} true if the browsers show a pop-up
 */
function popupWanted(cfg, cam, kind, cameraId, now) {
  const camKindOn = kind === 'people' ? cam?.popupPeople !== false : cam?.popupMotion !== false;
  return kindPopupAllowed(cfg.app, kind, cameraId, new Date(now)) && cam?.popup !== false && camKindOn;
}
