/**
 * Page navigation by swipe gestures on touch screens: swiping left opens the next page, swiping
 * right the previous one. Only clear, fast and mostly horizontal swipes count, so scrolling, taps
 * and short drags never switch the page. Gestures that start on something that uses horizontal
 * movement itself (form fields, sliders, charts, sideways scrolling strips) or inside an overlay
 * (dialogs, pop-ups) are ignored; `data-no-swipe` excludes further areas.
 */
import { useEffect, useLayoutEffect, useRef, type RefObject } from 'react';

/** Minimum horizontal distance (px) of a swipe. */
const SWIPE_MIN_PX = 70;
/** The horizontal distance must be at least this many times the vertical one. */
const SWIPE_RATIO = 2;
/** Slower gestures are treated as dragging, not as a swipe (ms). */
const SWIPE_MAX_MS = 800;
/** Movement (px) before a gesture is classified as horizontal or vertical. */
const SLOP_PX = 10;
/** After a drag, the synthetic click the browser fires on touchend is swallowed for this long (ms). */
const CLICK_SUPPRESS_MS = 500;
/** Rubber band at the first / last page: at most this many px, and this fraction of the finger movement. */
const RUBBER_MAX_PX = 32;
const RUBBER_FACTOR = 0.18;

/** Direction of a finished gesture: 1 = next page (swipe left), -1 = previous page (swipe right), 0 = none. */
export function swipeDirection(dx: number, dy: number, ms: number): -1 | 0 | 1 {
  if (ms > SWIPE_MAX_MS || Math.abs(dx) < SWIPE_MIN_PX || Math.abs(dx) < SWIPE_RATIO * Math.abs(dy)) return 0;
  return dx < 0 ? 1 : -1;
}

/** True if a gesture starting on `target` must not switch the page (checked up to `root`). */
function ignoreTarget(target: EventTarget | null, root: HTMLElement) {
  for (let el = target instanceof Element ? target : null; el; el = el.parentElement) {
    if (el.matches('input, select, textarea, [contenteditable]:not([contenteditable="false"]), [data-no-swipe]')) return true;
    const css = getComputedStyle(el);
    // overlays (dialogs, pop-ups) that are rendered inside the page
    if (css.position === 'fixed') return true;
    // elements that use horizontal movement themselves (sliders, charts with touch-pan-y)
    if (css.touchAction === 'none' || (css.touchAction.includes('pan-y') && !css.touchAction.includes('pan-x'))) return true;
    // sideways scrolling strips
    if ((css.overflowX === 'auto' || css.overflowX === 'scroll') && el.scrollWidth > el.clientWidth) return true;
    if (el === root) break;
  }
  return false;
}

/** Callbacks of a swipe area. */
interface SwipeOptions {
  /** A finished swipe; return false if it did not switch the page (the drag then snaps back via `onCancel`). */
  onSwipe: (dir: 1 | -1) => boolean | void;
  /** Live horizontal offset while the finger drags the page. */
  onDrag?: (dx: number) => void;
  /** The drag ended without a page change: animate back to 0. */
  onCancel?: () => void;
  /** Whether there is a page in that direction (otherwise the drag only gives a small rubber band). */
  canSwipe?: (dir: 1 | -1) => boolean;
}

/**
 * Attaches the native touch listeners to `root` and returns the function that removes them. `options`
 * is read on every event, so the callbacks may change without re-attaching. Used by `useSwipe` and
 * directly by the gesture regression tests.
 */
