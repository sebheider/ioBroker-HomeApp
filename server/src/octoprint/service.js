/**
 * The printer service: runs the configured printer source, polls it and publishes the printer state.
 *
 * Sources (all offer `read`, `temps`, `snapshot`, `openStream` and `close`; Bambu Lab additionally
 * `command`, `describe` and `reconfigure`, plus `pollMs` / `offlineMs` for its own poll rhythm):
 *   - OctoPrintSource (source.js)       OctoPrint REST API
 *   - BambuSource (bambu/source.js)     Bambu Lab printer in LAN mode (MQTT)
 *   - DemoPrinterSource (demo.js)       simulated printer of the demo mode
 *
 * Data flow: app/apply-config.js calls {@link PrinterService#configure} with the `octoprint` and `bambu`
 * sections; the service polls the source and emits `data` (pushed to the browsers by app/events.js),
 * `status` (connection, part of the status payload), `popup` (webcam pop-ups) and `job` (push
 * notifications). routes/printer.js serves state, temperatures, webcam and commands through it. Texts in the
 * state (`error`, labels) are localized texts that are rendered per receiver (see i18n/index.js).
 */
import { EventEmitter } from 'node:events';
import { BambuSource, sanitizeBambu } from '../bambu.js';
import { LocalizedError } from '../i18n/index.js';
import * as timers from '../util/timers.js';
import { sanitizeOctoPrint } from './config.js';
import { DEMO_BAMBU_NAME, DEMO_NAME, DemoPrinterSource } from './demo.js';
import { OctoPrintSource, connectionMessage } from './source.js';
import { ACTIVE_STATES, finishReason } from './status.js';

const MINUTE_MS = 60000;
/** Pause between attempts while the printer is unreachable (a source may ask for a longer one). */
const OFFLINE_RETRY_MS = 15000;
/** How long one webcam picture is shared between requests. */
const SNAPSHOT_CACHE_MS = 1000;
/** How long a failed picture request is remembered, so a struggling printer is not hammered. */
const SNAPSHOT_ERROR_CACHE_MS = 3000;
/** Most webcam streams open at the same time. */
const MAX_STREAMS = 4;

/** OctoPrint fields whose change needs a new connection (everything else applies while polling continues). */
const OCTOPRINT_CONNECTION_FIELDS = ['enabled', 'host', 'port', 'https', 'verifySsl', 'apiKey', 'snapshotUrl', 'streamUrl'];

/**
 * Whether the configuration describes a printer that can be connected (switched on, connection data complete).
 *
 * @param {ReturnType<typeof sanitizeOctoPrint>} cfg sanitized `octoprint` section
 * @param {ReturnType<typeof sanitizeBambu>} bambuCfg sanitized `bambu` section
 * @returns {boolean} true if a printer can be connected
 */
function isConfigured(cfg, bambuCfg) {
  if (!cfg.enabled) {
    return false;
  }
  if (cfg.type === 'bambu') {
    return Boolean(bambuCfg.host && bambuCfg.serial && bambuCfg.accessCode);
  }
  return Boolean(cfg.host);
}

/**
 * The values whose change needs a new connection.
 *
 * @param {ReturnType<typeof sanitizeOctoPrint>} cfg sanitized `octoprint` section
 * @param {ReturnType<typeof sanitizeBambu>} bambuCfg sanitized `bambu` section
 * @returns {unknown[]} connection values of the configured printer kind
 */
function connectionFields(cfg, bambuCfg) {
  if (cfg.type === 'bambu') {
    return ['bambu', cfg.enabled, bambuCfg.host, bambuCfg.serial, bambuCfg.accessCode];
  }
  return OCTOPRINT_CONNECTION_FIELDS.map((field) => cfg[field]);
}

/**
 * Whether two (possibly localized) texts differ; localized texts are compared by their rendering.
 *
 * @param {unknown} a previous text
 * @param {unknown} b new text
 * @returns {boolean} true if they differ
 */
const textChanged = (a, b) => JSON.stringify(a ?? null) !== JSON.stringify(b ?? null);

/** Error of the routes that need a printer while none is configured. */
const notConfigured = () => new LocalizedError('printer.notConfigured', {}, { status: 404 });

