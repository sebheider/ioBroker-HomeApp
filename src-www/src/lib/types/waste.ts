/** Waste collection calendar. */

/** An uploaded calendar file: its name and the time of the upload, which identifies it on the server. */
export interface WasteFile {
  name: string;
  importedAt: number;
}

/** Event fields that may name the kind of waste (see server waste/kinds.js). */
export type WasteField = 'summary' | 'description' | 'categories' | 'location';

/** Kinds a calendar entry can be assigned to; `auto` keeps the recognised kind (only an own name). */
export type WasteKindChoice = 'auto' | 'rest' | 'bio' | 'paper' | 'yellow' | 'glass' | 'bulky' | 'hazard' | 'tree' | 'other' | 'ignore';

/** The user's assignment of one calendar entry: kind and own name. */
export interface WasteRule {
  entry: string;
  kind: WasteKindChoice;
  label?: string;
}

/** A distinct entry of a calendar field: its text, number of pickups and the recognised kind. */
export interface WasteEntry {
  text: string;
  count: number;
  auto: { key: string; label: string; color: string };
}

/** Waste collection calendar (see server waste.js). */
export interface WasteConfig {
  enabled: boolean;
  /** Where the pickups come from; missing with older servers (= address). */
  source?: 'url' | 'file';
  url: string;
  /** The uploaded file the calendar uses (source "file"). */
  file?: WasteFile | null;
  /** Event field that names the kind of waste (default: the title). */
  field?: WasteField;
  /** Assignment of the calendar's entries to kinds. */
  mapping?: WasteRule[];
  /** "HH:MM" on the evening before a pickup. */
  remindFrom: string;
  /** "HH:MM" on the pickup day. */
  remindUntil: string;
  severity: 'warning' | 'info';
  /** Kind keys without hints. */
  hidden: string[];
}

/** One kind of waste of a pickup. */
export interface WasteItem {
  summary: string;
  key: string;
  label: string;
  color: string;
}

/** A pickup day. */
export interface WasteDay {
  date: string;
  items: WasteItem[];
}

/** Upcoming pickups as pushed by the server. */
export interface WasteData {
  enabled: boolean;
  demo: boolean;
  source?: 'url' | 'file';
  file?: WasteFile | null;
  error: string | null;
  fetchedAt: number | null;
  /** Last date of the calendar ('YYYY-MM-DD'). */
  last: string | null;
  upcoming: WasteDay[];
  /** Only from GET /api/waste. */
  kinds?: (WasteItem & { upcoming: number })[];
}
