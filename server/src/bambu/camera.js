/**
 * Camera of a Bambu Lab printer: which kind it is and the producers that deliver its pictures.
 *
 *   - `jpeg`  P1 / A1 series: JPEG pictures over TLS on port 6000 (80 byte login, then per picture a 16 byte
 *             header with the size followed by the JPEG), see {@link jpegProducer}
 *   - `rtsp`  X1 / X2 / H2 / P2 series: RTSPS on port 322, converted to JPEG pictures by ffmpeg ("LAN live
 *             view" must be switched on at the printer), see {@link rtspProducer}
 *   - `url`   an own MJPEG stream or snapshot address (e.g. go2rtc), see {@link urlProducer}
 *
 * A producer `(onFrame, onEnd) => { close() }` is run by a FrameCamera (frame-camera.js), which starts it
 * on demand. Errors that end a producer reach the browser as the answer of a snapshot or stream request,
 * so they are LocalizedErrors; technical details (ffmpeg output) are passed along as they are.
 */
import http from 'node:http';
import https from 'node:https';
import tls from 'node:tls';
import { spawn as spawnProcess } from 'node:child_process';
import { LocalizedError } from '../i18n/index.js';
import { MjpegParser, boundaryOf } from '../mjpeg.js';
import { RTSP_MODELS } from './models.js';

/** Port of the JPEG frame stream of the A1 / P1 series. */
export const JPEG_PORT = 6000;
/** RTSPS port of the models with LAN live view (see RTSP_MODELS). */
export const RTSP_PORT = 322;

/** Largest single picture accepted from a camera (protects memory). */
const MAX_IMAGE_BYTES = 10 * 1024 * 1024;
/** Size of the login packet and of the header in front of every picture of the JPEG camera. */
const AUTH_PACKET_BYTES = 80;
const FRAME_HEADER_BYTES = 16;
/** The JPEG camera counts as dead after this long without data. */
const JPEG_IDLE_TIMEOUT_MS = 20000;
/** Timeout of a request to an own camera address. */
const URL_TIMEOUT_MS = 15000;
/** Frame rate, picture quality (2 best … 31) and RTSP timeout (µs) of the ffmpeg conversion. */
const RTSP_FPS = 5;
const RTSP_JPEG_QUALITY = 6;
const RTSP_TIMEOUT_US = 10000000;
/** Multipart boundary of ffmpeg's MJPEG output. */
const FFMPEG_BOUNDARY = 'homeappffmpeg';
/** Characters of ffmpeg's error output kept for the error message. */
const FFMPEG_STDERR_CHARS = 600;
/** User of the camera logins (the password is the access code). */
const CAMERA_USER = 'bblp';

/**
 * A LocalizedError with a Node-style error code (lets the callers tell timeouts apart).
 *
 * @param {Error} err error to extend
 * @param {string} code Node-style error code, e.g. `ETIMEDOUT`
 * @returns {Error & {code: string}} the same error with `code` set
 */
const withCode = (err, code) => Object.assign(err, { code });

/**
 * Camera kind for the setting and the report.
 *
 * @param {string} setting `bambu.camera` of the configuration (`auto` picks by report and model)
 * @param {object|null} report merged report (`ipcam.rtsp_url` tells whether LAN live view is on)
 * @param {string|null} model model code
 * @returns {'jpeg'|'rtsp'|'url'|'off'|'disabled'} `disabled`: the printer streams via RTSPS, but LAN live
 *   view is switched off
 */
export function cameraKind(setting, report, model) {
  if (setting !== 'auto') {
    return setting;
  }
  const rtsp = report?.ipcam?.rtsp_url;
  if (typeof rtsp === 'string' && /^rtsps?:/i.test(rtsp)) {
    return 'rtsp';
  }
  if (rtsp === 'disable') {
    return 'disabled';
  }
  return RTSP_MODELS.has(model) ? 'rtsp' : 'jpeg';
}

/**
 * The login packet of the JPEG camera (port 6000).
 *
 * @param {string} accessCode
 * @returns {Buffer} 80 bytes
 */
