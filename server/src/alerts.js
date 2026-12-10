/**
 * User-defined alerts (the "notifications" of the settings page).
 *
 * A rule watches one ioBroker datapoint and raises an alert while a condition holds, e.g.
 *   { name: 'Humidity bathroom', state: 'hm-rpc.0.X.1.HUMIDITY', op: '>', value: 65, severity: 'warning',
 *     message: 'Humidity in the bathroom at {value} %', hysteresis: 3, delaySeconds: 300, view: 'climate' }
 *
 *   op            '>', '>=', '<', '<=' (numeric), '==', '!=' (number or text), 'on', 'off' (switch states)
 *   hysteresis    numeric rules only: the alert clears only after the value moved this far back
 *                 (e.g. > 65 with hysteresis 3 clears below 62), so it does not flicker around the limit
 *   delaySeconds  the condition must hold this long before the alert is raised (ignores short peaks)
 *   severity      'alarm' (red), 'warning' (orange) or 'info' (blue)
 *   message       text shown to the user; `{value}` is replaced by the current value
 *   view / room   where a click on the notification jumps to (a page of the app, optionally a room)
 *   push          also sent as a push notification (Pushover, if set up); default: on
 *   requireAck    the alert stays visible until it was acknowledged, even if the condition is gone
 *                 again; default: on for alarms, off otherwise
 *
 * Texts: name and message of a rule are the user's own words and are sent as they are. Only the generated
 * parts are localized: the value inside a message (decimal separator, on / off) is rendered in the language
 * of each receiver, and a rule without a name gets a numbered default name in the server language (it is
 * stored like a name the user typed).
 *
 * Data flow: app/apply-config.js sanitizes the rules ({@link sanitizeAlerts}) and re-evaluates them, the
 * {@link AlertMonitor} evaluates them on every state change (app/events.js) and emits `change`;
 * app/notifications.js pushes the list of active alerts to the browsers, wall displays and phones.
 *
 * Life cycle of an alert that requires acknowledgement:
 *   condition holds  -> active, unacknowledged   (shown permanently, cannot be hidden)
 *   acknowledged     -> active, acknowledged     (normal notification until the condition is gone)
 *   condition gone   -> cleared, unacknowledged  (still shown permanently until acknowledged)
 *   acknowledged     -> removed
 * Unacknowledged alerts are persisted ({@link jsonFileStore}), so they survive a restart.
 */
import fs from 'node:fs';
import { EventEmitter } from 'node:events';
import { computedText, getServerLocale, intlTag, translate } from './i18n/index.js';
import { writeFileAtomic } from './util/fs.js';
import { clamp, round1 } from './util/number.js';
import { isOn } from './util/states.js';
import { trimText } from './util/text.js';
import * as timers from './util/timers.js';

/** Comparison operators of an alert rule ('on' / 'off' test switch states). */
export const ALERT_OPS = ['>', '>=', '<', '<=', '==', '!=', 'on', 'off'];
/** Alert severities, most important first. */
export const SEVERITIES = ['alarm', 'warning', 'info'];
/** Pages of the app a notification can jump to. */
export const VIEWS = ['home', 'weather', 'rooms', 'lights', 'climate', 'energy', 'cameras', 'mower', 'settings'];

const NUMERIC_OPS = new Set(['>', '>=', '<', '<=']);
const MAX_RULES = 100;
const MAX_DELAY_SECONDS = 24 * 60 * 60;
/** Maximum lengths of the text fields of a rule. */
const MAX_LENGTH = { id: 40, name: 60, state: 200, value: 60, message: 200, room: 60 };
/** Placeholder of a message that is replaced by the current value. */
const VALUE_PLACEHOLDER = '{value}';

/**
 * A number from a number or a numeric text; NaN for anything else.
 *
 * @param {unknown} v value to convert
 */
const toNumber = (v) => (typeof v === 'number' ? v : typeof v === 'string' && v.trim() !== '' ? Number(v) : NaN);

/**
 * Equality of a value and the value of a rule: numerically if both are numbers, otherwise as text.
 *
 * @param {unknown} val current value of the datapoint
 * @param {number|string} expected comparison value of the rule
 */
function valuesEqual(val, expected) {
  const a = toNumber(val);
  const b = toNumber(expected);
  return Number.isFinite(a) && Number.isFinite(b) ? a === b : String(val) === String(expected);
}

/**
 * Numeric comparison of a rule; while active, the limit moves back by the hysteresis.
 *
 * @param {object} rule sanitized rule with a numeric operator
 * @param {unknown} val current value of the datapoint
 * @param {boolean} active whether the alert is currently active (applies the hysteresis)
 */
