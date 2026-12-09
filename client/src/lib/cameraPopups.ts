/**
 * Camera pop-up rules of this browser: the temporary pause ("Kamera-Popups unterdrücken", persisted in
 * localStorage), whether a pushed detection may replace the current pop-up, and which cameras the kiosk
 * overview keeps showing after their pop-up closed. Pure functions, tested with node:test.
 */
import type { MotionEvent } from './types';

/** Pause durations (minutes) offered in the pop-up menu; `suppressCameraPopups` accepts only these. */
export const CAMERA_POPUP_PAUSE_MINUTES = [15, 30, 60, 120, 240, 480] as const;
/** localStorage key: end of the pause (epoch ms). */
export const CAMERA_POPUP_PAUSE_KEY = 'cameraPopupsSuppressedUntil';

/**
 * End of the pause of this browser (epoch ms), 0 if there is none or it is over. The pause survives a page
 * reload; implausible stored values (beyond the largest valid Date) are ignored.
 */
export function loadCameraPopupPause(now = Date.now()): number {
  try {
    const until = Number(localStorage.getItem(CAMERA_POPUP_PAUSE_KEY));
    return Number.isSafeInteger(until) && until > now && until <= 8.64e15 ? until : 0;
  } catch {
    return 0;
  }
}

/** Stores the end of the pause; 0 removes it. */
export function saveCameraPopupPause(until: number) {
  try {
    if (until) localStorage.setItem(CAMERA_POPUP_PAUSE_KEY, String(until));
    else localStorage.removeItem(CAMERA_POPUP_PAUSE_KEY);
  } catch {
    /* The pause still works for this session if storage is unavailable. */
  }
}

/**
 * Whether a pushed detection opens the pop-up: the server must allow it (`popup`), no pause may be running,
 * and a person pop-up is only replaced by another person detection. Suppressed events still stay in the
 * history; only new events after the pause may pop up.
 */
export function shouldShowCameraPopup(event: MotionEvent, current: MotionEvent | null, suppressedUntil: number, now = Date.now()) {
  return event.popup && now >= suppressedUntil && !(current?.kind === 'people' && event.kind !== 'people');
}

/** After its pop-up closed, a camera stays on the kiosk overview for this long. */
const CAMERA_HOLD_SECONDS = 180;

/**
 * Cameras (newest first, each once) whose pop-up-worthy detection is still recent: shown for the
 * pop-up time of its kind plus `holdSeconds`. `events` are newest first, as in the store.
 */
export function recentMotionCameras(
  events: MotionEvent[],
  seconds: { motion: number; people: number },
  now = Date.now(),
  holdSeconds = CAMERA_HOLD_SECONDS,
): MotionEvent[] {
  const out = new Map<string, MotionEvent>();
  for (const e of events) {
    if (!e.popup) continue;
    const until = e.ts + ((e.kind === 'people' ? seconds.people : seconds.motion) + holdSeconds) * 1000;
    if (until <= now || e.ts > now + 60_000) continue;
    const seen = out.get(e.cameraId);
    // a person detection outranks a plain motion of the same camera
    if (!seen || (seen.kind !== 'people' && e.kind === 'people'))
      out.set(e.cameraId, seen && e.kind === 'people' ? { ...e, ts: Math.max(e.ts, seen.ts) } : e);
  }
  return [...out.values()];
}
