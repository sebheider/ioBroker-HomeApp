/**
 * Client of a Frigate NVR: camera list, snapshots and MJPEG live streams.
 *
 * Data flow: app/apply-config.js calls {@link FrigateClient#configure} with the `frigate` section of the
 * configuration. The client then reads the camera list from `/api/config` every minute (`cameras`, merged
 * into the app's camera list by cameras.js) and emits `status` on every change of the connection state and
 * `cameras` when the list changed. The camera routes (routes/cameras.js) fetch snapshots
 * (`/api/<camera>/latest.jpg`) and open live streams (`/api/<camera>`, MJPEG rendered by Frigate) through
 * the client.
 *
 * Detections are not polled from Frigate: the ioBroker.frigate adapter already reports them as datapoints
 * (`<instance>.<camera>.motion`, `<instance>.<camera>.person`). With `instance` set, every Frigate camera
 * carries these datapoints as its default motion and people datapoints, so the motion hub (motion.js)
 * turns them into motion events like any datapoint mapped by hand.
 *
 * Frigate cameras get the id `frigate-<name>`, so they never collide with the numeric ids of the
 * Surveillance Station.
 */
import { EventEmitter } from 'node:events';
import { LocalizedError, errorText, tr } from '../i18n/index.js';
import * as timers from '../util/timers.js';
import { FrigateConnection, readBody } from './connection.js';

/** Prefix of the camera ids of Frigate cameras. */
export const FRIGATE_ID_PREFIX = 'frigate-';
/** Frigate camera names are configuration keys: anything else never reaches a URL. */
const CAMERA_NAME = /^[A-Za-z0-9_-]+$/;
/** Upper bound of concurrently open upstream MJPEG streams. */
const MAX_STREAMS = 8;
/** Snapshot requests within this window share one upstream request. */
const SNAPSHOT_CACHE_MS = 1200;
/** Interval of the camera list refresh. */
const CAMERA_REFRESH_MS = 60000;
/** Socket idle time of a live stream before it counts as broken. */
const STREAM_TIMEOUT_MS = 15000;
/** Height of the live stream when Frigate does not report the detect resolution of a camera. */
const DEFAULT_STREAM_HEIGHT = 720;
/** Live streams are not rendered higher than this (Frigate scales every frame on its CPU). */
const MAX_STREAM_HEIGHT = 1080;
/** Query of `/api/<camera>/latest.jpg` per quality setting of the app. */
const SNAPSHOT_QUERY = Object.freeze({
  high: { quality: 95 },
  balanced: { quality: 80 },
  low: { height: 360, quality: 70 },
});

/**
 * Camera id of a Frigate camera.
 *
 * @param {string} name camera name in Frigate
 * @returns {string} e.g. `frigate-garden`
 */
export const frigateCameraId = (name) => `${FRIGATE_ID_PREFIX}${name}`;

/**
 * Frigate camera name of a camera id, null for ids of other sources and names that cannot be one.
 *
 * @param {unknown} id camera id
 * @returns {string|null}
 */
export function frigateCameraName(id) {
  const text = String(id ?? '');
  if (!text.startsWith(FRIGATE_ID_PREFIX)) {
    return null;
  }
  const name = text.slice(FRIGATE_ID_PREFIX.length);
  return CAMERA_NAME.test(name) ? name : null;
}

/**
 * Normalizes the camera section of `/api/config`: one entry per valid camera name, ordered like the
 * dashboard of Frigate (`ui.order`, then the name).
 *
 * @param {unknown} config answer of `/api/config`
 * @param {string} [instance] ioBroker.frigate instance whose datapoints report detections (empty: none)
 * @returns {{id: string, name: string, enabled: boolean, frigateName: string, streamHeight: number,
 *   motionState: string|null, peopleState: string|null}[]}
 */
