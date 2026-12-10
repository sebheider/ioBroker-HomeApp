/**
 * The kiosk hub: local datapoints of all agents, their online state, screen wake-ups and the live radar.
 *
 * Data flow: the agent routes (routes.js) hand every report to {@link KioskHub#report}; the hub stores the
 * readings as local datapoints and emits `state`, which app/events.js forwards like an ioBroker state
 * change (browsers, alerts, ventilation advice, history). Wake-ups come from the camera pop-ups, the
 * notification fan-out (app/notifications.js) and the printer; the event streams of the agents listen to
 * `wake`. The radar page of the browsers switches the live radar on and off with {@link KioskHub#watchRadar}.
 */
import { EventEmitter } from 'node:events';
import { LocalizedError, computedText, translate } from '../i18n/index.js';
import { searchObjects } from '../util/states.js';
import * as timers from '../util/timers.js';
import { KIOSK_PREFIX, KIOSK_VALUES, MAX_AGENT_ID_LENGTH, agentId, cleanRadar, cleanValue } from './readings.js';
import { WAKE_SEVERITIES } from './settings.js';

/** Most agents the hub accepts (protects against a misconfigured agent flooding the datapoints). */
const MAX_AGENTS = 20;
/** An agent that did not report this long is offline. */
const OFFLINE_MS = 90 * 1000;
/** Interval of the offline check. */
const OFFLINE_CHECK_MS = 15 * 1000;
/** Most event streams of agents open at the same time. */
export const MAX_STREAMS = 50;
/** The latest wake is repeated in report answers this long (agents that missed the push). */
const WAKE_REPEAT_MS = 60 * 60 * 1000;
/** Length limits of the texts an agent reports. */
const MAX_NAME = 60;
const MAX_VERSION = 20;
const MAX_ADDRESS = 60;
const MAX_METHOD = 30;
const MAX_FEATURES = 10;
const MAX_FEATURE = 20;
const MAX_ERRORS = 10;
const MAX_ERROR = 200;
const MAX_WAKE_TITLE = 80;

/**
 * Notifications that are new compared to the keys of the previous list (`id:since`). Acknowledged
 * and cleared ones are not new; an alert that comes back starts with a new `since`.
 *
 * @param {Set<string>} known keys of the previous list
 * @param {object[]} list current notifications
 * @returns {{keys: Set<string>, fresh: object[]}}
 */
export function freshAlerts(known, list) {
  const key = (a) => `${a.id}:${a.since}`;
  return { keys: new Set(list.map(key)), fresh: list.filter((a) => !known.has(key(a)) && !a.acked && !a.cleared) };
}

/**
 * Texts of a reported list, each cut to `maxLength`, at most `maxItems`.
 *
 * @param {unknown} list reported list (anything but an array counts as empty)
 * @param {number} maxItems most entries kept
 * @param {number} maxLength most characters per entry
 * @returns {string[]} the texts
 */
const textList = (list, maxItems, maxLength) =>
  (Array.isArray(list) ? list : []).map((item) => String(item).slice(0, maxLength)).slice(0, maxItems);

/**
 * The readings of a report: the sensors plus the display state (screen on, forced on, brightness).
 *
 * @param {Record<string, unknown>} body report of the agent (see {@link KioskHub#report})
 * @returns {Record<string, unknown>} raw readings by reading key
 */
function reportedValues(body) {
  const values = { ...(body.sensors && typeof body.sensors === 'object' ? body.sensors : {}) };
  const display = body.display && typeof body.display === 'object' ? body.display : {};
  if ('on' in display) {
    values.screen = display.on;
  }
  if ('wake' in display) {
    values.wake = display.wake;
  }
  if ('brightness' in display) {
    values.brightness = display.brightness;
  }
  values.online = true;
  return values;
}

/**
 * Local datapoints of all agents; emits `state` (id, entry) like a state source, `agents` on changes,
 * `wake` (event) when the screens should switch on, `radarWatch` (on) when the radar page is opened /
 * closed by the last browser and `radar` (agent id, frame) for every live frame.
 */
