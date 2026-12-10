/**
 * Shared MJPEG live streams.
 *
 * A camera (Surveillance Station, see routes/cameras.js) or a printer webcam (routes/printer.js) is opened
 * once, no matter how many browsers watch it. If the upstream connection drops, it is reopened while the
 * viewers stay connected (browsers give no signal when an MJPEG <img> stream ends, so they could not
 * reconnect themselves). The upstream multipart stream is split into single frames ({@link MjpegParser},
 * also used by the Bambu Lab camera) and every viewer gets them in its own, clean multipart stream:
 *   - viewers that join later start at a frame boundary and see the last frame right away,
 *   - a viewer whose connection is busy skips frames instead of falling behind (no growing delay),
 *   - the boundary follows each frame immediately, so browsers show a frame without waiting for the next one,
 *   - `X-Accel-Buffering: no` keeps reverse proxies (nginx) from buffering the stream.
 */
import { LocalizedError } from './i18n/index.js';
import * as timers from './util/timers.js';

/** Multipart boundary of the streams served to the browsers. */
export const BOUNDARY = 'homeappframe';
/** Upstream data is dropped if no complete frame turns up within this many bytes. */
const MAX_BUFFER = 16 * 1024 * 1024;
/** The upstream is closed this long after the last viewer left (switching cameras reuses it). */
const LINGER_MS = 3000;
/** Without a new frame for this long the upstream counts as stalled and is closed. */
const STALL_MS = 20000;
/** Longest interval of the stall check. */
const WATCHDOG_MS = 5000;
/** First pause before a lost upstream is opened again; it doubles up to MAX_RETRY_MS. */
const RETRY_MS = 1000;
const MAX_RETRY_MS = 15000;
/** Frames still queued for a viewer before newer frames are skipped. */
const MAX_QUEUED_BYTES = 512 * 1024;

/** Response headers of a stream served to a browser. */
const STREAM_HEADERS = Object.freeze({
  'Content-Type': `multipart/x-mixed-replace; boundary=${BOUNDARY}`,
  'Cache-Control': 'no-store, no-cache, must-revalidate',
  Pragma: 'no-cache',
  Connection: 'keep-alive',
  'X-Accel-Buffering': 'no',
});

/**
 * Boundary of a multipart content type.
 *
 * @param {unknown} contentType e.g. `multipart/x-mixed-replace; boundary="--frame"`
 * @returns {string|null} the boundary without quotes and leading dashes (`frame`), or null
 */
export function boundaryOf(contentType) {
  const match = /boundary=(?:"([^"]+)"|([^;\s]+))/i.exec(String(contentType || ''));
  const boundary = match ? (match[1] ?? match[2]).replace(/^-+/, '') : '';
  return boundary || null;
}

const HEADER_END_CRLF = Buffer.from('\r\n\r\n');
const HEADER_END_LF = Buffer.from('\n\n');
/** Bytes that may separate a body from the next boundary ("\r\n--"); a JPEG never ends with them. */
const TRAILING = new Set([0x0d, 0x0a, 0x2d]);

/**
 * End of the part headers starting at `from` (CRLF or LF-only style, whichever comes first), or null.
 *
 * @param {Buffer} buf buffered stream data
 * @param {number} from position to search from
 * @returns {{index: number, length: number}|null} position and length of the empty line
 */
function findHeaderEnd(buf, from) {
  const crlf = buf.indexOf(HEADER_END_CRLF, from);
  const lf = buf.indexOf(HEADER_END_LF, from);
  if (lf >= 0 && (crlf < 0 || lf < crlf)) {
    return { index: lf, length: HEADER_END_LF.length };
  }
  return crlf >= 0 ? { index: crlf, length: HEADER_END_CRLF.length } : null;
}

/**
 * Splits a multipart (MJPEG) byte stream into frames. Parts with a Content-Length are cut exactly,
 * others end at the next boundary.
 */
