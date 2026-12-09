/**
 * Kinds of waste: the short label, a stable key and the bin colour of a pickup.
 *
 * The SUMMARY of a calendar event names the kind of waste in the words of the disposal company
 * ("Restmülltonne 2-wö.", "Biotonne Regelabfuhr", "Organic waste"). These names are user data and are
 * shown as they are (only shortened); the kind is recognised by keywords in German and English. The key
 * of a kind is stable, so the user can hide kinds in the settings (`waste.hidden`).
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
/** Unknown kinds are keyed by their label, cut to this length. */
const MAX_LABEL_KEY = 40;

/** Parts of a German pickup name that say nothing about the kind: rhythm, "regular collection", "or bag". */
const NOISE = [/\s*\(?\d+\s*-?\s*w(ö|oe)(ch)?\.?(entlich)?\)?/gi, /\s+regelabfuhr/gi, /\s+oder\s+-?\s*sack/gi];

/**
 * Short label of a pickup: "Restmülltonne 2-wö." -> "Restmülltonne",
 * "Wertstofftonne oder -sack 4-wö." -> "Wertstofftonne".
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
 * Kind of a pickup. `key` is stable for the "hidden" setting; unknown kinds are keyed by their label.
 * @param {unknown} summary SUMMARY of the calendar event
 * @returns {{key: string, label: string, color: string}}
 */
export function wasteKind(summary) {
  const label = shortLabel(summary);
  const kind = KINDS.find((k) => k.re.test(label));
  return kind
    ? { key: kind.key, label, color: kind.color }
    : { key: `x:${label.toLowerCase().slice(0, MAX_LABEL_KEY)}`, label, color: OTHER_COLOR };
}
