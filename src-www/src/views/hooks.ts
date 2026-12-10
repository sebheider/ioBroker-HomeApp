/**
 * Small React hooks shared by several views (overview panels, settings tabs, pages).
 *
 * They exist mainly to make timers and async callbacks safe: a view that is left while a timeout or a
 * request is still pending must not call `setState` afterwards.
 */
import { useCallback, useEffect, useRef } from 'react';

/**
 * Returns a `later(fn, ms)` function that works like `setTimeout`, but every pending timer is cleared
 * when the component unmounts. The returned function is stable across renders.
 */
export function useTimeouts(): (fn: () => void, ms: number) => void {
  const timers = useRef(new Set<number>());
  useEffect(() => {
    const pending = timers.current;
    return () => {
      pending.forEach((t) => window.clearTimeout(t));
      pending.clear();
    };
  }, []);
  return useCallback((fn: () => void, ms: number) => {
    const t = window.setTimeout(() => {
      timers.current.delete(t);
      fn();
    }, ms);
    timers.current.add(t);
  }, []);
}

/**
 * Returns a stable function telling whether the component is still mounted – for async handlers
 * (button clicks that await a request) that update state once the request returns.
 */
export function useMounted(): () => boolean {
  const mounted = useRef(false);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  return useCallback(() => mounted.current, []);
}