/**
 * Polls the printer and publishes its state. Events:
 *   - `data`    printer state for the browsers (only when something changed)
 *   - `status`  connection changed (for the status payload)
 *   - `popup`   `{ id, ts, reason, jobId }`: `interval` every `popupMinutes` while printing,
 *               `done` / `cancelled` / `error` when the print ended
 *   - `job`     `{ phase, ts, jobId, startedAt, file, completion, error }` when a print pauses or ends
 *               (independent of the pop-up settings; used for push notifications)
 */
export class PrinterService extends EventEmitter {
  /** Starts without a printer; {@link PrinterService#configure} connects one. */
  constructor() {
    super();
    this.cfg = sanitizeOctoPrint();
    this.bambuCfg = sanitizeBambu();
    this.kind = 'octoprint';
    this.source = null;
    this.demo = false;
    /** Identity of the current connection (see {@link PrinterService#configure}). */
    this.key = null;
    this.timer = null;
    /** Bumped on every stop; polls of an older configuration are dropped. */
    this.generation = 0;
    this.meta = null;
    /** Shared webcam picture request (see {@link PrinterService#snapshot}). */
    this.snap = null;
    this.activeStreams = 0;
    this.resetTracking();
    this.data = this.baseData();
  }

  /**
   * Applies the configuration. A new connection is only made when connection fields change, so saving
   * other settings neither restarts the pop-up timer nor forgets the running print.
   *
   * @param {object} cfg `octoprint` section of the configuration (shared printer settings)
   * @param {{demo?: boolean, bambu?: object}} [opts] `demo`: a simulated printer unless one is configured;
   *   `bambu`: section with the connection of a Bambu Lab printer
   * @returns {boolean} whether the connection was replaced
   */
  configure(cfg, { demo = false, bambu } = {}) {
    const next = sanitizeOctoPrint(cfg);
    const bambuCfg = sanitizeBambu(bambu);
    const real = isConfigured(next, bambuCfg);
    const simulated = !real && demo;
    const key = JSON.stringify([...connectionFields(next, bambuCfg), simulated]);
    this.cfg = next;
    this.bambuCfg = bambuCfg;
    if (key === this.key) {
      this.source?.reconfigure?.(bambuCfg);
      if (this.source) {
        this.update(this.metaFields());
      }
      return false;
    }
    this.stop();
    this.key = key;
    this.demo = simulated;
    this.kind = next.type === 'bambu' ? 'bambu' : 'octoprint';
    this.source = this.createSource(real, simulated);
    this.meta = null;
    this.snap = null;
    this.resetTracking();
    this.data = this.baseData();
    this.emit('data', this.data);
    this.emit('status');
    if (this.source) {
      this.schedule(0);
    }
    return true;
  }

  /**
   * The source for the applied configuration: the real printer, the demo printer or none.
   *
   * @param {boolean} real whether a real printer is configured
   * @param {boolean} simulated whether the demo printer is used instead
   * @returns {BambuSource|OctoPrintSource|DemoPrinterSource|null} the new source
   */
  createSource(real, simulated) {
    const bambu = this.kind === 'bambu';
    if (real) {
      return bambu ? new BambuSource(this.bambuCfg) : new OctoPrintSource(this.cfg);
    }
    return simulated ? new DemoPrinterSource(Date.now(), { bambu }) : null;
  }

  /** Stops polling and closes the connections. */
  stop() {
    timers.clearTimeout(this.timer);
    this.timer = null;
    this.generation++;
    this.source?.close();
    this.source = null;
  }

  /** Forgets the job tracking (new source or printer went away). */
  resetTracking() {
    this.wasActive = false;
    this.jobId = null;
    this.jobStartedAt = null;
    this.lastPopupAt = 0;
    this.lastState = null;
    this.lastCompletion = null;
  }

  /** Name shown when neither the configuration nor the printer has one. */
  defaultName() {
    if (this.kind === 'bambu') {
      return this.demo ? DEMO_BAMBU_NAME : 'Bambu Lab';
    }
    return this.demo ? DEMO_NAME : 'OctoPrint';
  }

  /** Whether the printer may be controlled from the app (only Bambu Lab, and only when allowed). */
  controls() {
    return Boolean(this.source && this.kind === 'bambu' && this.bambuCfg.controls);
  }

  /** Printer state while nothing is known (disconnected). */
  baseData() {
    return {
      enabled: Boolean(this.source),
      demo: this.demo,
      kind: this.kind ?? 'octoprint',
      controls: this.controls(),
      connected: false,
      error: null,
      name: this.cfg.name || this.defaultName(),
      version: null,
      user: null,
      state: 'offline',
      stateText: '',
      active: false,
      jobId: null,
      job: null,
      progress: null,
      temps: [],
      printerError: null,
      bambu: null,
      webcam: { available: false, flipH: false, flipV: false, rotate90: false, ratio: '16:9' },
      updatedAt: Date.now(),
    };
  }

