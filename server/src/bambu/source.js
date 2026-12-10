/**
 * Connection to one Bambu Lab printer in LAN mode: the MQTT state (report merging, keep-alive, reconnect),
 * the camera, the control commands and the recorded temperatures.
 *
 * Flow: the source connects to the printer's MQTT broker (TLS, port 8883, user `bblp`, password = access
 * code), subscribes `device/<serial>/report` and requests `get_version` (model, firmware) and `pushall`
 * (complete state). Every report is merged into the known state (state.js); {@link BambuSource#read} only
 * normalises that state, so the PrinterService reads it every second. A quiet printer is asked for the full
 * state again and finally reconnected. Connection problems are explained by {@link bambuMessage}.
 */
import { LocalizedError, tr } from '../i18n/index.js';
import { MqttClient } from '../mqtt.js';
import { HOST_NOT_FOUND_CODES, UNREACHABLE_CODES, codeOf, fallbackErrorText } from '../octoprint/errors.js';
import { defaultWebcam } from '../octoprint/webcam.js';
import { isObj } from '../util/object.js';
import * as timers from '../util/timers.js';
import { RTSP_PORT, cameraKind, jpegProducer, rtspProducer, urlProducer } from './camera.js';
import { FrameCamera } from './frame-camera.js';
import { isSpeedLevel } from './labels.js';
import { LIGHT2_MODELS, firmwareOf, modelFromModules } from './models.js';
import { CANCELLED_ERROR, bambuState, mergeReport, normalizeBambu } from './state.js';
import { num } from './values.js';

/** MQTT over TLS port of the printer (LAN mode). */
export const MQTT_PORT = 8883;
/** MQTT user of the LAN mode (the password is the access code). */
const MQTT_USER = 'bblp';

/** Reading only copies the pushed state, so the PrinterService may read every second … */
const POLL_MS = 1000;
/** … and retries every few seconds while the printer is not connected. */
const OFFLINE_POLL_MS = 3000;
/** Interval of the check for a quiet printer. */
const WATCHDOG_MS = 15000;
/** No message for this long: ask for the full state / reconnect. */
const QUIET_PUSHALL_MS = 60000;
const QUIET_RECONNECT_MS = 150000;
/** How long a read waits for the first report after connecting. */
const FIRST_REPORT_MS = 15000;
/** First and longest pause before reconnecting (a rejected access code always waits the longest). */
const FIRST_RETRY_MS = 2000;
const MAX_RETRY_MS = 30000;
/** Span and resolution of the recorded temperatures (the printer keeps no history). */
const TEMP_KEEP_MS = 30 * 60000;
const TEMP_STEP_MS = 10000;
/** Printers report Unix seconds; anything smaller is no start time. */
const MIN_START_TIME_S = 1e9;

/** `gcode_state` values without a running print (a change from one of them starts a new print). */
const NOT_PRINTING = new Set(['', 'IDLE', 'FINISH', 'FAILED']);
/** Commands of the running print, sent as they are. */
const PRINT_ACTIONS = new Set(['pause', 'resume', 'stop']);
/** Fixed parameters of the `ledctrl` command (switch, no blinking). */
const LED_STEADY = { led_on_time: 500, led_off_time: 500, loop_times: 0, interval_time: 0 };

/**
 * A plain error with a Node-style code (technical; {@link bambuMessage} explains it to the user).
 *
 * @param {string} message technical error message
 * @param {string} code Node-style error code, e.g. `ECONNRESET`
 * @returns {Error & {code: string}} the error
 */
const connectionError = (message, code) => Object.assign(new Error(message), { code });

/**
 * Localized explanation of a connection problem with the printer (shown as the `error` of the printer state).
 *
 * @param {unknown} err error of the MQTT connection (`code`: Node error code, `MQTT_CONNACK`, `NO_REPORT`)
 * @returns {import('../i18n/index.js').I18nText}
 */