export class MjpegParser {
  /**
   * @param {string} boundary boundary without leading dashes (see {@link boundaryOf})
   * @param {(frame: {type: string, body: Buffer}) => void} onFrame receives every complete frame
   */
  constructor(boundary, onFrame) {
    this.marker = Buffer.from(boundary);
    this.onFrame = onFrame;
    this.buf = Buffer.alloc(0);
  }

  /**
   * Feeds a chunk of the upstream body; complete frames are passed to the callback.
   *
   * @param {Buffer} chunk
   */
  push(chunk) {
    this.buf = this.buf.length ? Buffer.concat([this.buf, chunk]) : chunk;
    while (this.takePart()) {
      // takePart() does the work; repeat until no complete part is left
    }
    // a frame that never completes (wrong boundary, broken stream) must not grow the buffer forever
    if (this.buf.length > MAX_BUFFER) {
      this.buf = Buffer.alloc(0);
    }
  }

  /**
   * Removes the next complete part from the buffer and reports its frame.
   *
   * @returns {boolean} false when more data is needed
   */
  takePart() {
    const start = this.buf.indexOf(this.marker);
    if (start < 0) {
      // keep only what could be the beginning of a boundary
      this.buf = this.buf.subarray(Math.max(0, this.buf.length - this.marker.length + 1));
      return false;
    }
    if (start > 0) {
      this.buf = this.buf.subarray(start);
    }
    const headerEnd = findHeaderEnd(this.buf, this.marker.length);
    if (!headerEnd) {
      return false;
    }
    const headers = this.buf.toString('latin1', this.marker.length, headerEnd.index);
    const bodyStart = headerEnd.index + headerEnd.length;
    const body = this.locateBody(headers, bodyStart);
    if (!body) {
      return false;
    }
    const type = /content-type:\s*([^\r\n;]+)/i.exec(headers)?.[1].trim() || 'image/jpeg';
    if (body.end > bodyStart) {
      this.onFrame({ type, body: Buffer.from(this.buf.subarray(bodyStart, body.end)) });
    }
    this.buf = this.buf.subarray(body.next);
    return true;
  }

  /**
   * End of the body that starts at `bodyStart` and the position of the next part, or null if the body is
   * not complete yet.
   *
   * @param {string} headers part headers
   * @param {number} bodyStart position of the body in the buffer
   * @returns {{end: number, next: number}|null} end of the body and start of the next part
   */
  locateBody(headers, bodyStart) {
    const length = /content-length:\s*(\d+)/i.exec(headers);
    if (length) {
      const end = bodyStart + Number(length[1]);
      return end > this.buf.length ? null : { end, next: end };
    }
    const next = this.buf.indexOf(this.marker, bodyStart);
    if (next < 0) {
      return null;
    }
    let end = next;
    while (end > bodyStart && TRAILING.has(this.buf[end - 1])) {
      end--;
    }
    return { end, next };
  }
}

/**
 * One frame as part of the outgoing multipart stream; the next boundary follows right away.
 *
 * @param {{type: string, body: Buffer}} frame
 * @returns {Buffer}
 */
export function framePart({ type, body }) {
  return Buffer.concat([
    Buffer.from(`Content-Type: ${type}\r\nContent-Length: ${body.length}\r\n\r\n`),
    body,
    Buffer.from(`\r\n--${BOUNDARY}\r\n`),
  ]);
}

/**
 * @typedef {object} SharedStream
 * @property {() => Promise<import('node:stream').Readable & {headers?: object}>} open opens the upstream
 * @property {Promise<void>} ready settles when the first connection is up (or failed)
 * @property {(import('node:stream').Readable & {destroy: () => void})|null} upstream current upstream
 * @property {Set<import('node:http').ServerResponse>} clients connected viewers
 * @property {number} waiting viewers waiting for `ready`
 * @property {{type: string, body: Buffer}|null} last last frame, sent to viewers that join
 * @property {number} lastAt time of the last frame (stall detection)
 * @property {NodeJS.Timeout|null} linger closes the stream after the last viewer left
 * @property {NodeJS.Timeout|null} retry reopens a lost upstream
 * @property {number} delay current reconnect delay
 * @property {NodeJS.Timeout|null} watchdog stall check
 */