export function jpegAuthPacket(accessCode) {
  const b = Buffer.alloc(AUTH_PACKET_BYTES);
  b.writeUInt32LE(0x40, 0);
  b.writeUInt32LE(0x3000, 4);
  b.write(CAMERA_USER, 16, 32, 'ascii');
  b.write(String(accessCode), 48, 32, 'ascii');
  return b;
}

/** Splits the byte stream of the JPEG camera into pictures (16 byte header with the size, then the JPEG). */
export class JpegFrameParser {
  /** @param {(frame: {type: string, body: Buffer}) => void} onFrame */
  constructor(onFrame) {
    this.onFrame = onFrame;
    this.buf = Buffer.alloc(0);
  }

  /**
   * Feeds received bytes; complete pictures are passed to the callback (anything but a JPEG is skipped).
   *
   * @param {Buffer} chunk
   * @throws {LocalizedError} on an implausible picture size (the stream is out of step)
   */
  push(chunk) {
    this.buf = this.buf.length ? Buffer.concat([this.buf, chunk]) : chunk;
    while (this.buf.length >= FRAME_HEADER_BYTES) {
      const size = this.buf.readUInt32LE(0);
      if (size < 4 || size > MAX_IMAGE_BYTES) {
        throw new LocalizedError('printer.cameraUnexpectedData');
      }
      if (this.buf.length < FRAME_HEADER_BYTES + size) {
        return;
      }
      const body = Buffer.from(this.buf.subarray(FRAME_HEADER_BYTES, FRAME_HEADER_BYTES + size));
      this.buf = this.buf.subarray(FRAME_HEADER_BYTES + size);
      if (body[0] === 0xff && body[1] === 0xd8) {
        this.onFrame({ type: 'image/jpeg', body });
      }
    }
  }
}

/**
 * Producer for the JPEG camera of the P1 / A1 series (TLS, port 6000).
 *
 * @param {{host: string, accessCode: string, port?: number, connect?: typeof tls.connect}} opts `connect`
 *   replaces the TLS connection in tests
 */
export function jpegProducer({ host, accessCode, port = JPEG_PORT, connect = tls.connect }) {
  return (onFrame, onEnd) => {
    let got = false;
    let error = null;
    const sock = connect({ host, port, rejectUnauthorized: false });
    const parser = new JpegFrameParser((frame) => {
      got = true;
      onFrame(frame);
    });
    sock.setTimeout(JPEG_IDLE_TIMEOUT_MS, () => sock.destroy(withCode(new LocalizedError('printer.cameraNotResponding'), 'ETIMEDOUT')));
    sock.once('secureConnect', () => sock.write(jpegAuthPacket(accessCode)));
    sock.once('connect', () => {
      if (!sock.encrypted) {
        sock.write(jpegAuthPacket(accessCode));
      } // plain socket in tests
    });
    sock.on('data', (chunk) => {
      try {
        parser.push(chunk);
      } catch (err) {
        sock.destroy(err);
      }
    });
    sock.on('error', (err) => (error = err));
    // a camera that hangs up without a single picture refused the access code
    sock.on('close', () => onEnd(error ?? (got ? null : new LocalizedError('printer.cameraClosedConnection'))));
    return { close: () => sock.destroy() };
  };
}

/**
 * ffmpeg arguments that turn the RTSPS stream at `url` into MJPEG on stdout.
 *
 * @param {string} url RTSPS address including the access code
 * @param {number} fps frame rate of the output
 * @returns {string[]} command line arguments
 */
const ffmpegArgs = (url, fps) => [
  '-hide_banner',
  '-loglevel',
  'error',
  '-nostdin',
  '-rtsp_transport',
  'tcp',
  '-timeout',
  String(RTSP_TIMEOUT_US),
  '-i',
  url,
  '-an',
  '-vf',
  `fps=${fps},scale='min(1280,iw)':-2`,
  '-q:v',
  String(RTSP_JPEG_QUALITY),
  '-f',
  'mpjpeg',
  '-boundary_tag',
  FFMPEG_BOUNDARY,
  'pipe:1',
];

/**
 * Last line of ffmpeg's error output with the credentials of RTSP addresses removed.
 *
 * @param {string} stderr collected error output of ffmpeg
 * @param {number|null} code exit code of the process
 * @returns {string} error message
 */
