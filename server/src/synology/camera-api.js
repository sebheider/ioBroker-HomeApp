/**
 * Camera methods of the Surveillance Station Web API (verified against the "Surveillance Station Web API"
 * developer guide):
 *   - SYNO.SurveillanceStation.Camera  List             camera list
 *                                      GetSnapshot      JPEG snapshot (version 9: parameter `id`, older: `cameraId`)
 *                                      GetLiveViewPath  URL of the MJPEG stream (contains a stream key)
 *   - SYNO.SurveillanceStation.VideoStreaming  Stream (format=mjpeg), fallback for the live view
 *
 * Stateless functions on a {@link DsmSession}; caching, limits and status live in the client (client.js).
 */
import { defaultCameraName } from '../cameras.js';
import { LocalizedError } from '../i18n/index.js';
import { readBody } from './session.js';

/** @typedef {import('./session.js').DsmSession} DsmSession */

const CAMERA_API = 'SYNO.SurveillanceStation.Camera';
/** Version of the camera API that is requested (older stations answer with their highest one). */
const CAMERA_API_VERSION = 9;
/** Stream profile of a snapshot per quality setting of the app. */
const PROFILE_TYPES = Object.freeze({ high: 0, balanced: 1, low: 2 });
/** Query of the documented direct MJPEG URL, used when the station does not report a live view path. */
const DIRECT_STREAM = { api: 'SYNO.SurveillanceStation.VideoStreaming', version: 1, method: 'Stream', format: 'mjpeg' };
/** Socket idle time of a live stream before it counts as broken. */
const STREAM_TIMEOUT_MS = 15000;

/**
 * Normalizes the answer of Camera.List. Surveillance Station versions wrap the list slightly differently,
 * so several shapes are accepted; `newName` is the name the user gave the camera.
 *
 * @param {object|object[]} data `data` of the answer
 * @returns {{id: string, name: string, enabled: boolean}[]}
 */
export function parseCameraList(data) {
  const raw = data.cameras ?? data.camera ?? data.data?.cameras ?? (Array.isArray(data) ? data : []);
  return raw.map((camera) => {
    const id = String(camera.id ?? camera.camId ?? camera.cameraId);
    // `status` codes differ between versions, so no camera is treated as disabled because of them
    return { id, name: camera.newName || camera.name || defaultCameraName(id), enabled: camera.enabled ?? true };
  });
}

/**
 * Loads the raw camera list.
 *
 * @param {DsmSession} session
 * @returns {Promise<object|object[]>} `data` of the answer (see {@link parseCameraList})
 */
export async function fetchCameraList(session) {
  return (await session.call(CAMERA_API, 'List', {}, CAMERA_API_VERSION)) || {};
}

/**
 * API error code of a JSON error answer, undefined for anything else.
 *
 * @param {Buffer} body raw answer body
 */
function apiErrorCode(body) {
  try {
    return JSON.parse(body.toString()).error?.code;
  } catch {
    return undefined;
  }
}

/**
 * Loads a JPEG snapshot. The API answers with an image on success and with JSON on errors.
 *
 * @param {DsmSession} session
 * @param {string} id camera id
 * @param {string} quality `high`, `balanced` or `low` (stream profile the picture is taken from)
 * @returns {Promise<{body: Buffer, type: string}>}
 * @throws {LocalizedError} when the station delivers no picture
 */
export function fetchSnapshot(session, id, quality) {
  const profileType = Object.hasOwn(PROFILE_TYPES, quality) ? PROFILE_TYPES[quality] : PROFILE_TYPES.balanced;
  return session.withSession(
    async () => {
      const api = session.api(CAMERA_API);
      const res = await session.open(api.path, {
        api: CAMERA_API,
        method: 'GetSnapshot',
        version: api.max >= CAMERA_API_VERSION ? CAMERA_API_VERSION : 1,
        id, // version 9
        cameraId: id, // older versions
        profileType,
        _sid: session.sid,
      });
      const body = await readBody(res);
      const type = res.headers['content-type'] || '';
      if (type.startsWith('image/')) {
        return { ok: { body, type } };
      }
      return { code: apiErrorCode(body) ?? res.statusCode };
    },
    (code) => new LocalizedError('synology.snapshotUnavailable', { code }),
  );
}

/**
 * Path and query (with stream key) of the MJPEG live view, or null if the station does not tell it.
 *
 * @param {DsmSession} session connection to the station
 * @param {string} id camera id
 */
async function liveViewPath(session, id) {
  try {
    const data = await session.call(CAMERA_API, 'GetLiveViewPath', { idList: id }, CAMERA_API_VERSION);
    const raw = (Array.isArray(data) ? data : data?.data || [])[0]?.mjpegHttpPath;
    if (!raw) {
      return null;
    }
    const url = new URL(raw);
    return url.pathname + url.search;
  } catch {
    return null; // the documented direct URL is used instead
  }
}

/**
 * Opens the MJPEG live stream of a camera.
 *
 * @param {DsmSession} session
 * @param {string} id camera id
 * @returns {Promise<import('node:http').IncomingMessage>} the upstream response (multipart content type)
 * @throws {LocalizedError} when the station delivers no MJPEG stream
 */
export async function openLiveStream(session, id) {
  // the direct URL needs a session id even when the live view path cannot be read
  if (!session.sid) {
    await session.login();
  }
  const path = await liveViewPath(session, id);
  const url = new URL(session.origin + (path || '/webapi/entry.cgi'));
  if (!path) {
    for (const [key, value] of Object.entries({ ...DIRECT_STREAM, cameraId: id })) {
      url.searchParams.set(key, value);
    }
  }
  if (!url.searchParams.has('_sid')) {
    url.searchParams.set('_sid', session.sid);
  }
  const res = await session.open(url.pathname + url.search, {}, { timeout: STREAM_TIMEOUT_MS });
  if (res.statusCode !== 200 || !(res.headers['content-type'] || '').includes('multipart')) {
    res.resume();
    throw new LocalizedError('synology.streamUnavailable');
  }
  return res;
}
