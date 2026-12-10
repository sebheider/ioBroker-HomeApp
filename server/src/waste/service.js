/**
 * The waste service: downloads and caches the calendar or reads an uploaded one, evaluates the hints and
 * checks new addresses and files.
 *
 * Data flow: app/apply-config.js calls {@link WasteService#configure} with the `waste` section whenever
 * the configuration is applied. With an address as source the service downloads the calendar (every six
 * hours, sooner after a failure) and keeps the pickups in `<data folder>/waste.json` so the hints keep
 * working while the internet is down. With a file as source it reads the uploaded calendar
 * (`waste-import.json`) and parses it again every six hours, so repeating events keep reaching ahead.
 * The hints are re-evaluated every 30 seconds (they depend on the time of day). On every change
 * it emits `change`; app/events.js then pushes {@link WasteService#data} to the browsers and the
 * notification fan-out adds {@link WasteService#hints} to the alerts. routes/household.js serves the same
 * data over HTTP, uses {@link previewWaste} to check an address before it is saved and
 * {@link WasteService#importFile} to take an uploaded file.
 *
 * One source at a time: an upload is stored as pending and replaces every pickup once the settings are saved
 * with it; switching the source to an address deletes the imported calendar, switching to a file forgets the
 * downloaded one.
 */
import fs from 'node:fs';
import path from 'node:path';
import { EventEmitter } from 'node:events';
import { LocalizedError, errorText } from '../i18n/index.js';
import { writeFileAtomic } from '../util/fs.js';
import * as timers from '../util/timers.js';
import { importedFile, sanitizeWaste } from './config.js';
import { dayKey } from './dates.js';
import { demoWasteEvents } from './demo.js';
import { groupByDay, wasteHints } from './hints.js';
import { fetchIcs, parseIcs } from './ics.js';
import { classify, compileRules, wasteEntries } from './kinds.js';

/** Regular re-download of the calendar. */
const REFRESH_MS = 6 * 3600 * 1000;
/** Retry after a failed download. */
const RETRY_MS = 15 * 60 * 1000;
/** Hint re-evaluation interval (hints depend on the time of day, not only on the data). */
const TICK_MS = 30 * 1000;
/** Shortest delay of a scheduled download, so a bogus delay cannot spin. */
const MIN_SCHEDULE_MS = 1000;
/** Name of the cache file in the data folder. */
const CACHE_FILE = 'waste.json';
/** The uploaded calendar the saved settings use, and an upload the settings were not saved with yet. */
const IMPORT_FILE = 'waste-import.json';
const PENDING_FILE = 'waste-import.pending.json';
/** Longest calendar file accepted (characters); the request body limit of the API is 1 MB. */
export const MAX_IMPORT_LENGTH = 900_000;
/** Name of an upload without a usable file name. */
const DEFAULT_FILE_NAME = 'calendar.ics';
/** Upcoming pickup days sent to the browser. */
const UPCOMING_DAYS = 12;
/** Upcoming pickup days that may cause a hint (today and tomorrow, plus one for safety). */
const HINT_DAYS = 3;
/** Next pickup days shown by the address check of the settings page. */
const PREVIEW_DAYS = 5;
/** A tested address is kept this long, so changing the assignment does not download it again (ms). */
const PREVIEW_TTL_MS = 15 * 60 * 1000;

/**
 * Downloads and parses a calendar.
 *
 * @param {string} url
 * @param {typeof fetch} [fetchImpl]
 * @returns {Promise<{date: string, summary: string}[]>}
 * @throws {LocalizedError} `waste.calendarUnreachable` with the reason of the failure
 */
async function loadCalendar(url, fetchImpl) {
  try {
    return parseIcs(await fetchIcs(url, fetchImpl));
  } catch (err) {
    throw new LocalizedError('waste.calendarUnreachable', { error: errorText(err) }, { cause: err });
  }
}

/**
 * Checks an address for the settings page: number of dates, kinds of waste and the next pickups.
 *
 * @param {string} url http(s) or webcal address
 * @param {{fetchImpl?: typeof fetch, now?: Date, assignment?: object}} [opts] `assignment`: `{field, mapping}`
 * @returns {Promise<{url: string, count: number, upcoming: number, last: string|null, kinds: object[], next: object[], entries: object}>}
 * @throws {LocalizedError} for an unusable address or a calendar that cannot be loaded
 */