  /** Name, version, user and webcam from the printer's meta data (the configured name wins). */
  metaFields() {
    const m = this.meta;
    const w = m?.webcam;
    const ownSnapshot = this.kind !== 'bambu' && Boolean(this.cfg.snapshotUrl);
    return {
      name: this.cfg.name || m?.name || this.defaultName(),
      version: m?.version ?? null,
      user: m?.user ?? null,
      controls: this.controls(),
      webcam: {
        // unknown settings (no permission to read them): try anyway
        available: ownSnapshot || w?.enabled !== false,
        flipH: Boolean(w?.flipH),
        flipV: Boolean(w?.flipV),
        rotate90: Boolean(w?.rotate90),
        ratio: w?.ratio === '4:3' ? '4:3' : '16:9',
      },
    };
  }

  /**
   * (Re)arms the single poll timer; the next pause depends on the connection and the source.
   *
   * @param {number} ms delay until the next poll
   */
  schedule(ms) {
    const gen = this.generation;
    this.timer = timers.setTimeout(async () => {
      await this.poll();
      if (gen !== this.generation) {
        return;
      }
      // the Bambu source only copies the state the printer pushes, so it asks to be read every second
      const every = this.source?.pollMs ?? this.cfg.pollSeconds * 1000;
      this.schedule(this.data.connected ? every : Math.max(every, this.source?.offlineMs ?? OFFLINE_RETRY_MS));
    }, ms);
    timers.unref(this.timer);
  }

  /**
   * Reads the printer once and updates state, job tracking and pop-ups. A failed read only marks the
   * printer as disconnected: the running print is not forgotten, its pop-ups continue once it is back.
   *
   * @param {number} [now]
   */
  async poll(now = Date.now()) {
    const src = this.source;
    if (!src) {
      return;
    }
    const gen = this.generation;
    let read;
    try {
      read = await src.read(now);
    } catch (err) {
      if (gen !== this.generation) {
        return;
      }
      const error = src.describe ? src.describe(err) : connectionMessage(err);
      this.update({ connected: false, error, state: 'offline', stateText: '', active: false, temps: [], printerError: null });
      return;
    }
    if (gen !== this.generation) {
      return;
    }
    const { meta, ...status } = read;
    if (meta) {
      this.meta = meta;
    }
    const active = ACTIVE_STATES.has(status.state);
    const jobId = this.track(status, active, now);
    this.update({ ...status, ...this.metaFields(), connected: true, error: null, active, jobId });
  }

  /**
   * Follows the print job: its id, regular pop-ups while it runs and one when it ends. Independent of the
   * pop-up settings it emits `job` when a print pauses and when it ends (push notifications).
   *
   * @param {{state: string, progress?: {completion?: number|null}|null, job?: {file?: string}|null}} status
   *   state read from the source (without `meta`)
   * @param {boolean} active whether a print job runs
   * @param {number} now time of the read in ms
   * @returns {string|null} id of the running print job
   */
  track(status, active, now) {
    const c = this.cfg;
    if (active) {
      if (!this.wasActive) {
        this.jobId = now.toString(36);
        this.jobStartedAt = now;
        this.lastPopupAt = now;
      } else {
        if (now - this.lastPopupAt >= c.popupMinutes * MINUTE_MS) {
          this.lastPopupAt = now;
          if (c.popup) {
            this.emitPopup('interval', now);
          }
        }
        if (status.state === 'paused' && this.lastState !== 'paused') {
          this.emitJob('paused', now, status);
        }
      }
      this.lastState = status.state;
      if (status.progress?.completion != null) {
        this.lastCompletion = status.progress.completion;
      }
      this.wasActive = true;
      return this.jobId;
    }
    if (this.wasActive) {
      const reason = finishReason(this.lastState, this.lastCompletion, status);
      if (c.popupOnFinish) {
        this.emitPopup(reason, now);
      }
      this.emitJob(reason, now, status);
    }
    this.resetTracking();
    return null;
  }

