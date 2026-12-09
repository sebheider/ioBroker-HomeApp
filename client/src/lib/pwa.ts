/**
 * Progressive Web App support: registers the service worker and keeps the browser's install
 * prompt (Android / Chrome / Edge) so the settings can offer an "App installieren" button.
 * Open pages switch to a newly deployed version by themselves (important for kiosk displays).
 *
 * Installing as a real app (own window without browser bars) needs a secure context: HTTPS, or
 * `localhost`. Over plain http in the home network Chrome only offers a home-screen shortcut.
 */
import { useCallback, useEffect, useState } from 'react';
import { appPath } from './api';

/** The non-standard event Chrome fires when the app can be installed. */
interface InstallPromptEvent extends Event {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: 'accepted' | 'dismissed' }>;
}

/** The kept install prompt (null while the browser offers no installation). */
let deferred: InstallPromptEvent | null = null;
/** Mounted `useInstallPrompt` hooks, told when `deferred` changes. */
const listeners = new Set<() => void>();
const notify = () => listeners.forEach((l) => l());
/** sessionStorage key: time of the last automatic reload after a missing code chunk. */
const RELOAD_KEY = 'reloadAt';
/** Minimum time between two automatic reloads after a missing code chunk (guards against reload loops). */
const RELOAD_GUARD_MS = 10_000;
/** Interval of the background version check of open pages. */
const UPDATE_CHECK_MS = 5 * 60 * 1000;
/** The running version check, so overlapping triggers (reconnect, tab shown, interval) share one request. */
let updateCheck: Promise<void> | null = null;

/**
 * Loads the page again if the server delivers a newer build than the one running (e.g. after an
 * automatic update of the container). Called when the connection to the server comes back, so
 * permanently open displays (kiosk) update themselves.
 */
export function reloadIfUpdated(): Promise<void> {
  // the built index.html references the entry chunk by its content hash, so a new build has another src
  const current = document.querySelector('script[type="module"][src]')?.getAttribute('src');
  if (!current) return Promise.resolve();
  updateCheck ??= (async () => {
    try {
      const res = await fetch(appPath('/'), { cache: 'no-store' });
      // only a real answer of the app counts: the error page of a proxy (502 while the server restarts) or
      // the login page of the web adapter does not contain the script either and must not trigger a reload
      if (!res.ok) return;
      const html = await res.text();
      if (!html.includes(current)) location.reload();
    } catch {
      /* server not reachable (yet): the next reconnect checks again */
    } finally {
      updateCheck = null;
    }
  })();
  return updateCheck;
}

/** True while the app runs installed (standalone window instead of a browser tab). */
export const isStandalone = () =>
  window.matchMedia('(display-mode: standalone)').matches || (navigator as { standalone?: boolean }).standalone === true;

/** Call once at start-up: service worker + install prompt handling. */
export function initPwa() {
  // a page that is open while a new version is deployed asks for code chunks that no longer exist:
  // load the page again (at most every 10 s, so a real error cannot cause a reload loop)
  window.addEventListener('vite:preloadError', (e) => {
    const last = Number(sessionStorage.getItem(RELOAD_KEY) || 0);
    if (Date.now() - last < RELOAD_GUARD_MS) return;
    sessionStorage.setItem(RELOAD_KEY, String(Date.now()));
    e.preventDefault();
    location.reload();
  });
  window.addEventListener('beforeinstallprompt', (e) => {
    // keep the event for our own button instead of the browser's mini info bar
    e.preventDefault();
    deferred = e as InstallPromptEvent;
    notify();
  });
  window.addEventListener('appinstalled', () => {
    deferred = null;
    notify();
  });
  if (import.meta.env.PROD) {
    // fallback in case a short server restart was not noticed as a reconnect; hidden tabs check when shown again
    const checkIfVisible = () => {
      if (document.visibilityState === 'visible') void reloadIfUpdated();
    };
    setInterval(checkIfVisible, UPDATE_CHECK_MS);
    document.addEventListener('visibilitychange', checkIfVisible);
  }
  // only in the production build: the dev server must not be cached
  if (import.meta.env.PROD && 'serviceWorker' in navigator) {
    window.addEventListener('load', () => navigator.serviceWorker.register(appPath('/sw.js')).catch(() => undefined));
  }
}

/**
 * Whether the browser currently offers installation, and a function that shows its dialog.
 * `install()` resolves to true if the user accepted; the prompt can only be used once either way.
 */
export function useInstallPrompt() {
  const [available, setAvailable] = useState(Boolean(deferred));
  useEffect(() => {
    const update = () => setAvailable(Boolean(deferred));
    listeners.add(update);
    // the prompt may have arrived between the first render and this effect
    update();
    return () => void listeners.delete(update);
  }, []);
  const install = useCallback(async () => {
    const prompt = deferred;
    if (!prompt) return false;
    try {
      await prompt.prompt();
      const { outcome } = await prompt.userChoice;
      return outcome === 'accepted';
    } catch {
      // prompt() rejects when the event was already used or the browser withdrew it
      return false;
    } finally {
      // a used prompt can not be shown again: hide the button until the browser offers a new one
      if (deferred === prompt) deferred = null;
      notify();
    }
  }, []);
  return { available, install };
}