export async function previewWaste(url, { fetchImpl, now = new Date(), assignment } = {}) {
  const clean = sanitizeWaste({ url }).url;
  if (!clean) {
    throw new LocalizedError('waste.invalidAddress', {}, { status: 400 });
  }
  return { url: clean, ...summarize(await loadCalendar(clean, fetchImpl), now, assignment) };
}

/**
 * What the settings page shows of a calendar before it is used: number of dates, kinds and next pickups
 * under the given assignment, and the entries of every field to assign.
 *
 * @param {object[]} events pickups (see ics.js)
 * @param {Date} now
 * @param {{field?: string, mapping?: unknown}} [assignment] the (unsaved) choice of the settings page
 */
function summarize(events, now, assignment = {}) {
  const compiled = compileRules(sanitizeWaste(assignment));
  const today = dayKey(now);
  const future = events.filter((e) => e.date >= today);
  const kinds = new Map();
  for (const event of events) {
    const kind = classify(event, compiled);
    if (kind && !kinds.has(kind.key)) {
      kinds.set(kind.key, { summary: kind.text, key: kind.key, label: kind.label, color: kind.color });
    }
  }
  return {
    count: events.length,
    upcoming: future.length,
    last: events.at(-1)?.date ?? null,
    kinds: [...kinds.values()],
    next: groupByDay(future, [], compiled).slice(0, PREVIEW_DAYS),
    entries: wasteEntries(events),
  };
}

/**
 * Checks and parses an uploaded calendar file.
 *
 * @param {unknown} content the text of the file
 * @returns {{date: string, summary: string}[]}
 * @throws {LocalizedError} (status 400) for a file that is too large, no calendar or without pickups
 */
function parseUpload(content) {
  const text = typeof content === 'string' ? content : '';
  if (text.length > MAX_IMPORT_LENGTH) {
    throw new LocalizedError('waste.fileTooLarge', { size: Math.round(MAX_IMPORT_LENGTH / 1000) }, { status: 400 });
  }
  if (!/BEGIN:VCALENDAR/i.test(text)) {
    throw new LocalizedError('waste.notICalendar', {}, { status: 400 });
  }
  const events = parseIcs(text);
  if (!events.length) {
    throw new LocalizedError('waste.noDatesInFile', {}, { status: 400 });
  }
  return events;
}

/**
 * Fetches, caches and evaluates the waste calendar; emits `change` when the hints, the dates or the
 * error change.
 */
export class WasteService extends EventEmitter {
  /**
   * @param {object} [opts]
   * @param {string|null} [opts.dataDir] folder of the cache file (none: no cache)
   * @param {typeof fetch} [opts.fetchImpl]
   * @param {() => Date} [opts.now] clock (tests)
   */
  constructor({ dataDir = null, fetchImpl = (...a) => fetch(...a), now = () => new Date() } = {}) {
    super();
    this.file = dataDir ? path.join(dataDir, CACHE_FILE) : null;
    this.fetchImpl = fetchImpl;
    this.now = now;
    this.cfg = sanitizeWaste();
    this.demo = false;
    /** Pickups of the last successful download and its address. */
    this.events = [];
    this.url = '';
    this.fetchedAt = null;
    /** Pickups of the uploaded calendar the settings use (file as source). */
    this.fileEvents = [];
    /** Stored uploads without a data folder (tests): file name → content. */
    this.memory = new Map();
    /** The user's assignment of calendar entries to kinds, prepared for classify(). */
    this.compiled = compileRules(this.cfg);
    /** @type {{url: string, events: object[], at: number}|null} the last tested address */
    this.previewCache = null;
    /** @type {import('../i18n/index.js').I18nText|null} why the last download failed */
    this.error = null;
    /** Pending download (single timer) and the hint re-evaluation interval. */
    this.timer = null;
    this.tick = null;
    /** Signature of the last emitted state (see {@link update}). */
    this.signature = '';
    this.stopped = false;
    /** @type {{url: string, promise: Promise<void>}|null} download currently in flight */
    this.inflight = null;
    this.loadCache();
  }

  /** Restores the pickups of the last download from the cache file (missing or broken: start empty). */
  loadCache() {
    try {
      const cache = this.file ? JSON.parse(fs.readFileSync(this.file, 'utf8')) : null;
      if (cache && Array.isArray(cache.events)) {
        Object.assign(this, { events: cache.events, url: cache.url || '', fetchedAt: cache.fetchedAt || null });
      }
    } catch {
      /* no cache yet */
    }
  }