  /**
   * Emits a `popup` event for the current job.
   *
   * @param {'interval'|'done'|'cancelled'|'error'} reason why the pop-up is shown
   * @param {number} now current time in ms
   */
  emitPopup(reason, now) {
    this.emit('popup', { id: `${this.jobId}-${now.toString(36)}`, ts: now, reason, jobId: this.jobId });
  }

  /**
   * Emits a `job` event: phase ('paused', 'done', 'error', 'cancelled'), file, start time, progress and error.
   *
   * @param {'paused'|'done'|'error'|'cancelled'} phase what happened to the print
   * @param {number} now current time in ms
   * @param {{progress?: {completion?: number|null}|null, job?: {file?: string}|null, printerError?: unknown}} status
   *   state read from the source
   */
  emitJob(phase, now, status) {
    this.emit('job', {
      phase,
      ts: now,
      jobId: this.jobId,
      startedAt: this.jobStartedAt ?? null,
      file: status.job?.file || this.data?.job?.file || null,
      completion: status.progress?.completion ?? this.lastCompletion ?? null,
      error: status.printerError || null,
    });
  }

  /**
   * Merges `patch` into the state and emits `data` (and `status`) if something changed.
   *
   * @param {Record<string, unknown>} patch changed fields of the printer state
   */
  update(patch) {
    const prev = this.data;
    const next = { ...prev, ...patch, updatedAt: prev.updatedAt };
    if (JSON.stringify(next) === JSON.stringify(prev)) {
      return;
    }
    next.updatedAt = Date.now();
    this.data = next;
    this.emit('data', next);
    if (prev.connected !== next.connected || textChanged(prev.error, next.error)) {
      this.emit('status');
    }
  }

  /** Connection info for the status payload. */
  status() {
    return { enabled: Boolean(this.source), connected: this.data.connected, error: this.data.error, demo: this.demo };
  }

  /**
   * The source, for requests that need a printer.
   *
   * @throws {LocalizedError} status 404 without a configured printer
   */
  requireSource() {
    if (!this.source) {
      throw notConfigured();
    }
    return this.source;
  }

  /**
   * Current webcam picture. Requests within a second share one upstream request (failures are remembered a
   * little longer), so several open browsers do not multiply the load on the printer.
   *
   * @returns {Promise<{body: Buffer, type: string}>}
   */
  snapshot() {
    if (!this.source) {
      return Promise.reject(notConfigured());
    }
    const cached = this.snap;
    const maxAge = cached?.failed ? SNAPSHOT_ERROR_CACHE_MS : SNAPSHOT_CACHE_MS;
    if (cached && (cached.pending || Date.now() - cached.ts < maxAge)) {
      return cached.promise;
    }
    const entry = { ts: Date.now(), pending: true, failed: false, promise: null };
    const settle = (failed) => Object.assign(entry, { pending: false, failed, ts: Date.now() });
    entry.promise = this.source.snapshot().then(
      (picture) => {
        settle(false);
        return picture;
      },
      (err) => {
        settle(true);
        throw err;
      },
    );
    entry.promise.catch(() => {}); // callers handle the error; a cached rejection must not count as unhandled
    this.snap = entry;
    return entry.promise;
  }

  /**
   * MJPEG stream of the webcam.
   *
   * @returns {Promise<import('node:stream').Readable>} upstream response, to be piped to the browser
   * @throws {LocalizedError} without a printer (404) or with too many open streams
   */
  async openStream() {
    const source = this.requireSource();
    if (this.activeStreams >= MAX_STREAMS) {
      throw new LocalizedError('printer.tooManyStreams');
    }
    const res = await source.openStream();
    this.activeStreams++;
    res.on('close', () => this.activeStreams--);
    return res;
  }

  /** Temperature curves of the last ~30 minutes per sensor. */
  async temps() {
    return this.requireSource().temps();
  }

  /**
   * Controls the printer (Bambu Lab only): `pause`, `resume`, `stop`, `light` ({ on }) or `speed`
   * ({ level }). The new state is pushed right away.
   *
   * @param {string} action `pause`, `resume`, `stop`, `light` or `speed`
   * @param {{on?: boolean, level?: number}} [params] parameters of `light` and `speed`
   * @throws {LocalizedError} without a printer (404), with the controls switched off (403) or from the source
   */
  async command(action, params = {}) {
    const source = this.requireSource();
    if (!this.controls() || !source.command) {
      throw new LocalizedError('printer.controlsDisabled', {}, { status: 403 });
    }
    await source.command(action, params);
    await this.poll();
  }
}
