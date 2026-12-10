/**
 * Waste collection calendar.
 *
 * Reads the pickup dates from an iCalendar (ICS) address, e.g. the "subscribe to calendar" export of the
 * local waste disposal company, or from an uploaded ICS file. Every event is one pickup; its SUMMARY (or the
 * field the user chose) names the kind of waste ("Restmülltonne 2-wö.", "Biotonne Regelabfuhr", …) and is
 * shown as it is (user data, not translated). The user can assign every entry to a kind, give it an own
 * name or ignore it (`field`, `mapping`).
 *
 * The calendar is downloaded every six hours and cached in the data folder (`waste.json`), so the hints
 * keep working while the internet is down. From the configured time on the evening before a pickup
 * ("Collected tomorrow: …") until the configured time of the pickup day ("Collected today: …") the
 * service publishes a hint in the shape of the user-defined alerts; its texts are localized per receiver.
 *
 * Config section `waste`:
 *   { enabled, source: 'url'|'file', url, file: {name, importedAt}|null,
 *     field: 'summary'|'description'|'categories'|'location', mapping: [{entry, kind, label}],
 *     remindFrom: 'HH:MM' (day before), remindUntil: 'HH:MM' (pickup day),
 *     severity: 'warning'|'info', hidden: [kind keys that never cause a hint] }
 * Times are the local time of the server (the ioBroker host).
 *
 * Modules (this file only re-exports their public API):
 *   waste/dates.js    calendar days 'YYYY-MM-DD'
 *   waste/kinds.js    kinds of waste (label, key, colour) and the user's assignment of calendar entries
 *   waste/ics.js      download and parse the iCalendar
 *   waste/config.js   `waste` section of the configuration
 *   waste/hints.js    pickups per day and the reminder hints
 *   waste/demo.js     sample calendar of the demo mode
 *   waste/service.js  WasteService: fetch, cache, hints; address check
 */
export { dayKey } from './waste/dates.js';
export { ASSIGNABLE_KINDS, WASTE_FIELDS, classify, compileRules, shortLabel, wasteEntries, wasteKind } from './waste/kinds.js';
export { fetchIcs, parseIcs } from './waste/ics.js';
export { WASTE_SEVERITIES, sanitizeWaste } from './waste/config.js';
export { groupByDay, wasteHints } from './waste/hints.js';
export { demoWasteEvents } from './waste/demo.js';
export { WasteService, previewWaste } from './waste/service.js';
