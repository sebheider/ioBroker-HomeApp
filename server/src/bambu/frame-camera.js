/**
 * On-demand picture source of the printer camera: snapshots and a shared MJPEG stream from a producer (see
 * camera.js) that only runs while somebody wants pictures.
 *
 * BambuSource (source.js) creates one FrameCamera per camera kind; routes/printer.js reaches it through the
 * PrinterService (`snapshot`, `openStream`, the latter shared between browsers by the MjpegHub).
 */
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { LocalizedError } from '../i18n/index.js';
import * as timers from '../util/timers.js';

/** Pause before asking a producer again that delivered pictures (e.g. a snapshot address). */
const AFTER_PICTURE_RETRY_MS = 1000;
/** First and longest pause between two failed attempts to get pictures. */
const FIRST_RETRY_MS = 2000;
const MAX_RETRY_MS = 30000;
/** Defaults: idle stop delay, max age of a cached picture, how long a request waits for a picture. */
const DEFAULT_IDLE_MS = 30000;
const DEFAULT_FRESH_MS = 4000;
const DEFAULT_WAIT_MS = 15000;
/** Longest interval of the idle check. */
const IDLE_CHECK_MS = 5000;
/** Concurrent waiters and stream viewers before Node warns about a listener leak. */
const MAX_LISTENERS = 50;

/** Multipart boundary of the MJPEG stream built from single frames. */
const FRAME_BOUNDARY = 'bambuframe';

/** Error for requests that hit a closed camera (printer removed or reconfigured). */
const closedError = () => new LocalizedError('printer.cameraClosed');

/**
 * One part of the MJPEG stream: multipart header, picture, line break.
 *
 * @param {{type: string, body: Buffer}} frame picture with its content type
 * @returns {Buffer} the multipart part
 */
const multipartFrame = (frame) =>
  Buffer.concat([
    Buffer.from(`--${FRAME_BOUNDARY}\r\nContent-Type: ${frame.type}\r\nContent-Length: ${frame.body.length}\r\n\r\n`),
    frame.body,
    Buffer.from('\r\n'),
  ]);

/**
 * Picture source that runs only while somebody wants pictures: it is started by a snapshot request or a
 * stream viewer, keeps the newest frame, reconnects with a growing pause and stops `idleMs` after the last
 * request when nobody watches the stream any more.
 */
export class FrameCamera {
  /**
   * @param {(onFrame: (f: {type: string, body: Buffer}) => void, onEnd: (err: Error|null) => void) => {close(): void}} open
   *   starts a producer
   * @param {{idleMs?: number, freshMs?: number, waitMs?: number}} [opts] idle stop delay, max age of a
   *   cached frame, how long a request waits for a picture
   */
  constructor(open, { idleMs = DEFAULT_IDLE_MS, freshMs = DEFAULT_FRESH_MS, waitMs = DEFAULT_WAIT_MS } = {}) {
    this.open = open;
    this.idleMs = idleMs;
    this.freshMs = freshMs;
    this.waitMs = waitMs;
    this.events = new EventEmitter();
    this.events.setMaxListeners(MAX_LISTENERS);
    this.last = null;
    this.producer = null;
    this.retry = null;
    this.delay = 0;
    this.viewers = 0;
    /** Time of the last picture request or of the last viewer leaving. */
    this.touched = 0;
    this.error = null;
    this.closed = false;
    /** Open stream PassThroughs, ended on close(). */
    this.streams = new Set();
    this.idle = timers.setInterval(() => this.checkIdle(), Math.min(IDLE_CHECK_MS, idleMs));
    timers.unref(this.idle);
  }

  /** Whether nobody watched or asked for a picture for `idleMs`. */
  isIdle() {
    return !this.viewers && Date.now() - this.touched >= this.idleMs;
  }

  /** Stops the producer once the camera is idle. */
  checkIdle() {
    if (this.isIdle()) {
      this.stop();
    }
  }

