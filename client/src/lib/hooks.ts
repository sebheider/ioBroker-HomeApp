/**
 * Small generic React hooks shared by several components (timers, element size, media queries, SVG ids).
 * Every hook removes its timers / observers / listeners on unmount.
 */
import { useEffect, useId, useState, type RefObject } from 'react';

/** `useId` without the colons, so it can be used in `url(#…)` references of SVG gradients, masks and filters. */
export const useSvgId = (prefix: string) => `${prefix}-${useId().replace(/[^a-zA-Z0-9]/g, '')}`;

/**
 * Current time in milliseconds, refreshed every `intervalMs`.
 * Also useful just to re-render a component periodically (e.g. for "x min ago" labels).
 */
export function useNow(intervalMs: number) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), intervalMs);
    return () => clearInterval(t);
  }, [intervalMs]);
  return now;
}

/**
 * Rounded content size of an element, kept up to date with a ResizeObserver.
 * Pass `mounted` when the element is rendered conditionally, so the observer attaches once it exists.
 */
export function useElementSize(ref: RefObject<HTMLElement | null>, initial: { w: number; h: number }, mounted = true) {
  const [size, setSize] = useState(initial);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const ro = new ResizeObserver(([e]) => {
      const w = Math.round(e.contentRect.width);
      const h = Math.round(e.contentRect.height);
      // keep the previous object when the rounded size did not change: no needless re-render
      setSize((prev) => (prev.w === w && prev.h === h ? prev : { w, h }));
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, [ref, mounted]);
  return size;
}

/** Whether a CSS media query matches (follows changes, e.g. rotating a tablet). */
export function useMedia(query: string) {
  const [match, setMatch] = useState(() => window.matchMedia(query).matches);
  useEffect(() => {
    const mq = window.matchMedia(query);
    const on = () => setMatch(mq.matches);
    // the query may have changed since the initial state was computed
    on();
    mq.addEventListener('change', on);
    return () => mq.removeEventListener('change', on);
  }, [query]);
  return match;
}