  /**
   * Applies the configuration; downloads the calendar if the address changed or the cache is old.
   *
   * @param {unknown} cfg the `waste` section
   * @param {{demo?: boolean}} [opts] `demo`: show the sample calendar while no own address is set
   */
  configure(cfg, { demo = false } = {}) {
    this.stopped = false;
    const previousSource = this.cfg.source;
    this.cfg = sanitizeWaste(cfg);
    this.compiled = compileRules(this.cfg);
    this.demo = demo;
    this.clearTimers();
    this.error = null;
    if (previousSource !== this.cfg.source) {
      this.switchSource();
    }
    if (this.fromFile) {
      this.loadImport();
    }
    if (this.active) {
      this.tick = timers.setInterval(() => this.update(), TICK_MS);
      timers.unref(this.tick);
      if (this.fromFile) {
        this.schedule(REFRESH_MS);
      } else if (!this.useDemo) {
        const age = Date.now() - this.fetchedAt;
        const fresh = this.url === this.cfg.url && this.fetchedAt && age < REFRESH_MS;
        if (fresh) {
          this.schedule(REFRESH_MS - age);
        } else {
          this.refresh();
        }
      }
    }
    this.update(true);
  }

  /** True if the pickups come from an uploaded file instead of an address. */
  get fromFile() {
    return this.cfg.source === 'file';
  }

  /** True if the settings name a calendar of their own (an address, or an uploaded file). */
  get hasCalendar() {
    return this.fromFile ? Boolean(this.cfg.file) : Boolean(this.cfg.url);
  }

  /** True while hints are produced (enabled with a calendar of its own, or the demo calendar). */
  get active() {
    return this.cfg.enabled && (this.hasCalendar || this.demo);
  }

  /** The demo mode shows a sample calendar as long as no calendar of its own is set. */
  get useDemo() {
    return this.demo && !this.hasCalendar;
  }

  /**
   * A new source replaces every pickup of the old one: switching to the address deletes the uploaded
   * calendar (and an upload not saved yet), switching to a file forgets the downloaded dates.
   */
  switchSource() {
    if (this.fromFile) {
      Object.assign(this, { events: [], url: '', fetchedAt: null });
      this.save();
    } else {
      this.fileEvents = [];
      this.removeStored(IMPORT_FILE);
      this.removeStored(PENDING_FILE);
    }
  }

  /**
   * Takes an uploaded calendar file: checks it and stores it as pending. It replaces the previous calendar
   * once the settings are saved with the returned `file` (see {@link loadImport}); another upload before
   * that replaces the pending one.
   *
   * @param {{name?: unknown, content?: unknown}} upload file name and text
   * @returns {{file: {name: string, importedAt: number}, count: number, upcoming: number, last: string|null, kinds: object[], next: object[]}}
   * @throws {LocalizedError} (status 400) for an unusable file
   */
  importFile({ name, content } = {}) {
    const events = parseUpload(content);
    // the time of the upload identifies the file; it must differ from the one in use
    const importedAt = Math.max(Date.now(), (this.cfg.file?.importedAt ?? 0) + 1);
    const file = importedFile({ name: String(name ?? '').trim() || DEFAULT_FILE_NAME, importedAt });
    this.writeStored(PENDING_FILE, { ...file, text: content });
    return { file, ...summarize(events, this.now()) };
  }

  /**
   * Reads the uploaded calendar the settings name (`cfg.file`): a matching pending upload becomes the
   * calendar in use (replacing the previous one), otherwise the stored calendar is used if it matches.
   * A missing file is reported as error; the hints then stay empty until a file is uploaded again.
   */
  loadImport() {
    const wanted = this.cfg.file?.importedAt;
    this.fileEvents = [];
    if (!wanted) {
      return;
    }
    const pending = this.readStored(PENDING_FILE);
    if (pending?.importedAt === wanted) {
      this.writeStored(IMPORT_FILE, pending);
      this.removeStored(PENDING_FILE);
    }
    const stored = this.readStored(IMPORT_FILE);
    if (stored?.importedAt === wanted && typeof stored.text === 'string') {
      this.fileEvents = parseIcs(stored.text);
      this.error = null;
    } else {
      this.error = errorText(new LocalizedError('waste.importMissing'));
    }
  }

