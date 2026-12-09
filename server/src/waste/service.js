/**
 * The waste service: downloads and caches the calendar, evaluates the hints and checks new addresses.
 *
 * Data flow: app/apply-config.js calls {@link WasteService#configure} with the `waste` section whenever
 * the configuration is applied. The service downloads the calendar (every six hours, sooner after a
 * failure), keeps the pickups in `<data folder>/waste.json` so the hints keep working while the internet
 * is down, and re-evaluates the hints every 30 seconds (they depend on the time of day). On every change
 * it emits `change`; app/events.js then pushes {@link WasteService#data} to the browsers and the
 * notification fan-out adds {@link WasteService#hints} to the alerts. routes/household.js serves the same
 * data over HTTP and uses {@link previewWaste} to check an address before it is saved.
 */
import fs from 'node:fs';
import path from 'node:path';
import { EventEmitter } from 'node:events';
import { LocalizedError, errorText } from '../i18n/index.js';
import { writeFileAtomic } from '../util/fs.js';
import { sanitizeWaste } from './config.js';
import { dayKey } from './dates.js';
import { demoWasteEvents } from './demo.js';
import { groupByDay, wasteHints } from './hints.js';
import { fetchIcs, parseIcs } from './ics.js';
import { wasteKind } from './kinds.js';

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
/** Upcoming pickup days sent to the browser. */
const UPCOMING_DAYS = 12;
/** Upcoming pickup days that may cause a hint (today and tomorrow, plus one for safety). */
const HINT_DAYS = 3;
/** Next pickup days shown by the address check of the settings page. */
const PREVIEW_DAYS = 5;

/**
 * Downloads and parses a calendar.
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
 * @param {string} url http(s) or webcal address
 * @param {{fetchImpl?: typeof fetch, now?: Date}} [opts]
 * @returns {Promise<{url: string, count: number, upcoming: number, last: string|null, kinds: object[], next: object[]}>}
 * @throws {LocalizedError} for an unusable address or a calendar that cannot be loaded
 */