  /** Starts the producer (no-op while one runs, a retry is pending or the camera is closed). */
  start() {
    if (this.closed || this.producer || this.retry) {
      return;
    }
    let got = false;
    let ended = false;
    const handle = { close() {} };
    const onFrame = (frame) => {
      if (ended) {
        return;
      }
      got = true;
      this.delay = 0;
      this.error = null;
      this.last = { ...frame, ts: Date.now() };
      this.events.emit('frame', this.last);
    };
    const onEnd = (err) => {
      if (ended) {
        return;
      }
      ended = true;
      // A producer that was stopped on purpose (idle, close) or already replaced reports its end late
      // (e.g. the destroyed socket's error): that is neither a failure nor a reason to retry.
      if (this.producer !== handle) {
        return;
      }
      this.producer = null;
      if (err) {
        this.error = err;
        this.events.emit('fail', err);
      }
      if (!this.closed && !this.isIdle()) {
        this.scheduleRetry(got);
      }
    };
    this.producer = handle;
    try {
      Object.assign(handle, this.open(onFrame, onEnd));
    } catch (err) {
      onEnd(err);
    }
  }

  /**
   * Starts the producer again after a pause: soon if it delivered pictures, else with a growing pause.
   *
   * @param {boolean} delivered whether the ended producer delivered at least one picture
   */
  scheduleRetry(delivered) {
    this.delay = delivered ? AFTER_PICTURE_RETRY_MS : timers.nextDelay(this.delay, FIRST_RETRY_MS, MAX_RETRY_MS);
    this.retry = timers.setTimeout(() => {
      this.retry = null;
      this.start();
    }, this.delay);
    timers.unref(this.retry);
  }

  /** Stops the producer and a pending retry; the next request starts it again. */
  stop() {
    timers.clearTimeout(this.retry);
    this.retry = null;
    const producer = this.producer;
    this.producer = null;
    producer?.close();
  }

  /**
   * The newest picture (waits for the next one if the last is older than `freshMs`).
   *
   * @returns {Promise<{type: string, body: Buffer, ts: number}>}
   * @throws {Error} the producer's error, a timeout or {@link closedError}
   */
  frame() {
    if (this.closed) {
      return Promise.reject(closedError());
    }
    this.touched = Date.now();
    if (this.last && Date.now() - this.last.ts < this.freshMs) {
      return Promise.resolve(this.last);
    }
    this.start();
    return new Promise((resolve, reject) => {
      const done = (settle, value) => {
        timers.clearTimeout(timer);
        this.events.off('frame', onFrame);
        this.events.off('fail', onFail);
        settle(value);
      };
      const onFrame = (frame) => done(resolve, frame);
      const onFail = (err) => done(reject, err);
      const timer = timers.setTimeout(() => done(reject, this.error ?? new LocalizedError('printer.cameraNoPicture')), this.waitMs);
      timers.unref(timer);
      this.events.on('frame', onFrame);
      this.events.on('fail', onFail);
    });
  }

  /**
   * MJPEG stream for the MjpegHub: a readable with multipart headers, like an http response. It starts with
   * the newest picture and ends when the camera is closed.
   *
   * @returns {Promise<PassThrough & {headers: Record<string, string>}>}
   */
  async openStream() {
    await this.frame();
    if (this.closed) {
      throw closedError();
    }
    const out = new PassThrough();
    out.headers = { 'content-type': `multipart/x-mixed-replace; boundary=${FRAME_BOUNDARY}` };
    const write = (frame) => out.write(multipartFrame(frame));
    this.viewers++;
    this.streams.add(out);
    if (this.last) {
      write(this.last);
    }
    this.events.on('frame', write);
    out.on('close', () => {
      this.streams.delete(out);
      this.viewers--;
      this.touched = Date.now();
      this.events.off('frame', write);
    });
    return out;
  }

  /**
   * Shuts the camera down for good: stops the producer, rejects waiting `frame()` calls right away (instead
   * of letting them run into the timeout) and ends open streams so the MjpegHub notices.
   */
  close() {
    if (this.closed) {
      return;
    }
    this.closed = true;
    timers.clearInterval(this.idle);
    this.stop();
    this.events.emit('fail', closedError());
    this.events.removeAllListeners();
    for (const out of this.streams) {
      out.end();
    }
    this.streams.clear();
  }
}
