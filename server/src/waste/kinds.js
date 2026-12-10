/**
 * Kinds of waste: the short label, a stable key and the bin colour of a pickup.
 *
 * A calendar event names the kind of waste in the words of the disposal company ("Restmülltonne 2-wö.",
 * "Biotonne Regelabfuhr", "Organic waste") – usually in its SUMMARY, with some calendars in the description,
 * the categories or the location (the `field` of the settings). These names are user data and are shown as
 * they are (only shortened). The kind is recognised by keywords in German and English unless the user
 * assigned the entry to a kind (`mapping`: kind, own name, or "ignore" for entries that are no pickup). The
 * key of a kind is stable, so the user can hide kinds in the settings (`waste.hidden`).
 */
import { getServerLocale, translate } from '../i18n/index.js';

/** Kinds of waste recognised by keyword (first match wins), with a colour for the bin symbol. */
const KINDS = [
  { key: 'rest', re: /rest|hausm(ü|ue)ll|schwarz|grau|residual|general waste|landfill/i, color: '#6b7280' },
  { key: 'bio', re: /bio|kompost|gr(ü|ue)nschnitt|garten|braun|organic|compost|garden|food waste/i, color: '#92400e' },
  { key: 'paper', re: /papier|pappe|karton|ppk|blau|paper|cardboard/i, color: '#2563eb' },
  { key: 'yellow', re: /gelb|wertstoff|verpackung|leichtverp|lvp|yellow|recycl|packaging/i, color: '#eab308' },
  { key: 'glass', re: /glas/i, color: '#16a34a' },
  { key: 'bulky', re: /sperr|elektro|bulky|electr/i, color: '#ea580c' },
  { key: 'hazard', re: /schadstoff|sonderm(ü|ue)ll|problem|hazard/i, color: '#dc2626' },
  { key: 'tree', re: /weihnachts|tannen|baum|christmas|\btrees?\b/i, color: '#15803d' },
];
/** Bin colour of kinds no keyword matches. */
const OTHER_COLOR = '#64748b';
/** Event fields that may name the kind of waste (see ics.js). */
export const WASTE_FIELDS = ['summary', 'description', 'categories', 'location'];
/** Kinds an entry can be assigned to: the known kinds, "other" and "ignore" (the entry is no pickup). */
export const ASSIGNABLE_KINDS = [...KINDS.map((kind) => kind.key), 'other', 'ignore'];
/** Distinct entries listed per field for the mapping (calendars with more are no lists of kinds). */
const MAX_ENTRIES = 60;
/** Unknown kinds are keyed by their label, cut to this length. */
const MAX_LABEL_KEY = 40;

/** Parts of a German pickup name that say nothing about the kind: rhythm, "regular collection", "or bag". */
const NOISE = [/\s*\(?\d+\s*-?\s*w(ö|oe)(ch)?\.?(entlich)?\)?/gi, /\s+regelabfuhr/gi, /\s+oder\s+-?\s*sack/gi];

/**
 * Short label of a pickup: "Restmülltonne 2-wö." -> "Restmülltonne",
 * "Wertstofftonne oder -sack 4-wö." -> "Wertstofftonne".
 *
 * @param {unknown} summary SUMMARY of the calendar event
 * @returns {string} the shortened name; the full name if nothing is left, a generic label if it is empty
 */
export function shortLabel(summary) {
  const full = String(summary || '').trim();
  const short = NOISE.reduce((text, re) => text.replace(re, ''), full)
    .replace(/\s+/g, ' ')
    .trim();
  return short || full || translate(getServerLocale(), 'waste.pickup');
}

/**
 * Key of a kind no keyword matches (or assigned to "other"): derived from its label.
 *
 * @param {string} label short name of the kind
 */
const otherKey = (label) => `x:${label.toLowerCase().slice(0, MAX_LABEL_KEY)}`;

/**
 * Kind of a pickup. `key` is stable for the "hidden" setting; unknown kinds are keyed by their label.
 *
 * @param {unknown} summary SUMMARY of the calendar event
 * @returns {{key: string, label: string, color: string}}
 */
export function wasteKind(summary) {
  const label = shortLabel(summary);
  const kind = KINDS.find((k) => k.re.test(label));
  return kind ? { key: kind.key, label, color: kind.color } : { key: otherKey(label), label, color: OTHER_COLOR };
}

/**
 * The text of an event that names its kind: the chosen field, the summary if the event has no such text.
 *
 * @param {{summary: string, description?: string, categories?: string, location?: string}} event
 * @param {string} [field]
 */
export function entryText(event, field = 'summary') {
  return String((field !== 'summary' && event[field]) || event.summary || '').trim();
}

/**
 * Prepares the user's assignment (cleaned `waste` section) for {@link classify}.
 *
 * @param {{field?: string, mapping?: {entry: string, kind: string, label?: string}[]}} [cfg]
 * @returns {{field: string, rules: Map<string, {kind: string, label?: string}>}}
 */
export function compileRules(cfg = {}) {
  return {
    field: WASTE_FIELDS.includes(cfg.field) ? cfg.field : 'summary',
    rules: new Map((cfg.mapping ?? []).map((rule) => [rule.entry, rule])),
  };
}

/**
 * Kind of a pickup under the user's assignment: the assigned kind (with its colour) and own name, the
 * recognised kind otherwise.
 *
 * @param {object} event pickup (see ics.js)
 * @param {ReturnType<typeof compileRules>} [compiled]
 * @returns {{text: string, key: string, label: string, color: string}|null} null for ignored entries
 */
export function classify(event, compiled = compileRules()) {
  const text = entryText(event, compiled.field);
  const rule = compiled.rules.get(text);
  if (rule?.kind === 'ignore') {
    return null;
  }
  const auto = wasteKind(text);
  const label = rule?.label || auto.label;
  const known = KINDS.find((kind) => kind.key === rule?.kind);
  if (known) {
    return { text, key: known.key, label, color: known.color };
  }
  if (rule?.kind === 'other') {
    return { text, key: otherKey(label), label, color: OTHER_COLOR };
  }
  return { text, ...auto, label };
}

/**
 * The distinct entries of a calendar per field, for the mapping in the settings: text, number of pickups
 * and the recognised kind, most frequent first. Fields no event has are empty.
 *
 * @param {object[]} events pickups (see ics.js)
 * @returns {Record<string, {text: string, count: number, auto: {key: string, label: string, color: string}}[]>}
 */
export function wasteEntries(events) {
  return Object.fromEntries(
    WASTE_FIELDS.map((field) => {
      const counts = new Map();
      for (const event of events) {
        if (field !== 'summary' && !event[field]) {
          continue;
        }
        const text = entryText(event, field);
        if (text) {
          counts.set(text, (counts.get(text) ?? 0) + 1);
        }
      }
      const entries = [...counts]
        .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
        .slice(0, MAX_ENTRIES)
        .map(([text, count]) => ({ text, count, auto: wasteKind(text) }));
      return [field, entries];
    }),
  );
}