export async function previewWaste(url, { fetchImpl, now = new Date() } = {}) {
  const clean = sanitizeWaste({ url }).url;
  if (!clean) throw new LocalizedError('waste.invalidAddress');
  const events = await loadCalendar(clean, fetchImpl);
  const today = dayKey(now);
  const future = events.filter((e) => e.date >= today);
  const kinds = [...new Map(events.map((e) => wasteKind(e.summary)).map((k) => [k.key, k])).values()];
  return {
    url: clean,
    count: events.length,
    upcoming: future.length,
    last: events.at(-1)?.date ?? null,
    kinds,
    next: groupByDay(future).slice(0, PREVIEW_DAYS),
  };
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
      if (cache && Array.isArray(cache.events))
        Object.assign(this, { events: cache.events, url: cache.url || '', fetchedAt: cache.fetchedAt || null });
    } catch {
      /* no cache yet */
    }
  }

  /**
   * Applies the configuration; downloads the calendar if the address changed or the cache is old.
   * @param {unknown} cfg the `waste` section
   * @param {{demo?: boolean}} [opts] `demo`: show the sample calendar while no own address is set
   */
  configure(cfg, { demo = false } = {}) {
    this.stopped = false;
    this.cfg = sanitizeWaste(cfg);
    this.demo = demo;
    this.clearTimers();
    this.error = null;
    if (this.active) {
      this.tick = setInterval(() => this.update(), TICK_MS);
      this.tick.unref?.();
      if (!this.useDemo) {
        const age = Date.now() - this.fetchedAt;
        const fresh = this.url === this.cfg.url && this.fetchedAt && age < REFRESH_MS;
        if (fresh) this.schedule(REFRESH_MS - age);
        else this.refresh();
      }
    }
    this.update(true);
  }

  /** True while hints are produced (enabled with an address, or the demo calendar). */
  get active() {
    return this.cfg.enabled && Boolean(this.cfg.url || this.demo);
  }

  /** The demo mode shows a sample calendar as long as no own address is set. */
  get useDemo() {
    return this.demo && !this.cfg.url;
  }

  /** (Re)arms the single download timer. */
  schedule(ms) {
    clearTimeout(this.timer);
    this.timer = setTimeout(() => this.refresh(), Math.max(MIN_SCHEDULE_MS, ms));
    this.timer.unref?.();
  }

  /**
   * Downloads and parses the calendar now. Concurrent calls for the same address share one
   * download (e.g. a reconfigure while the first fetch is still running). A failure is not thrown but
   * stored as {@link WasteService#error}.
   * @returns {Promise<void>}
   */
  refresh() {
    const url = this.cfg.url;
    if (!url) return Promise.resolve();
    if (this.inflight?.url === url) return this.inflight.promise;
    const promise = this.download(url).finally(() => {
      if (this.inflight?.promise === promise) this.inflight = null;
    });
    this.inflight = { url, promise };
    return promise;
  }

  /** One download of `url`; results are dropped if the address changed meanwhile. */
  async download(url) {
    let next;
    try {
      const events = await loadCalendar(url, this.fetchImpl);
      if (url !== this.cfg.url) return;
      Object.assign(this, { events, url, fetchedAt: Date.now(), error: null });
      this.save();
      next = REFRESH_MS;
    } catch (err) {
      if (url !== this.cfg.url) return;
      this.error = errorText(err);
      console.warn(`[waste] ${err.message}`);
      next = RETRY_MS;
    }
    // Only re-arm while the service still runs: a download finishing after stop() or after the
    // calendar was disabled must not resurrect the timer.
    if (!this.stopped && this.active && !this.useDemo) this.schedule(next);
    this.update(true);
  }

  /** Writes the downloaded pickups to the cache file (survives restarts, avoids refetching). */
  save() {
    if (!this.file) return;
    try {
      writeFileAtomic(this.file, JSON.stringify({ url: this.url, fetchedAt: this.fetchedAt, events: this.events }));
    } catch (err) {
      console.warn(`[waste] Cache not saved: ${err.message}`);
    }
  }

  /** Pickups of the active calendar (only those downloaded from the configured address). */
  currentEvents() {
    if (!this.active) return [];
    if (this.useDemo) return demoWasteEvents(this.now());
    return this.url === this.cfg.url ? this.events : [];
  }

  /**
   * Upcoming pickup days (today included) without the hidden kinds.
   * @param {number} [limit]
   */
  upcoming(limit = UPCOMING_DAYS) {
    const today = dayKey(this.now());
    return groupByDay(
      this.currentEvents().filter((e) => e.date >= today),
      this.cfg.hidden,
    ).slice(0, limit);
  }

  /**
   * Every kind of waste in the calendar (for the "hidden" setting), with its number of future dates.
   * @returns {{key: string, label: string, color: string, summary: string, upcoming: number}[]}
   */
  kinds() {
    const today = dayKey(this.now());
    const kinds = new Map();
    for (const e of this.currentEvents()) {
      const kind = wasteKind(e.summary);
      const entry = kinds.get(kind.key) ?? { ...kind, summary: e.summary, upcoming: 0 };
      if (e.date >= today) entry.upcoming++;
      kinds.set(kind.key, entry);
    }
    return [...kinds.values()];
  }

  /** Active hints in the shape of the alerts (see hints.js). */
  hints() {
    if (!this.active) return [];
    return wasteHints(this.upcoming(HINT_DAYS), this.cfg, this.now());
  }

  /**
   * Data for the browser (widget, chip, settings).
   * @returns {{enabled: boolean, demo: boolean, error: object|null, fetchedAt: number|null, last: string|null, upcoming: object[]}}
   *   `error` is a localized text, `last` the last day of the calendar (yearly calendars must be renewed)
   */
  data() {
    return {
      enabled: this.active,
      demo: this.useDemo,
      error: this.error,
      fetchedAt: this.useDemo ? Date.now() : this.fetchedAt,
      last: this.currentEvents().at(-1)?.date ?? null,
      upcoming: this.upcoming(),
    };
  }

  /**
   * Re-evaluates the hints; emits `change` if hints, dates, error or the active state differ from the
   * last call.
   * @param {boolean} [force] emit in any case
   */
  update(force = false) {
    const signature = JSON.stringify([
      this.hints().map((h) => `${h.id}:${h.since}`),
      this.upcoming().map((d) => d.date + d.items.map((i) => i.key)),
      this.error,
      this.active,
    ]);
    if (!force && signature === this.signature) return;
    this.signature = signature;
    this.emit('change');
  }

  /** Clears the download timer and the hint interval. */
  clearTimers() {
    clearTimeout(this.timer);
    clearInterval(this.tick);
    this.timer = null;
    this.tick = null;
  }

  /** Stops all timers; in-flight downloads finish but no longer schedule anything. */
  stop() {
    this.stopped = true;
    this.clearTimers();
  }
}