export class KioskHub extends EventEmitter {
  /**
   * @param {{now?: () => number, offlineMs?: number}} [opts] clock and offline timeout (tests)
   */
  constructor({ now = () => Date.now(), offlineMs = OFFLINE_MS } = {}) {
    super();
    this.setMaxListeners(2 * MAX_STREAMS + 10); // one `wake` and one `radarWatch` listener per open event stream
    this.now = now;
    this.offlineMs = offlineMs;
    /** @type {Map<string, {val: unknown, ts: number, ack: true}>} datapoint id -> state */
    this.states = new Map();
    /** @type {Map<string, object>} datapoint id -> object for the datapoint search */
    this.objects = new Map();
    /** @type {Map<string, object>} agent id -> agent (see {@link report}) */
    this.agents = new Map();
    this.lastWake = null;
    this.wakeSeq = 0;
    this.radarWatched = false;
    this.timer = timers.setInterval(() => this.checkOffline(), OFFLINE_CHECK_MS);
    timers.unref(this.timer);
  }

  /**
   * Stores a reading of an agent as an acknowledged state; unchanged values are ignored.
   *
   * @param {string} id datapoint id
   * @param {unknown} val cleaned value
   */
  put(id, val) {
    const prev = this.states.get(id);
    if (prev && prev.val === val) {
      return;
    }
    const entry = { val, ts: this.now(), ack: true };
    this.states.set(id, entry);
    this.emit('state', id, entry);
  }

  /**
   * Processes a report of an agent.
   *
   * @param {object} body `{id, name?, version?, features?, sensors: {presence, lux, co2, …},
   *   display: {on, wake, brightness, method}, errors?: string[]}`
   * @param {string} [address] address of the agent (shown in the settings)
   * @returns {string} the agent id
   * @throws {LocalizedError} for an invalid id or when too many agents report (status 400)
   */
  report(body, address = '') {
    const id = agentId(body?.id);
    if (!id) {
      throw new LocalizedError('kiosk.invalidAgentId', { max: MAX_AGENT_ID_LENGTH }, { status: 400 });
    }
    if (!this.agents.has(id) && this.agents.size >= MAX_AGENTS) {
      throw new LocalizedError('kiosk.tooManyAgents', {}, { status: 400 });
    }
    const name = String(body.name || id).slice(0, MAX_NAME);
    const values = this.storeReadings(id, name, reportedValues(body));
    const before = this.agents.get(id);
    const agent = {
      id,
      name,
      version: String(body.version || '').slice(0, MAX_VERSION),
      address: String(address || '').slice(0, MAX_ADDRESS),
      lastSeen: this.now(),
      online: true,
      values,
      display: { method: String(body.display?.method || '').slice(0, MAX_METHOD) || null },
      // abilities of the agent, e.g. 'radar' = sends live radar frames (agent 1.3.0 and later)
      features: textList(body.features, MAX_FEATURES, MAX_FEATURE),
      errors: textList(body.errors, MAX_ERRORS, MAX_ERROR),
    };
    this.agents.set(id, agent);
    const changed =
      !before || !before.online || before.name !== agent.name || JSON.stringify(before.errors) !== JSON.stringify(agent.errors);
    if (changed) {
      this.emit('agents');
    }
    return id;
  }

  /**
   * Stores the valid readings of an agent as datapoints (with their objects for the datapoint search).
   *
   * @param {string} id agent id
   * @param {string} name display name of the agent
   * @param {Record<string, unknown>} values raw readings by reading key
   * @returns {Record<string, boolean|number>} the stored values by reading key
   */
  storeReadings(id, name, values) {
    const stored = {};
    for (const [key, { type, label, unit, role }] of Object.entries(KIOSK_VALUES)) {
      const v = cleanValue(key, values[key]);
      if (v === undefined) {
        continue;
      }
      const sid = `${KIOSK_PREFIX}${id}.${key}`;
      // "Flur CO₂": the agent's name (user data) and the name of the reading in the receiver's language
      const objectName = computedText((locale) => `${name} ${translate(locale, label)}`);
      this.objects.set(sid, { id: sid, name: objectName, type, role, unit: unit || undefined, write: false });
      this.put(sid, v);
      stored[key] = v;
    }
    return stored;
  }

