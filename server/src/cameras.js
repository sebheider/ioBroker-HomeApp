/**
 * Camera list as shown in the app.
 *
 * The cameras themselves come from the Surveillance Station (synology.js) and Frigate (frigate.js) or, in
 * demo mode, from the demo content; entries of the configuration (`cameras[]`) only override name, room,
 * visibility, pop-up behaviour and the optional ioBroker motion datapoints (a Frigate camera brings the
 * datapoints of the ioBroker.frigate adapter as defaults). app/context.js builds the list on demand with
 * {@link buildCameraList}; it is sent to the browsers (GET /api/cameras), names the motion events (motion.js)
 * and resolves the cameras of the motion webhook.
 */
import { getServerLocale, translate } from './i18n/index.js';

/**
 * Name of a camera that has none ("Kamera 7" / "Camera 7").
 *
 * Camera names are identifiers as well (the motion webhook accepts them), so this is a plain string in the
 * server language rather than a text rendered per receiver.
 *
 * @param {string|number} id camera id
 * @returns {string}
 */
export const defaultCameraName = (id) => translate(getServerLocale(), 'cameras.defaultName', { id });

/**
 * One camera as the browser sees it: base data + the user's overrides.
 *
 * @param {string|number} id camera id
 * @param {string} name name reported by the source
 * @param {boolean} enabled
 * @param {object} [override] entry of the configuration (`cameras[]`)
 * @param {{motionState?: string|null, peopleState?: string|null}} [base] defaults reported by the source
 */
function cameraInfo(id, name, enabled, override = {}, base = {}) {
  return {
    id: String(id),
    name: override.name || name,
    room: override.room || null,
    enabled,
    hidden: Boolean(override.hidden),
    popup: override.popup !== false, // master switch
    popupMotion: override.popupMotion !== false, // pop-up for normal motion
    popupPeople: override.popupPeople !== false, // pop-up for advanced detection (people)
    motionState: override.motionState || base.motionState || null,
    peopleState: override.peopleState || base.peopleState || null,
  };
}

/**
 * Builds the visible camera list.
 *
 * @param {object} p
 * @param {object[]} p.configured `cameras` of the effective configuration (overrides; in demo mode the demo cameras)
 * @param {boolean} p.isDemo demo mode: the configured cameras are the complete list
 * @param {{id: string, name: string, enabled?: boolean, motionState?: string|null, peopleState?: string|null}[]} p.reported
 *   cameras reported by the Surveillance Station and Frigate
 * @param {{cameraId: string, name: string}[]} p.recentMotion recent motion events
 * @returns {ReturnType<typeof cameraInfo>[]} the cameras that are not hidden
 */
export function buildCameraList({ configured, isDemo, reported, recentMotion }) {
  const overrides = new Map(configured.map((c) => [String(c.id), c]));
  const info = (id, name, enabled = true, base = {}) => cameraInfo(id, name, enabled, overrides.get(String(id)), base);
  const sources = isDemo ? configured.map((c) => ({ id: String(c.id), name: c.name, enabled: true })) : reported;
  const list = sources.map((c) => info(c.id, c.name, c.enabled !== false, c));
  if (!isDemo) {
    const known = (id) => list.some((c) => c.id === String(id));
    // cameras that are configured but not (yet) reported by their source
    for (const o of configured) {
      if (!known(o.id)) {
        list.push(info(o.id, o.name || defaultCameraName(o.id)));
      }
    }
    // fallback: a camera that reported motion is usable even if the camera list is empty
    for (const e of recentMotion) {
      if (!known(e.cameraId)) {
        list.push(info(e.cameraId, e.name));
      }
    }
  }
  return list.filter((c) => !c.hidden);
}