export function bambuMessage(err) {
  const code = codeOf(err);
  if (code === 'MQTT_CONNACK') {
    return tr('printer.bambuAccessCodeRejected');
  }
  if (code === 'NO_REPORT') {
    return tr('printer.bambuNoReport');
  }
  if (code === 'ECONNREFUSED') {
    return tr('printer.bambuConnectionRefused');
  }
  if (HOST_NOT_FOUND_CODES.has(code)) {
    return tr('printer.hostNotFound');
  }
  if (UNREACHABLE_CODES.has(code)) {
    return tr('printer.bambuUnreachable');
  }
  return fallbackErrorText(err);
}

/** Talks to one Bambu Lab printer (MQTT state, camera, commands, recorded temperatures). */
export class BambuSource {
  /**
   * Connects right away.
   *
   * @param {ReturnType<typeof import('./config.js').sanitizeBambu>} cfg
   * @param {{createSocket?: () => import('node:net').Socket, camera?: (onFrame, onEnd) => {close(): void}}} [opts]
   *   test hooks: socket for MQTT, producer for the camera
   */
  constructor(cfg, opts = {}) {
    this.cfg = cfg;
    this.opts = opts;
    /** Poll rhythm requested from the PrinterService. */
    this.pollMs = POLL_MS;
    this.offlineMs = OFFLINE_POLL_MS;
    this.report = null;
    this.modules = null;
    this.connected = false;
    this.error = null;
    this.lastMsgAt = 0;
    /** The user cancelled the current / last print (FAILED then means idle, not error). */
    this.cancelled = false;
    /** `{ start, printTime }` of the current / last print. */
    this.run = null;
    this.history = [];
    /** Callbacks waiting for the first report (see {@link BambuSource#waitForReport}). */
    this.waiters = new Set();
    this.seq = 0;
    this.delay = 0;
    this.closed = false;
    this.camera = null;
    this.cameraKey = null;
    this.connect();
    this.watchdog = timers.setInterval(() => this.checkQuiet(), WATCHDOG_MS);
    timers.unref(this.watchdog);
  }

  /** MQTT topic prefix of this printer. */
  get topic() {
    return `device/${this.cfg.serial}`;
  }

  /** Printer model derived from the module list. */
  get model() {
    return modelFromModules(this.modules);
  }

  /** Whether a print runs (printing or paused). */
  get busy() {
    const state = bambuState(this.report?.gcode_state, this.cancelled);
    return state === 'printing' || state === 'paused';
  }

  /**
   * Opens the MQTT connection; a closed connection is retried with a growing pause (slowly for a wrong
   * access code). Clients replaced meanwhile are ignored via the `this.client` check.
   */
  connect() {
    if (this.closed) {
      return;
    }
    const client = new MqttClient({
      host: this.cfg.host,
      port: MQTT_PORT,
      username: MQTT_USER,
      password: this.cfg.accessCode,
      createSocket: this.opts.createSocket,
    });
    this.client = client;
    client.on('message', (topic, payload) => this.onMessage(topic, payload));
    client.on('close', (err) => {
      if (this.client === client) {
        this.onClose(err);
      }
    });
    client.connect().then(
      () => {
        if (this.client === client) {
          this.onConnect();
        }
      },
      () => {
        /* handled by the close event */
      },
    );
  }

  /** Connected: subscribe to the reports and ask for the model and the full state. */
  onConnect() {
    this.connected = true;
    this.error = null;
    this.delay = 0;
    this.lastMsgAt = Date.now();
    this.client.subscribe(`${this.topic}/report`);
    this.send({ info: { command: 'get_version' } });
    this.send({ pushing: { command: 'pushall' } });
  }

  /**
   * Connection lost: remember why, fail waiting reads and plan the reconnect.
   *
   * @param {Error|null} [err] reason of the close, null for a regular end
   */
  onClose(err) {
    this.connected = false;
    this.error = err ?? connectionError('Connection closed by the printer', 'ECONNRESET');
    this.settle(this.error);
    if (this.closed) {
      return;
    }
    // a wrong access code will not heal by itself: retry slowly
    this.delay = err?.code === 'MQTT_CONNACK' ? MAX_RETRY_MS : timers.nextDelay(this.delay, FIRST_RETRY_MS, MAX_RETRY_MS);
    this.retry = timers.setTimeout(() => this.connect(), this.delay);
    timers.unref(this.retry);
  }