function compareNumeric(rule, val, active) {
  const v = toNumber(val);
  const limit = toNumber(rule.value);
  if (!Number.isFinite(v) || !Number.isFinite(limit)) {
    return false;
  }
  // small fluctuations around the limit must not clear an active alert
  const h = active ? rule.hysteresis || 0 : 0;
  switch (rule.op) {
    case '>':
      return v > limit - h;
    case '>=':
      return v >= limit - h;
    case '<':
      return v < limit + h;
    default: // '<='
      return v <= limit + h;
  }
}

/**
 * Whether the condition of a rule holds for `val`.
 *
 * @param {object} rule sanitized rule
 * @param {unknown} val current value of the datapoint
 * @param {boolean} [active] whether the alert is currently active (applies the hysteresis)
 * @returns {boolean}
 */
export function conditionHolds(rule, val, active = false) {
  if (val === undefined || val === null) {
    return false;
  }
  switch (rule.op) {
    case 'on':
      return isOn(val);
    case 'off':
      return !isOn(val);
    case '==':
      return valuesEqual(val, rule.value);
    case '!=':
      return !valuesEqual(val, rule.value);
    default:
      return compareNumeric(rule, val, active);
  }
}

/** Number format per Intl locale: at most one decimal, no grouping, no "-0". */
const numberFormats = new Map();
function numberFormat(locale) {
  const tag = intlTag(locale);
  if (!numberFormats.has(tag)) {
    numberFormats.set(tag, new Intl.NumberFormat(tag, { maximumFractionDigits: 1, useGrouping: false, signDisplay: 'negative' }));
  }
  return numberFormats.get(tag);
}

/**
 * Formats a value for a message: numbers with at most one decimal, switch states as on / off.
 *
 * @param {unknown} val
 * @param {string} [locale] language of the text (default: the server language)
 * @returns {string} e.g. `21,5` / `an` in German, `21.5` / `on` in English
 */
export function formatValue(val, locale = getServerLocale()) {
  if (typeof val === 'number') {
    return numberFormat(locale).format(round1(val));
  }
  if (typeof val === 'boolean') {
    return translate(locale, val ? 'alerts.valueOn' : 'alerts.valueOff');
  }
  return String(val ?? '');
}

/**
 * The comparison value of a rule: a number for numeric operators, otherwise a number or a text.
 *
 * @param {string} op comparison operator of the rule (one of {@link ALERT_OPS})
 * @param {unknown} value raw comparison value from the settings editor
 */
function ruleValue(op, value) {
  if (!NUMERIC_OPS.has(op)) {
    return typeof value === 'number' ? value : trimText(value, MAX_LENGTH.value);
  }
  const n = toNumber(value);
  return Number.isFinite(n) ? n : 0;
}

/**
 * One cleaned rule; `index` numbers the defaults of id and name.
 *
 * @param {Record<string, unknown>} r raw rule from the settings editor
 * @param {number} index position of the rule in the list (0-based)
 */
function sanitizeRule(r, index) {
  const op = ALERT_OPS.includes(r.op) ? r.op : '>';
  const severity = SEVERITIES.includes(r.severity) ? r.severity : 'warning';
  return {
    id: trimText(r.id, MAX_LENGTH.id) || `alarm_${index + 1}`,
    name: trimText(r.name, MAX_LENGTH.name) || translate(getServerLocale(), 'alerts.defaultName', { number: index + 1 }),
    enabled: r.enabled !== false,
    state: trimText(r.state, MAX_LENGTH.state),
    op,
    value: ruleValue(op, r.value),
    hysteresis: Math.max(0, Number(r.hysteresis) || 0),
    delaySeconds: clamp(Math.round(Number(r.delaySeconds) || 0), 0, MAX_DELAY_SECONDS),
    severity,
    message: trimText(r.message, MAX_LENGTH.message),
    view: VIEWS.includes(r.view) ? r.view : '',
    room: trimText(r.room, MAX_LENGTH.room),
    // alarms have to be acknowledged unless the rule says otherwise
    requireAck: typeof r.requireAck === 'boolean' ? r.requireAck : severity === 'alarm',
    push: r.push !== false,
  };
}

/**
 * Cleans the alert rules coming from the settings editor (types, ranges, unknown fields).
 *
 * @param {unknown} rules
 * @returns {object[]} at most MAX_RULES sanitized rules
 */
export function sanitizeAlerts(rules) {
  if (!Array.isArray(rules)) {
    return [];
  }
  return rules
    .slice(0, MAX_RULES)
    .filter((r) => r && typeof r === 'object')
    .map(sanitizeRule);
}

/**
 * True for an alert that waits for its acknowledgement.
 *
 * @param {object|null|undefined} a alert (may be missing)
 */
export const needsAck = (a) => Boolean(a?.requireAck && !a.acked);