/** Shares upstream MJPEG streams between all viewers, see the file comment. */
export class MjpegHub {
  /**
   * @param {{lingerMs?: number, stallMs?: number, retryMs?: number, maxRetryMs?: number}} [timing]
   *   overrides of the timing constants (tests)
   */
  constructor({ lingerMs = LINGER_MS, stallMs = STALL_MS, retryMs = RETRY_MS, maxRetryMs = MAX_RETRY_MS } = {}) {
    this.lingerMs = lingerMs;
    this.stallMs = stallMs;
    this.retryMs = retryMs;
    this.maxRetryMs = maxRetryMs;
    /** @type {Map<string, SharedStream>} */
    this.streams = new Map();
  }

  /** Number of shared streams (for tests and diagnostics). */
  get size() {
    return this.streams.size;
  }

  /**
   * Sends the stream `key` to the response `res`.
   *
   * @param {string} key identifies the upstream, e.g. `camera:7`
   * @param {SharedStream['open']} open creates the upstream (an http response with a multipart content
   *   type) when nobody watches it yet
   * @param {import('node:http').IncomingMessage} req request of the viewer
   * @param {import('node:http').ServerResponse} res response of the viewer
   * @returns {Promise<void>} resolves once the viewer is connected (or has left meanwhile)
   * @throws {Error} if the upstream cannot be opened or the stream was closed meanwhile; nothing has been
   *   written to `res` then
   */
  async attach(key, open, req, res) {
    const entry = this.streams.get(key) ?? this.start(key, open);
    timers.clearTimeout(entry.linger);
    entry.linger = null;
    entry.waiting++;
    try {
      await entry.ready;
    } finally {
      entry.waiting--;
    }
    if (this.streams.get(key) !== entry) {
      throw new LocalizedError('mjpeg.streamEnded');
    }
    // the viewer may have left while the upstream was being opened
    if (res.destroyed || res.writableEnded || req.socket?.destroyed) {
      return this.release(key, entry);
    }

    res.writeHead(200, STREAM_HEADERS);
    res.socket?.setNoDelay?.(true);
    res.write(`--${BOUNDARY}\r\n`);
    if (entry.last) {
      res.write(framePart(entry.last));
    }
    entry.clients.add(res);
    res.on('close', () => {
      if (entry.clients.delete(res)) {
        this.release(key, entry);
      }
    });
  }

  /**
   * Creates the shared stream `key`; its `ready` rejects if the first connection fails.
   *
   * @param {string} key identifies the upstream
   * @param {SharedStream['open']} open creates the upstream
   * @returns {SharedStream} the new shared stream
   */
  start(key, open) {
    /** @type {SharedStream} */
    const entry = {
      open,
      ready: null,
      upstream: null,
      clients: new Set(),
      waiting: 0,
      last: null,
      lastAt: 0,
      linger: null,
      retry: null,
      delay: 0,
      watchdog: null,
    };
    this.streams.set(key, entry);
    entry.ready = this.connect(key, entry).catch((err) => {
      this.close(key, entry);
      throw err;
    });
    entry.ready.catch(() => {}); // the waiting callers handle the error
    // a stream without new frames is reopened (the camera may hang without closing the connection)
    entry.watchdog = timers.setInterval(
      () => {
        if (entry.upstream && Date.now() - entry.lastAt > this.stallMs) {
          entry.upstream.destroy();
        }
      },
      Math.min(WATCHDOG_MS, this.stallMs),
    );
    timers.unref(entry.watchdog);
    return entry;
  }