  /**
   * The settings page's view of a calendar under its unsaved assignment (see {@link summarize}): the address
   * (the calendar in use or a tested one is not downloaded again unless `fresh`) or an uploaded file
   * (pending or in use).
   *
   * @param {{source?: string, url?: unknown, file?: unknown, field?: unknown, mapping?: unknown, fresh?: boolean}} [request]
   * @throws {LocalizedError} for an unusable address, a calendar that cannot be loaded or a missing file
   */
  async preview({ source, url, file, field, mapping, fresh = false } = {}) {
    const assignment = { field, mapping };
    if (source === 'file') {
      const wanted = importedFile(file)?.importedAt;
      const stored = [PENDING_FILE, IMPORT_FILE].map((name) => this.readStored(name)).find((item) => wanted && item?.importedAt === wanted);
      if (typeof stored?.text !== 'string') {
        throw new LocalizedError('waste.importMissing', {}, { status: 404 });
      }
      return { file: importedFile(stored), ...summarize(parseIcs(stored.text), this.now(), assignment) };
    }
    const clean = sanitizeWaste({ url }).url;
    if (!clean) {
      throw new LocalizedError('waste.invalidAddress', {}, { status: 400 });
    }
    let events;
    if (!fresh && clean === this.url && this.fetchedAt) {
      events = this.events;
    } else if (!fresh && this.previewCache?.url === clean && Date.now() - this.previewCache.at < PREVIEW_TTL_MS) {
      events = this.previewCache.events;
    } else {
      events = await loadCalendar(clean, this.fetchImpl);
      this.previewCache = { url: clean, events, at: Date.now() };
    }
    return { url: clean, ...summarize(events, this.now(), assignment) };
  }

  /**
   * A stored upload (null if missing or unreadable).
   *
   * @param {string} name file name in the data folder (e.g. the pending or the imported calendar)
   */
  readStored(name) {
    if (!this.file) {
      return this.memory.get(name) ?? null;
    }
    try {
      return JSON.parse(fs.readFileSync(path.join(path.dirname(this.file), name), 'utf8'));
    } catch {
      return null;
    }
  }

  /**
   * Stores an upload in the data folder (in memory without one).
   *
   * @param {string} name file name in the data folder
   * @param {{name: string, importedAt: number, text: unknown}} value uploaded calendar with its file info
   */
  writeStored(name, value) {
    if (!this.file) {
      return void this.memory.set(name, value);
    }
    writeFileAtomic(path.join(path.dirname(this.file), name), JSON.stringify(value));
  }

  /**
   * Deletes a stored upload; a missing file is fine.
   *
   * @param {string} name file name in the data folder
   */
  removeStored(name) {
    if (!this.file) {
      return void this.memory.delete(name);
    }
    try {
      fs.rmSync(path.join(path.dirname(this.file), name), { force: true });
    } catch (err) {
      console.warn(`[waste] ${name} not deleted: ${err.message}`);
    }
  }

  /**
   * (Re)arms the single download timer.
   *
   * @param {number} ms delay until the next download (at least MIN_SCHEDULE_MS)
   */
  schedule(ms) {
    timers.clearTimeout(this.timer);
    this.timer = timers.setTimeout(() => this.refresh(), Math.max(MIN_SCHEDULE_MS, ms));
    timers.unref(this.timer);
  }

  /**
   * Downloads and parses the calendar now. Concurrent calls for the same address share one
   * download (e.g. a reconfigure while the first fetch is still running). A failure is not thrown but
   * stored as {@link WasteService#error}.
   *
   * @returns {Promise<void>}
   */
  refresh() {
    if (this.fromFile) {
      // nothing to download: parse the uploaded calendar again (repeating events move on with the date)
      this.loadImport();
      if (!this.stopped && this.active) {
        this.schedule(REFRESH_MS);
      }
      this.update(true);
      return Promise.resolve();
    }
    const url = this.cfg.url;
    if (!url) {
      return Promise.resolve();
    }
    if (this.inflight?.url === url) {
      return this.inflight.promise;
    }
    const promise = this.download(url).finally(() => {
      if (this.inflight?.promise === promise) {
        this.inflight = null;
      }
    });
    this.inflight = { url, promise };
    return promise;
  }

