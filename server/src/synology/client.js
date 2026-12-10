/**
 * Client of the Synology Surveillance Station: camera list, snapshots, MJPEG live streams and motion events.
 *
 * Data flow: app/apply-config.js calls {@link SurveillanceClient#configure} with the `surveillance` section
 * of the configuration. The client then refreshes the camera list every minute (`cameras`, used by
 * cameras.js) and polls the event list every few seconds; new motion is emitted as `motion` event and ends
 * up in the MotionHub (motion.js). Every change of the connection state emits `status`; the browsers show
 * {@link SurveillanceClient#status} in the settings. After a 2-factor login DSM issues a device token,
 * emitted as `deviceId` and stored by the configuration. The camera routes (routes/cameras.js) fetch
 * snapshots and open live streams through the client.
 *
 * Snapshots are cached for about a second and shared by all viewers to keep the load on the NAS small.
 * The connection itself (transport, API discovery, login) is a {@link DsmSession}; every configuration gets
 * a new one, so requests of an outdated configuration cannot overwrite the state of the current one.
 */
import { EventEmitter } from 'node:events';
import { LocalizedError, errorText, tr } from '../i18n/index.js';
import * as timers from '../util/timers.js';
import { fetchCameraList, fetchSnapshot, openLiveStream, parseCameraList } from './camera-api.js';
import { MotionEventTracker, fetchRecentEvents } from './motion-events.js';
import { DsmSession } from './session.js';

/** Upper bound of concurrently open upstream MJPEG streams (protects the NAS). */
const MAX_STREAMS = 8;
/** Snapshot requests within this window share one upstream request. */
const SNAPSHOT_CACHE_MS = 1200;
/** Interval of the camera list refresh. */
const CAMERA_REFRESH_MS = 60000;
/** Interval of the event poll in seconds: default and lower bound. */
const POLL_SECONDS = { default: 5, min: 2 };
/** `source` of the motion events of this client. */
const SOURCE = 'Surveillance Station';

/** Client for the Synology Surveillance Station Web API (see the file comment). */
export class SurveillanceClient extends EventEmitter {
  /** Creates an idle client; {@link SurveillanceClient#configure} starts it. */
  constructor() {
    super();
    /** The `surveillance` section of the configuration (null before the first configure()). */
    this.cfg = null;
    /** @type {DsmSession|null} connection of the current configuration */
    this.session = null;
    /** @type {{id: string, name: string, enabled: boolean}[]} cameras of the last refresh */
    this.cameras = [];
    this.connected = false;
    /** @type {import('../i18n/index.js').I18nText|null} last error, shown in the status */
    this.error = null;
    /** A login failed for a reason that does not fix itself: nothing is retried until the next configure(). */
    this.authFailed = false;
    /** The empty camera list has been logged already (logged once until cameras show up). */
    this.warnedEmpty = false;
    this.events = new MotionEventTracker();
    /** Camera id -> { ts, promise }: short-lived snapshot cache. */
    this.snapshots = new Map();
    this.activeStreams = 0;
    this.timers = [];
    /** An event poll is in flight (the poll interval can be shorter than the request timeout). */
    this.polling = false;
  }

  /**
   * Applies a new configuration and (re)starts camera refresh and event polling.
   *
   * @param {object|null} cfg `surveillance` section of the configuration; null or disabled stops the client
   * @param {string|null} [otp] one-time 2-factor code; used for this configuration only and never stored
   */
  configure(cfg, otp = null) {
    this.stop();
    this.cfg = cfg;
    this.cameras = [];
    this.connected = false;
    this.authFailed = false;
    this.error = null;
    this.events = new MotionEventTracker();
    this.snapshots.clear();
    if (!this.enabled) {
      return;
    }
    this.session = new DsmSession(cfg, { otp, onDeviceId: (id) => this.emit('deviceId', id) });
    this.refreshCameras();
    const pollSeconds = Math.max(POLL_SECONDS.min, cfg.pollSeconds || POLL_SECONDS.default);
    this.timers.push(timers.setInterval(() => this.refreshCameras(), CAMERA_REFRESH_MS));
    this.timers.push(timers.setInterval(() => this.pollEvents(), pollSeconds * 1000));
  }

  /** Stops all timers and closes the connection of the current configuration. */
  stop() {
    this.session?.close();
    this.session = null;
    this.polling = false;
    this.timers.forEach(timers.clearInterval);
    this.timers = [];
  }

  /** True if the integration is switched on and a host is configured. */
  get enabled() {
    return Boolean(this.cfg?.enabled && this.cfg.host);
  }