export function parseFrigateCameras(config, instance = '') {
  const cameras = config && typeof config === 'object' ? config.cameras : null;
  if (!cameras || typeof cameras !== 'object') {
    return [];
  }
  return Object.entries(cameras)
    .filter(([name, camera]) => CAMERA_NAME.test(name) && camera && typeof camera === 'object')
    .map(([name, camera]) => ({
      id: frigateCameraId(name),
      // `friendly_name` exists since Frigate 0.16; older versions only know the key
      name: typeof camera.friendly_name === 'string' && camera.friendly_name.trim() ? camera.friendly_name.trim() : name,
      enabled: camera.enabled !== false,
      frigateName: name,
      order: Number(camera.ui?.order) || 0,
      streamHeight: streamHeight(camera.detect?.height),
      motionState: instance ? `${instance}.${name}.motion` : null,
      peopleState: instance ? `${instance}.${name}.person` : null,
    }))
    .sort((a, b) => a.order - b.order || a.frigateName.localeCompare(b.frigateName))
    .map(({ order: _order, ...camera }) => camera);
}

/**
 * Height of the live stream: the detect resolution of the camera (sharp, nothing is upscaled), limited.
 *
 * @param {unknown} detectHeight `detect.height` of the camera configuration
 * @returns {number}
 */
function streamHeight(detectHeight) {
  const height = Number(detectHeight);
  return Number.isFinite(height) && height > 0 ? Math.min(Math.round(height), MAX_STREAM_HEIGHT) : DEFAULT_STREAM_HEIGHT;
}

/** Client for the HTTP API of Frigate (see the file comment). */
export class FrigateClient extends EventEmitter {
  /** Creates an idle client; {@link FrigateClient#configure} starts it. */
  constructor() {
    super();
    /** The `frigate` section of the configuration (null before the first configure()). */
    this.cfg = null;
    /** @type {FrigateConnection|null} connection of the current configuration */
    this.conn = null;
    /** @type {ReturnType<typeof parseFrigateCameras>} cameras of the last refresh */
    this.cameras = [];
    this.connected = false;
    /** @type {import('../i18n/index.js').I18nText|null} last error, shown in the status */
    this.error = null;
    /** A login failed for a reason that does not fix itself: nothing is retried until the next configure(). */
    this.authFailed = false;
    /** Camera id -> { ts, promise }: short-lived snapshot cache. */
    this.snapshots = new Map();
    this.activeStreams = 0;
    this.timers = [];
  }

  /**
   * Applies a new configuration and (re)starts the camera refresh.
   *
   * @param {object|null} cfg `frigate` section of the configuration; null or disabled stops the client
   */
  configure(cfg) {
    const hadCameras = this.cameras.length > 0;
    this.stop();
    this.cfg = cfg;
    this.cameras = [];
    this.connected = false;
    this.authFailed = false;
    this.error = null;
    this.snapshots.clear();
    if (hadCameras) {
      this.emit('cameras');
    }
    if (!this.enabled) {
      return;
    }
    this.conn = new FrigateConnection(cfg);
    this.refreshCameras();
    this.timers.push(timers.setInterval(() => this.refreshCameras(), CAMERA_REFRESH_MS));
  }

  /** Stops the refresh and closes the connection of the current configuration. */
  stop() {
    this.conn?.close();
    this.conn = null;
    this.timers.forEach(timers.clearInterval);
    this.timers = [];
  }

  /** True if the integration is switched on and a host is configured. */
  get enabled() {
    return Boolean(this.cfg?.enabled && this.cfg.host);
  }

  /**
   * True if `id` is the id of a Frigate camera (whether or not Frigate reports it right now).
   *
   * @param {unknown} id camera id
   */
  owns(id) {
    return frigateCameraName(id) !== null;
  }

  /**
   * The connection of the current configuration.
   *
   * @throws {LocalizedError} when Frigate is not set up
   */
  requireConnection() {
    if (!this.conn) {
      throw new LocalizedError('frigate.notConfigured');
    }
    return this.conn;
  }

  /**
   * Frigate camera name of a camera id.
   *
   * @param {string} id camera id
   * @throws {LocalizedError} for ids that are no Frigate camera
   */
  nameOf(id) {
    const name = frigateCameraName(id);
    if (!name) {
      throw new LocalizedError('cameras.unknownCamera', {}, { status: 404 });
    }
    return name;
  }