  /**
   * One download of `url`; results are dropped if the address changed meanwhile.
   *
   * @param {string} url calendar address of the configuration
   */
  async download(url) {
    let next;
    try {
      const events = await loadCalendar(url, this.fetchImpl);
      if (url !== this.cfg.url) {
        return;
      }
      Object.assign(this, { events, url, fetchedAt: Date.now(), error: null });
      this.save();
      next = REFRESH_MS;
    } catch (err) {
      if (url !== this.cfg.url) {
        return;
      }
      this.error = errorText(err);
      console.warn(`[waste] ${err.message}`);
      next = RETRY_MS;
    }
    // Only re-arm while the service still runs: a download finishing after stop() or after the
    // calendar was disabled must not resurrect the timer.
    if (!this.stopped && this.active && !this.useDemo) {
      this.schedule(next);
    }
    this.update(true);
  }

  /** Writes the downloaded pickups to the cache file (survives restarts, avoids refetching). */
  save() {
    if (!this.file) {
      return;
    }
    try {
      writeFileAtomic(this.file, JSON.stringify({ url: this.url, fetchedAt: this.fetchedAt, events: this.events }));
    } catch (err) {
      console.warn(`[waste] Cache not saved: ${err.message}`);
    }
  }

  /** Pickups of the active calendar (only those of the configured address or file). */
  currentEvents() {
    if (!this.active) {
      return [];
    }
    if (this.useDemo) {
      return demoWasteEvents(this.now());
    }
    if (this.fromFile) {
      return this.fileEvents;
    }
    return this.url === this.cfg.url ? this.events : [];
  }

  /**
   * Upcoming pickup days (today included) without the hidden kinds.
   *
   * @param {number} [limit]
   */
  upcoming(limit = UPCOMING_DAYS) {
    const today = dayKey(this.now());
    return groupByDay(
      this.currentEvents().filter((e) => e.date >= today),
      this.cfg.hidden,
      this.compiled,
    ).slice(0, limit);
  }

  /**
   * Every kind of waste in the calendar (for the "hidden" setting), with its number of future dates.
   *
   * @returns {{key: string, label: string, color: string, summary: string, upcoming: number}[]}
   */
  kinds() {
    const today = dayKey(this.now());
    const kinds = new Map();
    for (const e of this.currentEvents()) {
      const classified = classify(e, this.compiled);
      if (!classified) {
        continue;
      }
      const { text, ...kind } = classified;
      const entry = kinds.get(kind.key) ?? { ...kind, summary: text, upcoming: 0 };
      if (e.date >= today) {
        entry.upcoming++;
      }
      kinds.set(kind.key, entry);
    }
    return [...kinds.values()];
  }

  /** Active hints in the shape of the alerts (see hints.js). */
  hints() {
    if (!this.active) {
      return [];
    }
    return wasteHints(this.upcoming(HINT_DAYS), this.cfg, this.now());
  }

  /**
   * Data for the browser (widget, chip, settings).
   *
   * @returns {{enabled: boolean, demo: boolean, source: string, file: object|null, error: object|null,
   *   fetchedAt: number|null, last: string|null, upcoming: object[]}}
   *   `error` is a localized text, `last` the last day of the calendar (yearly calendars must be renewed);
   *   with a file as source `fetchedAt` is the time of its upload
   */
  data() {
    const fileTime = this.fileEvents.length ? (this.cfg.file?.importedAt ?? null) : null;
    return {
      enabled: this.active,
      demo: this.useDemo,
      source: this.cfg.source,
      file: this.fromFile ? this.cfg.file : null,
      error: this.error,
      fetchedAt: this.useDemo ? Date.now() : this.fromFile ? fileTime : this.fetchedAt,
      last: this.currentEvents().at(-1)?.date ?? null,
      upcoming: this.upcoming(),
    };
  }

  /**
   * Re-evaluates the hints; emits `change` if hints, dates, error or the active state differ from the
   * last call.
   *
   * @param {boolean} [force] emit in any case
   */
  update(force = false) {
    const signature = JSON.stringify([
      this.hints().map((h) => `${h.id}:${h.since}`),
      this.upcoming().map((d) => d.date + d.items.map((i) => i.key)),
      this.error,
      this.active,
    ]);
    if (!force && signature === this.signature) {
      return;
    }
    this.signature = signature;
    this.emit('change');
  }

  /** Clears the download timer and the hint interval. */
  clearTimers() {
    timers.clearTimeout(this.timer);
    timers.clearInterval(this.tick);
    this.timer = null;
    this.tick = null;
  }

  /** Stops all timers; in-flight downloads finish but no longer schedule anything. */
  stop() {
    this.stopped = true;
    this.clearTimers();
  }
}