  /**
   * Publishes a request (`{ <section>: { command, … } }`) with a fresh sequence id.
   *
   * @param {Record<string, Record<string, unknown>>} msg request with a single section
   */
  send(msg) {
    const [section] = Object.keys(msg);
    const body = { [section]: { sequence_id: String(++this.seq), ...msg[section] } };
    this.client.publish(`${this.topic}/request`, JSON.stringify(body));
  }

  /**
   * Handles a report of the printer (print state, module versions); anything else is ignored.
   *
   * @param {string} topic MQTT topic of the message
   * @param {Buffer} payload JSON message body
   */
  onMessage(topic, payload) {
    if (topic !== `${this.topic}/report`) {
      return;
    }
    let msg;
    try {
      msg = JSON.parse(payload.toString('utf8'));
    } catch {
      return;
    }
    this.lastMsgAt = Date.now();
    if (isObj(msg.print)) {
      this.applyPrint(msg.print);
    }
    if (msg.info?.command === 'get_version' && Array.isArray(msg.info.module)) {
      this.modules = msg.info.module;
    }
  }

  /**
   * Merges a (partial) print report and tracks cancelled prints.
   *
   * @param {Record<string, unknown>} p `print` section of the report
   */
  applyPrint(p) {
    const before = String(this.report?.gcode_state || '').toUpperCase();
    this.report = mergeReport(this.report, p);
    const now = String(this.report.gcode_state || '').toUpperCase();
    if (NOT_PRINTING.has(before) && !NOT_PRINTING.has(now)) {
      this.cancelled = false;
    } // a new print
    if (Number(p.print_error) === CANCELLED_ERROR) {
      this.cancelled = true;
    }
    this.settle(null);
  }

  /**
   * Resolves (or with `err` rejects) everybody waiting for the first report.
   *
   * @param {Error|null} err error to reject with, null to resolve
   */
  settle(err) {
    for (const waiter of this.waiters) {
      waiter(err);
    }
    this.waiters.clear();
  }

  /**
   * No message for a while: ask for the full state; still nothing: reconnect.
   *
   * @param {number} [now] current time in ms (default: `Date.now()`)
   */
  checkQuiet(now = Date.now()) {
    if (!this.connected) {
      return;
    }
    const quiet = now - this.lastMsgAt;
    if (quiet > QUIET_RECONNECT_MS) {
      this.client.end();
    } else if (quiet > QUIET_PUSHALL_MS) {
      this.send({ pushing: { command: 'pushall' } });
    }
  }

  /**
   * Resolves once a report is available.
   *
   * @param {number} [ms] how long to wait
   * @returns {Promise<void>} rejects on a connection error or after `ms` (code `NO_REPORT` when connected
   *   but silent – usually a wrong serial number)
   */
  waitForReport(ms = FIRST_REPORT_MS) {
    if (this.report && this.connected) {
      return Promise.resolve();
    }
    return new Promise((resolve, reject) => {
      const waiter = (err) => {
        timers.clearTimeout(timer);
        this.waiters.delete(waiter);
        if (err) {
          reject(err);
        } else {
          resolve();
        }
      };
      const timeout = () => {
        if (this.connected) {
          return connectionError('No report from the printer', 'NO_REPORT');
        }
        return this.error ?? connectionError('Connection timed out', 'ETIMEDOUT');
      };
      const timer = timers.setTimeout(() => waiter(timeout()), ms);
      timers.unref(timer);
      this.waiters.add(waiter);
    });
  }

