/**
 * Frigate NVR integration (public entry point).
 *
 * The implementation lives in frigate/:
 *   client.js      FrigateClient: configuration, camera list, snapshots, MJPEG streams, status
 *   connection.js  FrigateConnection: HTTP(S) transport and the optional login (port 8971)
 *   config.js      the `frigate` section of the configuration
 *
 * Used by app/context.js (creates the client and merges its cameras into the camera list), app/events.js
 * (`status` and `cameras` events, snapshots for push notifications) and routes/cameras.js (snapshots and
 * live streams of the cameras with a `frigate-` id).
 */
export { FrigateClient, frigateCameraId, frigateCameraName } from './frigate/client.js';
export { sanitizeFrigate } from './frigate/config.js';