/**
 * Persistence of the unacknowledged alerts as a JSON file (written atomically). Localized parts of the
 * alerts are stored in the server language.
 *
 * @param {string} file path of the file
 * @returns {{load: () => object[], save: (list: object[]) => void}}
 */
export function jsonFileStore(file) {
  return {
    load() {
      try {
        const list = JSON.parse(fs.readFileSync(file, 'utf8'));
        return Array.isArray(list) ? list.filter((a) => a && typeof a.id === 'string') : [];
      } catch {
        return []; // first start or unreadable file
      }
    },
    save(list) {
      try {
        writeFileAtomic(file, JSON.stringify(list));
      } catch (err) {
        console.error(`Alerts could not be saved: ${err.message}`);
      }
    },
  };
}

/** Evaluates the alert rules against the live states and keeps the list of active alerts. */
export class AlertMonitor extends EventEmitter {
  /**
   * @param {() => object[]} getRules returns the current (sanitized) rules
   * @param {(id: string) => unknown} [getValue] current value of a datapoint (used when a delay elapses)
   * @param {{load: () => object[], save: (list: object[]) => void}|null} [store] keeps unacknowledged
   *   alerts across restarts
   */
  constructor(getRules, getValue = () => undefined, store = null) {
    super();
    this.getRules = getRules;
    this.getValue = getValue;
    this.store = store;
    /** Rule id -> alert (active, or cleared but not yet acknowledged). */
    this.active = new Map();
    /** Rule id -> timer of a condition that waits for its delay. */
    this.pending = new Map();
    for (const a of store?.load() ?? []) {
      if (needsAck(a)) {
        this.active.set(a.id, a);
      }
    }
    /** Signature of the persisted alerts; the file is only written when it changes. */
    this.persisted = this.signature();
  }

  /**
   * Alerts for the browser: unacknowledged first, then by severity, then newest first.
   *
   * @returns {object[]}
   */
  list() {
    const rank = (s) => SEVERITIES.indexOf(s);
    return [...this.active.values()].sort(
      (a, b) => Number(needsAck(b)) - Number(needsAck(a)) || rank(a.severity) - rank(b.severity) || b.since - a.since,
    );
  }

  /** Emits the new list and persists the unacknowledged alerts if they changed. */
  changed() {
    const sig = this.signature();
    if (this.store && sig !== this.persisted) {
      this.store.save([...this.active.values()].filter(needsAck));
    }
    this.persisted = sig;
    this.emit('change', this.list());
  }

  /** Identity of the unacknowledged alerts (values are not part of it, they change all the time). */
  signature() {
    return [...this.active.values()]
      .filter(needsAck)
      .map((a) => `${a.id}:${a.since}:${a.cleared ? 1 : 0}`)
      .sort()
      .join('|');
  }

  /**
   * Prepares a re-evaluation after a configuration change; call {@link evaluateAll} afterwards.
   * Unacknowledged alerts stay (with the current name / severity / target of their rule) as long as
   * their rule still exists and still requires acknowledgement; everything else is forgotten.
   */
  reset() {
    this.cancelPending();
    const rules = new Map(this.getRules().map((r) => [r.id, r]));
    const before = this.active.size;
    for (const [id, a] of this.active) {
      const rule = rules.get(id);
      if (needsAck(a) && rule?.requireAck) {
        this.active.set(id, { ...a, name: rule.name, severity: rule.severity, view: rule.view || null, room: rule.room || null });
      } else {
        this.active.delete(id);
      }
    }
    if (before || this.active.size) {
      this.changed();
    }
  }

  /**
   * Evaluates every rule against a complete state map.
   *
   * @param {Map<string, {val: unknown}>} states
   */
  evaluateAll(states) {
    for (const rule of this.getRules()) {
      if (states.has(rule.state)) {
        this.evaluate(rule, states.get(rule.state).val);
      }
    }
  }

  /**
   * Called for every state change.
   *
   * @param {string} id state id
   * @param {{val: unknown}} entry new state
   */
  onState(id, entry) {
    for (const rule of this.getRules()) {
      if (rule.state === id) {
        this.evaluate(rule, entry.val);
      }
    }
  }

  /**
   * Applies one new value to one rule: raises, updates or clears its alert.
   *
   * @param {object} rule sanitized rule
   * @param {unknown} val new value of the datapoint
   */
  evaluate(rule, val) {
    if (!rule.enabled || !rule.state) {
      return;
    }
    const current = this.active.get(rule.id);
    // a cleared alert that only waits for its acknowledgement is not "active" (no hysteresis)
    const live = current && !current.cleared ? current : null;
    if (!conditionHolds(rule, val, Boolean(live))) {
      this.conditionGone(rule, live, val);
    } else if (live) {
      this.refreshValue(rule, live, val);
    } else if (rule.delaySeconds > 0) {
      this.raiseLater(rule, val);
    } else {
      this.raise(rule, val);
    }
  }

