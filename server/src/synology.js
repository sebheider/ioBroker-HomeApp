/**
 * Synology Surveillance Station integration (public entry point).
 *
 * The implementation lives in synology/:
 *   client.js         SurveillanceClient: configuration, camera list, event polling, snapshots, streams, status
 *   session.js        DsmSession: HTTP(S) transport, API discovery, login session with automatic renewal
 *   auth.js           login parameters (incl. 2-factor device tokens) and the meaning of login error codes
 *   camera-api.js     camera methods of the Web API (list, snapshot, live view)
 *   motion-events.js  polling of the event list and classification of new events as motion / people
 *
 * Used by app/context.js (creates the client), app/events.js (`status`, `motion`, `deviceId` events,
 * snapshots for push notifications) and routes/cameras.js (snapshots and live streams).
 */
export { SurveillanceClient } from './synology/client.js';
