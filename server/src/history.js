/**
 * Time series of the numeric datapoints, for the charts of the app.
 *
 * ioBroker only delivers current values, so the app records every numeric state once per minute and keeps
 * the last 48 hours in memory; it works without any history adapter in ioBroker. The series are persisted
 * every five minutes (and on shutdown) to `<DATA_DIR>/history.json`, so a restart keeps them.
 *
 * File format (also the in-memory format of {@link History#data}): `{ "<state id>": [[timestamp, value], …] }`,
 * oldest point first, timestamps in ms, values rounded to two decimals.
 *
 * The runtime (app/runtime.js) starts the sampling with the states of the active source and of the wall
 * displays; `GET /api/history` (routes/core.js) reads them with {@link History#query}.
 */
import fs from 'node:fs';
import path from 'node:path';
import { DATA_DIR } from './config/paths.js';
import { writeFileAtomic } from './util/fs.js';
import { round } from './util/number.js';
import * as timers from './util/timers.js';

const FILE = path.join(DATA_DIR, 'history.json');
const HOUR_MS = 3600 * 1000;
/** Retention of the series. */
const HISTORY_HOURS = 48;
const KEEP_MS = HISTORY_HOURS * HOUR_MS;
/** One sample per state and minute. */
const SAMPLE_MS = 60 * 1000;
/** The series are written to disk at most this often. */
const FLUSH_MS = 5 * 60 * 1000;
/** Decimals of a stored value. */
const DIGITS = 2;

/**
 * True for a `[timestamp, value]` pair of finite numbers.
 *
 * @param {unknown} p entry of a persisted series
 */
const isPoint = (p) => Array.isArray(p) && Number.isFinite(p[0]) && Number.isFinite(p[1]);

/**
 * Reads the persisted series; a missing or broken file (or entries that are no series) start empty instead
 * of breaking the sampling later on.
 *
 * @returns {Record<string, [number, number][]>}
 */
function loadSeries() {
  let parsed;
  try {
    parsed = JSON.parse(fs.readFileSync(FILE, 'utf8'));
  } catch {
    return {}; // first start
  }
  const data = {};
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return data;
  }
  for (const [id, series] of Object.entries(parsed)) {
    if (!Array.isArray(series)) {
      continue;
    }
    const points = series.filter(isPoint);
    if (points.length) {
      data[id] = points;
    }
  }
  return data;
}

/**
 * Reduces a series to at most `maxPoints` equal-width time buckets between `from` and `to`; each bucket is
 * represented by its last timestamp and the mean of its values.
 *
 * @param {[number, number][]} points oldest first, all within [from, to]
 * @param {number} from start of the time range (ms)
 * @param {number} to end of the time range (ms)
 * @param {number} maxPoints maximum number of buckets
 * @returns {[number, number][]}
 */
function downsample(points, from, to, maxPoints) {
  const width = (to - from) / maxPoints;
  const buckets = new Map();
  for (const [t, v] of points) {
    const index = Math.floor((t - from) / width);
    const bucket = buckets.get(index) ?? { t: 0, sum: 0, n: 0 };
    bucket.t = t;
    bucket.sum += v;
    bucket.n++;
    buckets.set(index, bucket);
  }
  return [...buckets.values()].map((b) => [b.t, round(b.sum / b.n, DIGITS)]);
}

/**
 * In-process time series store for numeric states (minute resolution, {@link HISTORY_HOURS} hours).
 * `data` maps a state id to `[timestamp, value][]`, oldest first.
 */
export class History {
  /** Loads the persisted series; sampling starts with {@link History#start}. */
  constructor() {
    this.data = loadSeries();
    this.timer = null;
    this.flushTimer = null;
    this.dirty = false;
  }

  /**
   * Starts sampling (every minute) and persisting (every five minutes).
   *
   * @param {() => Iterable<[string, {val: unknown}]>} getStates the current states to record
   */
  start(getStates) {
    // a second start must not leave the timers of the first one running
    timers.clearInterval(this.timer);
    timers.clearInterval(this.flushTimer);
    this.getStates = getStates;
    this.timer = timers.setInterval(() => this.sample(), SAMPLE_MS);
    this.flushTimer = timers.setInterval(() => this.flush(), FLUSH_MS);
  }

  /**
   * Appends the current value of every numeric state and drops samples older than the retention – also of
   * the series that are no longer sampled (datapoint removed from the configuration), which disappear once empty.
   */
  sample() {
    const now = Date.now();
    for (const [id, state] of this.getStates()) {
      if (typeof state.val === 'number' && Number.isFinite(state.val)) {
        (this.data[id] ??= []).push([now, round(state.val, DIGITS)]);
      }
    }
    const cut = now - KEEP_MS;
    for (const [id, series] of Object.entries(this.data)) {
      // oldest first: everything before the first point to keep goes
      const keep = series.findIndex((p) => p[0] >= cut);
      if (keep === -1) {
        delete this.data[id];
      } else if (keep > 0) {
        series.splice(0, keep);
      }
    }
    this.dirty = true;
  }

  /**
   * The series of the given ids for the last `hours`.
   *
   * @param {string[]} ids
   * @param {number} [hours]
   * @param {number} [maxPoints] longer series are reduced to this many averaged points
   * @returns {Record<string, [number, number][]>} an entry per id (empty without data)
   */
  query(ids, hours = 24, maxPoints = 240) {
    const now = Date.now();
    const from = now - hours * HOUR_MS;
    const out = {};
    for (const id of ids) {
      const points = (this.data[id] || []).filter((p) => p[0] >= from);
      out[id] = points.length <= maxPoints ? points : downsample(points, from, now, maxPoints);
    }
    return out;
  }

  /** Persists the series atomically (temp file + rename) if something changed since the last flush. */
  flush() {
    if (!this.dirty) {
      return;
    }
    try {
      writeFileAtomic(FILE, JSON.stringify(this.data));
      this.dirty = false;
    } catch (err) {
      console.error(`History could not be saved: ${err.message}`);
    }
  }

  /** Stops sampling and writes the pending data (called on shutdown). */
  stop() {
    timers.clearInterval(this.timer);
    timers.clearInterval(this.flushTimer);
    this.flush();
  }
}