  /**
   * Elapsed print time (s): from `gcode_start_time` while printing, kept after the end of the print.
   *
   * @param {number} now current time in ms
   * @returns {number|null} seconds printed, null if unknown
   */
  printTime(now) {
    const p = this.report || {};
    const start = num(p.gcode_start_time);
    if (start && start > MIN_START_TIME_S && this.busy) {
      this.run = { start, printTime: Math.max(0, Math.round(now / 1000 - start)) };
    }
    return this.run && (!start || this.run.start === start) ? this.run.printTime : null;
  }

  /**
   * Current state in the shape of the OctoPrint source plus the Bambu details and `meta`.
   *
   * @param {number} [now]
   * @throws {Error} while the printer is not connected (see {@link bambuMessage})
   */
  async read(now = Date.now()) {
    if (!this.connected && this.error) {
      throw this.error;
    }
    await this.waitForReport();
    const model = this.model;
    const camera = this.cfg.camera === 'url' && !this.cfg.streamUrl ? 'off' : cameraKind(this.cfg.camera, this.report, model);
    const status = normalizeBambu(this.report, {
      model,
      firmware: firmwareOf(this.modules),
      cancelled: this.cancelled,
      printTime: this.printTime(now),
      camera,
      serial: this.cfg.serial,
    });
    this.record(status.temps, now);
    return {
      ...status,
      meta: {
        version: status.bambu.firmware ? `Firmware ${status.bambu.firmware}` : null,
        user: null,
        name: status.bambu.model ? `Bambu Lab ${status.bambu.model}` : '',
        webcam: defaultWebcam(camera !== 'off' && camera !== 'disabled'),
      },
    };
  }

  /**
   * Remembers the temperatures every 10 seconds for the last 30 minutes.
   *
   * @param {{key: string, label: import('../i18n/index.js').I18nText, actual: number, target: number|null}[]} temps
   *   temperatures of the normalised state
   * @param {number} now current time in ms
   */
  record(temps, now) {
    const last = this.history.at(-1);
    if (last && now - last.t < TEMP_STEP_MS) {
      return;
    }
    this.history.push({ t: now, temps });
    while (this.history.length && this.history[0].t < now - TEMP_KEEP_MS) {
      this.history.shift();
    }
  }

  /** Temperature curves of the last ~30 minutes (same shape as OctoPrintSource#temps). */
  async temps() {
    const out = {};
    for (const { t, temps } of this.history) {
      for (const sensor of temps) {
        if (sensor.actual === null) {
          continue;
        }
        const curve = (out[sensor.key] ??= { label: sensor.label, actual: [], target: [] });
        curve.actual.push([t, sensor.actual]);
        if (sensor.target !== null) {
          curve.target.push([t, sensor.target]);
        }
      }
    }
    return out;
  }

  /**
   * The camera for the current setting (created on first use, replaced when the kind changes).
   *
   * @throws {LocalizedError} camera switched off, LAN live view off at the printer or no address entered
   */
  cam() {
    const kind = cameraKind(this.cfg.camera, this.report, this.model);
    if (kind === 'off') {
      throw new LocalizedError('printer.cameraOff');
    }
    if (kind === 'disabled') {
      throw new LocalizedError('printer.bambuLiveViewDisabled');
    }
    if (kind === 'url' && !this.cfg.streamUrl) {
      throw new LocalizedError('printer.cameraUrlMissing');
    }
    if (this.camera && this.cameraKey === kind) {
      return this.camera;
    }
    this.camera?.close();
    this.camera = new FrameCamera(this.opts.camera ?? this.producer(kind));
    this.cameraKey = kind;
    return this.camera;
  }

  /**
   * Picture producer of a camera kind (see camera.js).
   *
   * @param {'jpeg'|'rtsp'|'url'} kind camera kind
   * @returns {(onFrame: (frame: {type: string, body: Buffer}) => void, onEnd: (err: Error|null) => void) => {close(): void}}
   *   the producer
   */
  producer(kind) {
    const { host, accessCode, streamUrl } = this.cfg;
    if (kind === 'rtsp') {
      return rtspProducer({ url: `rtsps://${MQTT_USER}:${encodeURIComponent(accessCode)}@${host}:${RTSP_PORT}/streaming/live/1` });
    }
    if (kind === 'url') {
      return urlProducer({ url: streamUrl });
    }
    return jpegProducer({ host, accessCode });
  }