  /**
   * The session of the current configuration.
   *
   * @throws {LocalizedError} when the Surveillance Station is not set up
   */
  requireSession() {
    if (!this.session) {
      throw new LocalizedError('synology.notConfigured');
    }
    return this.session;
  }

  /**
   * Loads the camera list (every minute). An empty list is reported in the log and as a hint in the
   * status, because it usually means that the account lacks camera privileges.
   *
   * @returns {Promise<void>} never rejects; errors end up in the status
   */
  async refreshCameras() {
    const session = this.session;
    if (!session || this.authFailed) {
      return;
    }
    try {
      const data = await fetchCameraList(session);
      if (session !== this.session) {
        return;
      }
      this.cameras = parseCameraList(data);
      this.connected = true;
      this.error = this.cameras.length ? null : tr('synology.noCameras');
      this.logEmptyList(data);
    } catch (err) {
      if (session !== this.session) {
        return;
      }
      this.connected = false;
      this.error = errorText(err);
      session.dropLogin();
      if (err.fatal) {
        this.authFailed = true;
      } // retried only after the configuration was saved again
    }
    this.emit('status');
  }

  /**
   * Logs an empty camera list once, with the fields of the answer (helps to diagnose new DSM versions).
   *
   * @param {object|object[]} data `data` of the Camera.List answer
   */
  logEmptyList(data) {
    if (this.cameras.length) {
      this.warnedEmpty = false;
    } else if (!this.warnedEmpty) {
      this.warnedEmpty = true;
      console.warn('[Surveillance] Camera.List returned no cameras. Fields of the answer:', Object.keys(data), 'total =', data.total);
    }
  }

  /**
   * Polls the event list and emits `motion` for new motion events (see synology/motion-events.js).
   * Only one poll runs at a time.
   *
   * @returns {Promise<void>} never rejects; errors end up in the status
   */
  async pollEvents() {
    const session = this.session;
    if (!session || !this.connected || this.polling) {
      return;
    }
    this.polling = true;
    try {
      const list = await fetchRecentEvents(session);
      if (session !== this.session) {
        return;
      }
      for (const event of this.events.update(list, this.cfg)) {
        this.emit('motion', { ...event, source: SOURCE });
      }
    } catch (err) {
      if (session === this.session) {
        this.error = errorText(err);
      }
    } finally {
      if (session === this.session) {
        this.polling = false;
      }
    }
  }

  /**
   * JPEG snapshot of a camera. Requests arriving within SNAPSHOT_CACHE_MS share one upstream request, so
   * many open browsers do not multiply the load on the NAS.
   *
   * @param {string} id camera id
   * @param {'high'|'balanced'|'low'} [quality] stream profile the snapshot is taken from
   * @returns {Promise<{body: Buffer, type: string}>}
   * @throws {LocalizedError} when the client is not set up or the station delivers no picture
   */
  async snapshot(id, quality = 'balanced') {
    const cached = this.snapshots.get(id);
    if (cached && Date.now() - cached.ts < SNAPSHOT_CACHE_MS) {
      return cached.promise;
    }
    const promise = fetchSnapshot(this.requireSession(), id, quality);
    this.snapshots.set(id, { ts: Date.now(), promise });
    // failures are not cached; only our own entry is removed (a newer request may have replaced it)
    promise.catch(() => {
      if (this.snapshots.get(id)?.promise === promise) {
        this.snapshots.delete(id);
      }
    });
    return promise;
  }

  /**
   * Opens the MJPEG live stream of a camera. The stream slot is released when the upstream response
   * closes (viewer gone or NAS ended it).
   *
   * @param {string} id camera id
   * @returns {Promise<import('node:http').IncomingMessage>} the upstream response
   * @throws {LocalizedError} when too many streams are open, the client is not set up or the station
   *   delivers no stream
   */
  async openStream(id) {
    if (this.activeStreams >= MAX_STREAMS) {
      throw new LocalizedError('synology.tooManyStreams');
    }
    const res = await openLiveStream(this.requireSession(), id);
    this.activeStreams++;
    res.on('close', () => this.activeStreams--);
    return res;
  }

  /**
   * Connection info for the status display.
   *
   * @returns {{enabled: boolean, connected: boolean, error: import('../i18n/index.js').I18nText|null,
   *   cameras: number, reasonStats: Record<string, {count: number, last: number}>}}
   */
  status() {
    return {
      enabled: this.enabled,
      connected: this.connected,
      error: this.error,
      cameras: this.cameras.length,
      reasonStats: this.events.reasonStats,
    };
  }
}