  /**
   * The condition of a rule no longer holds: a waiting delay ends, an active alert clears.
   *
   * @param {object} rule sanitized rule
   * @param {object|null} live the active (not cleared) alert of the rule, if any
   * @param {unknown} val new value of the datapoint
   */
  conditionGone(rule, live, val) {
    this.cancelPending(rule.id);
    if (!live) {
      return;
    }
    // unacknowledged alerts stay until they are acknowledged; the others disappear
    if (needsAck(live)) {
      this.active.set(rule.id, { ...live, value: val, cleared: true, clearedAt: Date.now() });
    } else {
      this.active.delete(rule.id);
    }
    this.changed();
  }

  /**
   * An active alert stays active: only the value shown in its message is refreshed.
   *
   * @param {object} rule sanitized rule
   * @param {object} live the active alert of the rule
   * @param {unknown} val new value of the datapoint
   */
  refreshValue(rule, live, val) {
    if (live.value === val) {
      return;
    }
    this.active.set(rule.id, { ...live, ...this.build(rule, val, live.since), acked: live.acked, ackedAt: live.ackedAt });
    this.changed();
  }

  /**
   * Raises the alert after the delay of the rule. The condition must hold for the whole delay; a value
   * that breaks it cancels the timer (see {@link conditionGone}).
   *
   * @param {object} rule sanitized rule with a delay
   * @param {unknown} val value that started the delay (fallback if the live value is unknown)
   */
  raiseLater(rule, val) {
    if (this.pending.has(rule.id)) {
      return;
    }
    const timer = timers.setTimeout(() => {
      this.pending.delete(rule.id);
      this.raise(rule, this.getValue(rule.state) ?? val);
    }, rule.delaySeconds * 1000);
    this.pending.set(rule.id, timer);
  }

  /**
   * Cancels the delay timer of one rule, or of all rules without an id.
   *
   * @param {string} [id] rule id; all rules if omitted
   */
  cancelPending(id) {
    const ids = id === undefined ? [...this.pending.keys()] : [id];
    for (const key of ids) {
      timers.clearTimeout(this.pending.get(key));
      this.pending.delete(key);
    }
  }

  /**
   * Activates the alert of a rule (again). A cleared, still unacknowledged alert keeps its start time.
   *
   * @param {object} rule sanitized rule
   * @param {unknown} val current value of the datapoint
   */
  raise(rule, val) {
    const waiting = this.active.get(rule.id);
    this.active.set(rule.id, this.build(rule, val, needsAck(waiting) ? waiting.since : Date.now()));
    this.changed();
  }

  /**
   * Acknowledges an alert: a cleared one disappears, an active one stays as a normal notification
   * until its condition is gone.
   *
   * @param {string} id rule id
   * @returns {boolean} false if there was nothing to acknowledge
   */
  ack(id) {
    if (!needsAck(this.active.get(id))) {
      return false;
    }
    this.settle(id);
    this.changed();
    return true;
  }

  /**
   * Acknowledges every alert that waits for it.
   *
   * @returns {number} how many there were
   */
  ackAll() {
    const ids = [...this.active.values()].filter(needsAck).map((a) => a.id);
    ids.forEach((id) => this.settle(id));
    if (ids.length) {
      this.changed();
    }
    return ids.length;
  }

  /**
   * Marks one alert as acknowledged (without emitting).
   *
   * @param {string} id rule id of an existing alert
   */
  settle(id) {
    const a = this.active.get(id);
    if (a.cleared) {
      this.active.delete(id);
    } else {
      this.active.set(id, { ...a, acked: true, ackedAt: Date.now() });
    }
  }

  /**
   * The alert object as sent to the browser. Its `message` is rendered per receiver (see the file comment).
   *
   * @param {object} rule sanitized rule
   * @param {unknown} val current value
   * @param {number} since start time of the alert (ms)
   */
  build(rule, val, since) {
    const template = rule.message || `${rule.name}: ${VALUE_PLACEHOLDER}`;
    return {
      id: rule.id,
      name: rule.name,
      severity: rule.severity,
      message: computedText((locale) => template.replaceAll(VALUE_PLACEHOLDER, formatValue(val, locale))),
      value: val,
      since,
      view: rule.view || null,
      room: rule.room || null,
      requireAck: Boolean(rule.requireAck),
      acked: false,
      ackedAt: null,
      cleared: false,
      clearedAt: null,
    };
  }

  /** Cancels pending timers (shutdown). */
  stop() {
    this.cancelPending();
  }
}