  /**
   * Loads the camera list (every minute) and emits `cameras` when it changed.
   *
   * @returns {Promise<void>} never rejects; errors end up in the status
   */
  async refreshCameras() {
    const conn = this.conn;
    if (!conn || this.authFailed) {
      return;
    }
    const before = JSON.stringify(this.cameras);
    try {
      const config = await conn.json('/api/config');
      if (conn !== this.conn) {
        return;
      }
      this.cameras = parseFrigateCameras(config, this.cfg.instance);
      this.connected = true;
      this.error = this.cameras.length ? null : tr('frigate.noCameras');
    } catch (err) {
      if (conn !== this.conn) {
        return;
      }
      this.connected = false;
      this.error = errorText(err);
      if (err.fatal) {
        this.authFailed = true; // retried only after the configuration was saved again
      }
    }
    if (JSON.stringify(this.cameras) !== before) {
      this.emit('cameras');
    }
    this.emit('status');
  }

  /**
   * JPEG snapshot of a camera. Requests arriving within SNAPSHOT_CACHE_MS share one upstream request.
   *
   * @param {string} id camera id
   * @param {'high'|'balanced'|'low'} [quality] size and JPEG quality of the picture
   * @returns {Promise<{body: Buffer, type: string}>}
   * @throws {LocalizedError} when the client is not set up or Frigate delivers no picture
   */
  async snapshot(id, quality = 'balanced') {
    // only the known qualities make cache entries: any other value (e.g. a crafted `?q=`) is "balanced", so the
    // cache holds at most three pictures per camera
    const level = Object.hasOwn(SNAPSHOT_QUERY, quality) ? quality : 'balanced';
    const key = `${id}:${level}`;
    const cached = this.snapshots.get(key);
    if (cached && Date.now() - cached.ts < SNAPSHOT_CACHE_MS) {
      return cached.promise;
    }
    const query = new URLSearchParams(SNAPSHOT_QUERY[level]);
    const promise = this.#fetchImage(`/api/${this.nameOf(id)}/latest.jpg?${query}`);
    this.snapshots.set(key, { ts: Date.now(), promise });
    // failures are not cached; only our own entry is removed (a newer request may have replaced it)
    promise.catch(() => {
      if (this.snapshots.get(key)?.promise === promise) {
        this.snapshots.delete(key);
      }
    });
    return promise;
  }

  /**
   * Loads one picture.
   *
   * @param {string} pathname path with query
   * @returns {Promise<{body: Buffer, type: string}>}
   */
  async #fetchImage(pathname) {
    const res = await this.requireConnection().get(pathname);
    const body = await readBody(res);
    const type = res.headers['content-type'] || '';
    if (res.statusCode !== 200 || !type.startsWith('image/')) {
      throw new LocalizedError('frigate.snapshotUnavailable', { status: res.statusCode });
    }
    return { body, type };
  }

  /**
   * Opens the MJPEG live stream of a camera (rendered by Frigate in the detect resolution). The stream slot
   * is released when the upstream response closes (viewer gone or Frigate ended it).
   *
   * @param {string} id camera id
   * @returns {Promise<import('node:http').IncomingMessage>} the upstream response
   * @throws {LocalizedError} when too many streams are open, the client is not set up or Frigate delivers
   *   no stream
   */
  async openStream(id) {
    if (this.activeStreams >= MAX_STREAMS) {
      throw new LocalizedError('frigate.tooManyStreams');
    }
    const name = this.nameOf(id);
    const height = this.cameras.find((camera) => camera.frigateName === name)?.streamHeight ?? DEFAULT_STREAM_HEIGHT;
    const query = new URLSearchParams({ fps: String(this.cfg?.streamFps ?? 5), height: String(height) });
    const res = await this.requireConnection().get(`/api/${name}?${query}`, { timeout: STREAM_TIMEOUT_MS });
    if (res.statusCode !== 200 || !(res.headers['content-type'] || '').includes('multipart')) {
      res.resume();
      throw new LocalizedError('frigate.streamUnavailable');
    }
    this.activeStreams++;
    res.on('close', () => this.activeStreams--);
    return res;
  }

  /**
   * Datapoints that report detections of the Frigate cameras (see the file comment).
   *
   * @returns {string[]}
   */
  detectorStateIds() {
    return this.cameras.flatMap((camera) => [camera.motionState, camera.peopleState]).filter(Boolean);
  }

  /**
   * Connection info for the status display.
   *
   * @returns {{enabled: boolean, connected: boolean, error: import('../i18n/index.js').I18nText|null, cameras: number}}
   */
  status() {
    return { enabled: this.enabled, connected: this.connected, error: this.error, cameras: this.cameras.length };
  }
}