const ffmpegError = (stderr, code) =>
  stderr
    .trim()
    .split('\n')
    .pop()
    ?.replace(/rtsps?:\/\/[^@\s]*@/gi, 'rtsps://') || `ffmpeg exited (${code})`;

/**
 * Producer that converts the RTSPS stream (X1 / H2 / P2 series) with ffmpeg to JPEG pictures.
 *
 * @param {{url: string, fps?: number, spawn?: typeof spawnProcess}} opts `url` includes the access code;
 *   `spawn` replaces the child process in tests
 */
export function rtspProducer({ url, fps = RTSP_FPS, spawn = spawnProcess }) {
  return (onFrame, onEnd) => {
    let stderr = '';
    let error = null;
    let proc;
    try {
      proc = spawn('ffmpeg', ffmpegArgs(url, fps), { stdio: ['ignore', 'pipe', 'pipe'] });
    } catch (err) {
      onEnd(err);
      return { close() {} };
    }
    const parser = new MjpegParser(FFMPEG_BOUNDARY, onFrame);
    proc.stdout.on('data', (chunk) => parser.push(chunk));
    proc.stderr.on('data', (chunk) => (stderr = (stderr + chunk).slice(-FFMPEG_STDERR_CHARS)));
    proc.on('error', (err) => {
      error = err.code === 'ENOENT' ? new LocalizedError('printer.ffmpegMissing') : err;
    });
    proc.on('close', (code) => {
      const message = ffmpegError(stderr, code);
      const refused = /401|unauthori/i.test(message);
      onEnd(
        error ??
          (refused ? new LocalizedError('printer.cameraAccessCodeRejected') : new LocalizedError('printer.cameraError', { message })),
      );
    });
    return { close: () => proc.kill('SIGKILL') };
  };
}

/**
 * Reads one picture answer completely and ends the producer (a snapshot address is asked again and again
 * by the FrameCamera).
 *
 * @param {import('node:http').IncomingMessage} res response of the snapshot address
 * @param {string} type content type of the response
 * @param {(frame: {type: string, body: Buffer}) => void} onFrame receives the picture
 * @param {(err: Error|null) => void} onEnd called when the producer has finished
 */
function readPicture(res, type, onFrame, onEnd) {
  const chunks = [];
  let size = 0;
  res.on('data', (chunk) => {
    size += chunk.length;
    // destroy WITH an error: a plain destroy() emits neither 'end' nor 'error', and the camera would wait
    // forever for this producer to finish
    if (size > MAX_IMAGE_BYTES) {
      res.destroy(new LocalizedError('printer.cameraPictureTooLarge'));
    } else {
      chunks.push(chunk);
    }
  });
  res.on('end', () => {
    onFrame({ type: type.split(';')[0], body: Buffer.concat(chunks) });
    onEnd(null);
  });
  res.on('error', onEnd);
  res.on('close', () => onEnd(null)); // aborted responses; the camera only counts the first onEnd
}

/**
 * Producer for an own MJPEG stream or snapshot address.
 *
 * @param {{url: string}} opts
 */
export function urlProducer({ url }) {
  return (onFrame, onEnd) => {
    let req;
    try {
      const address = new URL(url);
      const lib = address.protocol === 'https:' ? https : http;
      req = lib.get(address, { rejectUnauthorized: false, timeout: URL_TIMEOUT_MS }, (res) => {
        const type = String(res.headers['content-type'] || '');
        if (res.statusCode !== 200) {
          res.destroy();
          return onEnd(new LocalizedError('printer.cameraUrlHttpError', { status: res.statusCode }));
        }
        if (type.startsWith('image/')) {
          return readPicture(res, type, onFrame, onEnd);
        }
        const boundary = boundaryOf(type);
        if (!boundary) {
          res.destroy();
          return onEnd(new LocalizedError('printer.cameraUrlNoPicture'));
        }
        const parser = new MjpegParser(boundary, onFrame);
        res.on('data', (chunk) => parser.push(chunk));
        res.on('close', () => onEnd(null));
        res.on('error', onEnd);
      });
      req.on('timeout', () => req.destroy(withCode(new LocalizedError('printer.cameraUrlNotResponding'), 'ETIMEDOUT')));
      req.on('error', onEnd);
    } catch (err) {
      onEnd(err);
      return { close() {} };
    }
    return { close: () => req.destroy() };
  };
}