  /** Marks agents that stopped reporting as offline (their values stay, `online` turns false). */
  checkOffline() {
    for (const a of this.agents.values()) {
      if (!a.online || this.now() - a.lastSeen <= this.offlineMs) {
        continue;
      }
      a.online = false;
      this.put(`${KIOSK_PREFIX}${a.id}.online`, false);
      // a presence that is no longer reported must not keep the screen / rules "occupied"
      if (this.states.has(`${KIOSK_PREFIX}${a.id}.presence`)) {
        this.put(`${KIOSK_PREFIX}${a.id}.presence`, false);
      }
      this.emit('agents');
    }
  }

  /**
   * Asks the agents to switch their screens on. Each agent decides with its settings (camera /
   * notifications, minimum severity, quiet hours in its local time) whether it follows.
   *
   * @param {{reason: 'camera'|'alert'|'printer', severity?: string, title?: unknown}} e `title` may be a
   *   localized text; agents have no language of their own and get it in the server language
   * @returns {{id: string, ts: number, reason: string, severity: string, title: string}} the wake event
   */
  wake({ reason, severity = 'info', title = '' }) {
    const ts = this.now();
    this.wakeSeq += 1;
    this.lastWake = {
      id: `${ts.toString(36)}-${this.wakeSeq.toString(36)}`,
      ts,
      reason: String(reason),
      severity: WAKE_SEVERITIES.includes(severity) ? severity : 'info',
      title: String(title || '').slice(0, MAX_WAKE_TITLE),
    };
    this.emit('wake', this.lastWake);
    return this.lastWake;
  }

  /** The latest wake for a report answer (`ageMs` instead of comparing clocks), or null. */
  recentWake() {
    const w = this.lastWake;
    const age = w ? this.now() - w.ts : Infinity;
    return age < WAKE_REPEAT_MS ? { ...w, ageMs: Math.max(0, age) } : null;
  }

  /**
   * At least one browser shows the radar page: the agents are asked for live frames while this is true.
   *
   * @param {boolean} on
   */
  watchRadar(on) {
    if (Boolean(on) === this.radarWatched) {
      return;
    }
    this.radarWatched = Boolean(on);
    this.emit('radarWatch', this.radarWatched);
  }

  /**
   * Live frame of an agent's presence radar; emits `radar` (agent id, cleaned frame).
   *
   * @param {unknown} id agent id
   * @param {unknown} frame radar frame (see {@link cleanRadar})
   * @returns {boolean} false for unknown agents (they must have reported first)
   */
  radar(id, frame) {
    const aid = agentId(id);
    if (!aid || !this.agents.has(aid)) {
      return false;
    }
    this.emit('radar', aid, cleanRadar(frame));
    return true;
  }

  /**
   * Forgets an agent and its datapoints (the simulated demo agent when the demo mode ends).
   *
   * @param {string} id
   */
  remove(id) {
    if (!this.agents.delete(id)) {
      return;
    }
    for (const sid of [...this.states.keys()]) {
      if (sid.startsWith(`${KIOSK_PREFIX}${id}.`)) {
        this.states.delete(sid);
        this.objects.delete(sid);
      }
    }
    this.emit('agents');
  }

  /** Agents for the settings page, sorted by name. */
  list() {
    return [...this.agents.values()].sort((a, b) => a.name.localeCompare(b.name));
  }

  /**
   * Datapoint search (same semantics as the state sources).
   *
   * @param {string} q search words
   * @param {number} [limit]
   */
  search(q, limit = 30) {
    return searchObjects(this.objects.values(), q, limit);
  }

  /** Stops the periodic offline check of the agents. */
  stop() {
    timers.clearInterval(this.timer);
  }
}