  /**
   * Opens the upstream and feeds its frames to the viewers.
   *
   * @param {string} key identifies the upstream
   * @param {SharedStream} entry the shared stream
   * @throws {Error} if the upstream cannot be opened or is no multipart stream
   */
  async connect(key, entry) {
    const upstream = await entry.open();
    const boundary = boundaryOf(upstream.headers?.['content-type']);
    if (this.streams.get(key) !== entry || !boundary) {
      upstream.destroy();
      if (!boundary) {
        throw new LocalizedError('mjpeg.boundaryMissing');
      }
      return;
    }
    entry.upstream = upstream;
    entry.lastAt = Date.now();
    const parser = new MjpegParser(boundary, (frame) => this.broadcast(entry, frame));
    upstream.on('data', (chunk) => parser.push(chunk));
    let gone = false;
    const lost = () => {
      if (gone) {
        return;
      }
      gone = true;
      if (entry.upstream === upstream) {
        entry.upstream = null;
      }
      this.lost(key, entry);
    };
    upstream.on('end', lost);
    upstream.on('close', lost);
    upstream.on('error', lost);
  }

  /**
   * The upstream ended or failed: viewers stay connected (showing the last frame) while it is opened
   * again with a growing delay, so a camera or webcam restart heals without the browsers noticing.
   *
   * @param {string} key identifies the upstream
   * @param {SharedStream} entry the shared stream
   */
  lost(key, entry) {
    if (this.streams.get(key) !== entry || entry.retry) {
      return;
    }
    if (!this.watched(entry)) {
      return this.close(key, entry);
    }
    entry.delay = timers.nextDelay(entry.delay, this.retryMs, this.maxRetryMs);
    entry.retry = timers.setTimeout(() => {
      entry.retry = null;
      if (this.streams.get(key) !== entry) {
        return;
      }
      if (!this.watched(entry)) {
        return this.close(key, entry);
      }
      this.connect(key, entry).catch(() => this.lost(key, entry));
    }, entry.delay);
    timers.unref(entry.retry);
  }

  /**
   * Whether a viewer watches the stream or waits for it.
   *
   * @param {SharedStream} entry the shared stream
   * @returns {boolean} true while somebody watches or waits
   */
  watched(entry) {
    return entry.clients.size > 0 || entry.waiting > 0;
  }

  /**
   * Sends a frame to every viewer whose connection keeps up; busy viewers skip it.
   *
   * @param {SharedStream} entry the shared stream
   * @param {{type: string, body: Buffer}} frame new frame of the upstream
   */
  broadcast(entry, frame) {
    entry.last = frame;
    entry.lastAt = Date.now();
    entry.delay = 0;
    let part = null;
    for (const res of entry.clients) {
      if (res.destroyed || res.writableLength > MAX_QUEUED_BYTES) {
        continue;
      }
      part ??= framePart(frame);
      res.write(part);
    }
  }

  /**
   * Closes the upstream shortly after the last viewer left.
   *
   * @param {string} key identifies the upstream
   * @param {SharedStream} entry the shared stream
   */
  release(key, entry) {
    if (this.watched(entry) || this.streams.get(key) !== entry) {
      return;
    }
    timers.clearTimeout(entry.linger);
    entry.linger = timers.setTimeout(() => {
      if (!this.watched(entry)) {
        this.close(key, entry);
      }
    }, this.lingerMs);
    timers.unref(entry.linger);
  }

  /**
   * Ends the upstream and all viewers of `key`.
   *
   * @param {string} key identifies the upstream
   * @param {SharedStream} entry the shared stream
   */
  close(key, entry) {
    if (this.streams.get(key) === entry) {
      this.streams.delete(key);
    }
    timers.clearTimeout(entry.linger);
    timers.clearTimeout(entry.retry);
    timers.clearInterval(entry.watchdog);
    entry.upstream?.destroy();
    entry.upstream = null;
    for (const res of entry.clients) {
      res.end();
    }
    entry.clients.clear();
  }

  /** Ends every stream (e.g. on shutdown). */
  closeAll() {
    for (const [key, entry] of [...this.streams]) {
      this.close(key, entry);
    }
  }
}