export function attachSwipe(root: HTMLElement, options: () => SwipeOptions) {
  let start: { x: number; y: number; t: number; horizontal: boolean } | null = null;
  let suppressClickUntil = 0;
  const cancel = () => {
    if (start?.horizontal) {
      suppressClickUntil = Date.now() + CLICK_SUPPRESS_MS;
      options().onCancel?.();
    }
    start = null;
  };
  const onStart = (e: TouchEvent) => {
    cancel();
    suppressClickUntil = 0;
    start =
      e.touches.length === 1 && !ignoreTarget(e.target, root)
        ? { x: e.touches[0].clientX, y: e.touches[0].clientY, t: Date.now(), horizontal: false }
        : null;
  };
  const onMove = (e: TouchEvent) => {
    if (!start) return;
    if (e.touches.length !== 1) return cancel();
    const dx = e.touches[0].clientX - start.x;
    const dy = e.touches[0].clientY - start.y;
    if (!start.horizontal) {
      if (Math.max(Math.abs(dx), Math.abs(dy)) < SLOP_PX) return;
      // Once vertical intent wins, this gesture belongs to the scroll container.
      if (Math.abs(dx) < SWIPE_RATIO * Math.abs(dy)) return cancel();
      // not yet claimed: give the gesture to the browser without a cancel animation
      if (!e.cancelable) return cancel();
      start.horizontal = true;
    }
    // the browser already scrolls (non-cancelable move): it owns the gesture
    if (!e.cancelable) return cancel();
    e.preventDefault();
    const allowed = options().canSwipe?.(dx < 0 ? 1 : -1) !== false;
    options().onDrag?.(allowed ? dx : Math.sign(dx) * Math.min(RUBBER_MAX_PX, Math.abs(dx) * RUBBER_FACTOR));
  };
  const onEnd = (e: TouchEvent) => {
    if (!start) return;
    if (e.touches.length || !e.changedTouches.length) return cancel();
    const t = e.changedTouches[0];
    const dir = swipeDirection(t.clientX - start.x, t.clientY - start.y, Date.now() - start.t);
    const dragged = start.horizontal;
    start = null;
    if (dragged || dir) {
      suppressClickUntil = Date.now() + CLICK_SUPPRESS_MS;
      if (e.cancelable) e.preventDefault();
    }
    if (dir && options().canSwipe?.(dir) !== false && options().onSwipe(dir) !== false) return;
    options().onCancel?.();
  };
  // capture phase: swallow the click that follows a swipe before any button inside the page sees it
  // (`detail === 0` = keyboard activation, never swallowed)
  const onClick = (e: MouseEvent) => {
    if (e.detail !== 0 && Date.now() < suppressClickUntil) {
      e.preventDefault();
      e.stopPropagation();
    }
  };
  root.addEventListener('touchstart', onStart, { passive: true });
  root.addEventListener('touchmove', onMove, { passive: false });
  root.addEventListener('touchend', onEnd, { passive: false });
  root.addEventListener('touchcancel', cancel, { passive: true });
  root.addEventListener('click', onClick, true);
  return () => {
    root.removeEventListener('touchstart', onStart);
    root.removeEventListener('touchmove', onMove);
    root.removeEventListener('touchend', onEnd);
    root.removeEventListener('touchcancel', cancel);
    root.removeEventListener('click', onClick, true);
  };
}

/**
 * Calls `onSwipe(1)` / `onSwipe(-1)` for swipes to the left / right inside the element `ref`.
 * `enabled` attaches the listeners (pass true once the element is rendered); `feedback` adds the live
 * drag callbacks. The callbacks may be new functions on every render: they are kept in a ref, so the
 * listeners are not re-attached.
 */
export function useSwipe(
  ref: RefObject<HTMLElement | null>,
  onSwipe: SwipeOptions['onSwipe'],
  enabled = true,
  feedback: Omit<SwipeOptions, 'onSwipe'> = {},
) {
  const options = useRef<SwipeOptions>({ onSwipe, ...feedback });
  // refs must not be written during render; a layout effect runs before the browser can deliver new touches
  useLayoutEffect(() => {
    options.current = { onSwipe, ...feedback };
  });
  useEffect(() => {
    const root = ref.current;
    if (!enabled || !root) return;
    return attachSwipe(root, () => options.current);
  }, [ref, enabled]);
}
