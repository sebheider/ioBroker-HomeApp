/**
 * On-demand picture source of the printer camera: snapshots and a shared MJPEG stream from a producer
 * (see camera.js) that only runs while somebody wants pictures.
 */
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { nextDelay } from '../util/timers.js';

/** Longest pause between two attempts to get pictures. */
const MAX_RETRY_MS = 30000;

/** Multipart boundary of the MJPEG stream built from single frames. */
const FRAME_BOUNDARY = 'bambuframe';

/** Error for requests that hit a closed camera (printer removed or reconfigured). */
const closedError = () => new Error('Kamera wurde beendet');

/**
 * Picture source that runs only while somebody wants pictures: it is started by a snapshot request or
 * a stream viewer, keeps the newest frame, reconnects with a growing pause and stops `idleMs` after
 * the last request when nobody watches the stream any more.
 * `open(onFrame, onEnd)` starts a producer and returns `{ close() }`.
 */
export class FrameCamera {
  /**
   * @param {(onFrame: (f: {type: string, body: Buffer}) => void, onEnd: (err: Error|null) => void) => {close(): void}} open
   * @param {{idleMs?: number, freshMs?: number, waitMs?: number}} [opts] idle stop delay, max age of a
   *   cached frame, how long a request waits for a picture
   */
  constructor(open, { idleMs = 30000, freshMs = 4000, waitMs = 15000 } = {}) {
    this.open = open;
    this.idleMs = idleMs;
    this.freshMs = freshMs;
    this.waitMs = waitMs;
    this.events = new EventEmitter();
    this.events.setMaxListeners(50);
    this.last = null;
    this.producer = null;
    this.retry = null;
    this.delay = 0;
    this.viewers = 0;
    this.touched = 0;
    this.error = null;
    this.closed = false;
    this.streams = new Set(); // open stream PassThroughs, ended on close()
    this.idle = setInterval(() => this.checkIdle(), Math.min(5000, idleMs));
    this.idle.unref?.();
  }

  /** Stops the producer once nobody watched or asked for a picture for `idleMs`. */
  checkIdle() {
    if (this.viewers || Date.now() - this.touched < this.idleMs) return;
    this.stop();
  }

  /** Starts the producer (no-op while one runs, a retry is pending or the camera is closed). */
  start() {
    if (this.closed || this.producer || this.retry) return;
    let got = false;
    let ended = false;
    const onFrame = (frame) => {
      if (ended) return;
      got = true;
      this.delay = 0;
      this.error = null;
      this.last = { ...frame, ts: Date.now() };
      this.events.emit('frame', this.last);
    };
    const onEnd = (err) => {
      if (ended) return;
      ended = true;
      // A producer that was stopped on purpose (idle, close) or already replaced reports its end
      // late (e.g. the destroyed socket's error): that is neither a failure nor a reason to retry.
      if (this.producer !== handle) return;
      this.producer = null;
      if (err) {
        this.error = err;
        this.events.emit('fail', err);
      }
      if (this.closed || (!this.viewers && Date.now() - this.touched >= this.idleMs)) return;
      // a source that delivered pictures (e.g. a snapshot address) is asked again soon
      this.delay = got ? 1000 : nextDelay(this.delay, 2000, MAX_RETRY_MS);
      this.retry = setTimeout(() => {
        this.retry = null;
        this.start();
      }, this.delay);
      this.retry.unref?.();
    };
    const handle = { close() {} };
    this.producer = handle;
    try {
      Object.assign(handle, this.open(onFrame, onEnd));
    } catch (err) {
      onEnd(err);
    }
  }

  /** Stops the producer and a pending retry; the next request starts it again. */
  stop() {
    clearTimeout(this.retry);
    this.retry = null;
    const p = this.producer;
    this.producer = null;
    p?.close();
  }

  /** The newest picture (waits for the next one if the last is older than `freshMs`). */
  frame() {
    if (this.closed) return Promise.reject(closedError());
    this.touched = Date.now();
    if (this.last && Date.now() - this.last.ts < this.freshMs) return Promise.resolve(this.last);
    this.start();
    return new Promise((resolve, reject) => {
      const done = (fn, v) => {
        clearTimeout(timer);
        this.events.off('frame', onFrame);
        this.events.off('fail', onFail);
        fn(v);
      };
      const onFrame = (f) => done(resolve, f);
      const onFail = (err) => done(reject, err);
      const timer = setTimeout(() => done(reject, this.error ?? new Error('Kein Bild von der Kamera (Zeitüberschreitung)')), this.waitMs);
      timer.unref?.();
      this.events.on('frame', onFrame);
      this.events.on('fail', onFail);
    });
  }

  /** MJPEG stream (a readable with multipart headers, like an http response) for the MjpegHub. */
  async openStream() {
    await this.frame();
    if (this.closed) throw closedError();
    const out = new PassThrough();
    out.headers = { 'content-type': `multipart/x-mixed-replace; boundary=${FRAME_BOUNDARY}` };
    const write = (f) => {
      out.write(Buffer.concat([Buffer.from(`--${FRAME_BOUNDARY}\r\nContent-Type: ${f.type}\r\nContent-Length: ${f.body.length}\r\n\r\n`), f.body, Buffer.from('\r\n')]));
    };
    this.viewers++;
    this.streams.add(out);
    if (this.last) write(this.last);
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
   * Shuts the camera down for good: stops the producer, rejects waiting `frame()` calls right away
   * (instead of letting them run into the timeout) and ends open streams so the MjpegHub notices.
   */
  close() {
    if (this.closed) return;
    this.closed = true;
    clearInterval(this.idle);
    this.stop();
    this.events.emit('fail', closedError());
    this.events.removeAllListeners();
    for (const out of this.streams) out.end();
    this.streams.clear();
  }
}