  /** Current camera picture. */
  async snapshot() {
    const frame = await this.cam().frame();
    return { body: frame.body, type: frame.type };
  }

  /** Shared MJPEG stream of the camera. */
  async openStream() {
    return this.cam().openStream();
  }

  /**
   * Controls the printer: `pause`, `resume`, `stop`, `light` ({ on }) or `speed` ({ level: 1 … 4 }). Light
   * and speed are shown right away; the printer confirms them with its next report.
   *
   * @param {string} action `pause`, `resume`, `stop`, `light` or `speed`
   * @param {{on?: boolean, level?: number}} [params] parameters of `light` and `speed`
   * @throws {LocalizedError} not connected, no print running, invalid speed level or unknown command (400)
   */
  async command(action, params = {}) {
    if (!this.connected) {
      throw new LocalizedError('printer.notConnected');
    }
    if (PRINT_ACTIONS.has(action)) {
      this.printAction(action);
    } else if (action === 'light') {
      this.setLight(Boolean(params.on));
    } else if (action === 'speed') {
      this.setSpeed(Number(params.level));
    } else {
      throw new LocalizedError('printer.unknownCommand', {}, { status: 400 });
    }
  }

  /**
   * Pauses, resumes or stops the running print.
   *
   * @param {'pause'|'resume'|'stop'} action print command
   */
  printAction(action) {
    if (!this.busy) {
      throw new LocalizedError('printer.noPrintRunning');
    }
    this.send({ print: { command: action, param: '' } });
    if (action === 'stop') {
      this.cancelled = true;
    }
  }

  /**
   * Switches the chamber light(s); the H2 series has two that are switched together.
   *
   * @param {boolean} on whether to switch the light on
   */
  setLight(on) {
    const mode = on ? 'on' : 'off';
    const nodes = LIGHT2_MODELS.has(this.model) ? ['chamber_light', 'chamber_light2'] : ['chamber_light'];
    for (const node of nodes) {
      this.send({ system: { command: 'ledctrl', led_node: node, led_mode: mode, ...LED_STEADY } });
    }
    const others = (this.report?.lights_report || []).filter((l) => !nodes.includes(l?.node));
    this.report = { ...this.report, lights_report: [...others, ...nodes.map((node) => ({ node, mode }))] };
  }

  /**
   * Changes the speed level of the running print.
   *
   * @param {number} level speed level 1 … 4
   */
  setSpeed(level) {
    if (!isSpeedLevel(level)) {
      throw new LocalizedError('printer.invalidSpeedLevel');
    }
    if (!this.busy) {
      throw new LocalizedError('printer.speedOnlyWhilePrinting');
    }
    this.send({ print: { command: 'print_speed', param: String(level) } });
    this.report = { ...this.report, spd_lvl: level };
  }

  /**
   * User-facing text for an error of {@link BambuSource#read} (used by the PrinterService).
   *
   * @param {unknown} err error thrown by {@link BambuSource#read}
   * @returns {import('../i18n/index.js').I18nText}
   */
  describe(err) {
    return bambuMessage(err);
  }

  /**
   * Applies settings that need no new connection (camera, controls).
   *
   * @param {ReturnType<typeof import('./config.js').sanitizeBambu>} cfg new printer settings
   */
  reconfigure(cfg) {
    const cameraChanged = cfg.camera !== this.cfg.camera || cfg.streamUrl !== this.cfg.streamUrl;
    this.cfg = cfg;
    if (cameraChanged) {
      this.camera?.close();
      this.camera = null;
      this.cameraKey = null;
    }
  }

  /** Ends the connection, the camera and all timers; waiting reads are rejected. */
  close() {
    this.closed = true;
    timers.clearInterval(this.watchdog);
    timers.clearTimeout(this.retry);
    this.settle(connectionError('Connection closed', 'ECONNRESET'));
    this.client?.end();
    this.camera?.close();
  }
}
