/**
 * Global client state (zustand).
 *
 * Holds the configuration, all live datapoint values, connection status, camera list,
 * motion events, the 3D printer and UI state (current view, theme). The server pushes changes
 * through one WebSocket (lib/store/connection.ts); `set()` updates optimistically and rolls back on error.
 * The pages, the push channel and the hooks that read datapoint values live in lib/store/; this module creates the
 * store and re-exports them, so components only ever import from `lib/store`.
 *
 * Components should select single fields (`useStore((s) => s.view)`) or use the shallow-compared hooks
 * of lib/store/values.ts, so a pushed datapoint value only re-renders the components that show it.
 */
import { create } from 'zustand';
import { api } from './api';
import { loadDisplay, saveDisplay } from './display';
import { CAMERA_POPUP_PAUSE_MINUTES, loadCameraPopupPause, saveCameraPopupPause } from './cameraPopups';
import { loadHiddenPrinterJob, saveHiddenPrinterJob } from './printer';
import { applyCommand } from './spotify';
import { isView, viewFromHash, type Theme } from './store/views';
import type { Store } from './store/types';
import { DISMISSED_KEY, loadDismissed } from './store/alerts';
import { ensureConnected, sendLocale } from './store/connection';
import { getLocale, setAppLocale, subscribeLocale, t } from './i18n.ts';

export { viewFromHash } from './store/views';
export type { BuiltinView, View, Theme } from './store/views';
export type { Toast, RadarSample } from './store/types';
export { needsAck, isDismissed } from './store/alerts';
export { watchRadar } from './store/connection';
export { useStateValues, useStateEntries, isOn } from './store/values';

/** How long a toast stays visible (ms) and how many are shown at once. */
const TOAST_MS = 4000;
const MAX_TOASTS = 4;
/** Display time of the printer pop-up in the settings preview (s). */
const PRINTER_PREVIEW_SECONDS = 10;
/** Display time of the printer pop-up when the configuration has none (s). */
const PRINTER_POPUP_DEFAULT_SECONDS = 20;

let toastId = 0;
/** Closes the printer pop-up after its display time (a store timer: it also runs while the screensaver hides the app). */
let printerPopupTimer = 0;
/**
 * Number of the latest `boot()` call. Boots can overlap (reconnect + pushed `config` message); only the
 * answer of the newest one is applied, so an older, slower response can not overwrite newer data.
 */
let bootSeq = 0;

/** Message of a caught error (anything can be thrown, not only Error objects). */
const errorText = (err: unknown) => (err instanceof Error ? err.message : String(err));

/** localStorage write that never throws (private mode, quota exceeded): the value then only lives in memory. */
function storeLocal(key: string, value: string) {
  try {
    localStorage.setItem(key, value);
  } catch {
    /* not persisted; the store still holds the value for this session */
  }
}

/** Stored colour scheme; anything unknown means dark. */
function loadTheme(): Theme {
  try {
    return localStorage.getItem('theme') === 'light' ? 'light' : 'dark';
  } catch {
    return 'dark';
  }
}

/** The global store hook; select single fields (`useStore((s) => s.view)`) to avoid needless re-renders. */
export const useStore = create<Store>((set, get) => ({
  ready: false,
  loadError: null,
  wsConnected: false,
  config: null,
  states: {},
  status: null,
  cameras: [],
  motion: [],
  popup: null,
  popupOverride: null,
  cameraPopupsSuppressedUntil: loadCameraPopupPause(),
  alerts: [],
  printer: null,
  printerPopup: null,
  printerPopupHiddenJob: loadHiddenPrinterJob(),
  spotify: null,
  waste: null,
  ventilation: null,
  extensions: [],
  access: { user: null, admin: true },
  radar: {},
  dismissedAlerts: loadDismissed(),
  toasts: [],
  view: viewFromHash() ?? 'home',
  theme: loadTheme(),
  roomFilter: null,
  focusCamera: null,
  notificationsOpen: false,
  changelogOpen: false,
  display: loadDisplay(),
  menuOpen: false,
  dashboardDraft: null,

  /** Loads config, states, status, cameras and recent motion; opens the WebSocket on first call. */
  async boot() {
    const seq = ++bootSeq;
    try {
      const b = await api.bootstrap();
      if (seq !== bootSeq) return;
      const previous = get().config;
      set({
        ready: true,
        loadError: null,
        config: b.config,
        states: b.states,
        status: b.status,
        cameras: b.cameras,
        motion: b.recentMotion,
        alerts: b.alerts ?? [],
        printer: b.printer ?? null,
        spotify: b.spotify ? { ...b.spotify, receivedAt: Date.now() } : null,
        waste: b.waste ?? null,
        ventilation: b.ventilation ?? null,
        extensions: b.extensions ?? [],
        access: b.access ?? { user: null, admin: true },
      });
      // The app's default language may differ from the one this page started with (see lib/i18n.ts). Only a
      // first load or a changed default applies it: the reload after a language switch must not undo the
      // language the setup assistant previews before it is saved.
      if (!previous || previous.app?.language !== b.config.app?.language) setAppLocale(b.config.app?.language);
    } catch (err) {
      if (seq === bootSeq) set({ loadError: errorText(err) });
    }
    ensureConnected();
  },

  async refreshCameras() {
    try {
      set({ cameras: await api.cameras() });
    } catch {
      /* keep the old list */
    }
  },

  setView(view, roomId = null) {
    location.hash = view;
    // choosing a page closes the menu overlay
    set({ view, roomFilter: roomId, menuOpen: false });
  },

  setTheme(theme) {
    storeLocal('theme', theme);
    set({ theme });
  },

  /** Optimistic write: the UI reacts immediately, the server confirms (or the old value returns). */
  set(id, value) {
    if (!id) return;
    const prev = get().states[id];
    const optimistic = { val: value, ts: Date.now(), ack: false };
    set((s) => ({ states: { ...s.states, [id]: optimistic } }));
    api.setState(id, value).catch((err: unknown) => {
      set((s) => {
        // Roll back only while our optimistic value is still shown: a newer write or a value pushed by the
        // server in the meantime is more recent than `prev` and must not be overwritten.
        if (s.states[id] !== optimistic) return s;
        const states = { ...s.states };
        if (prev) states[id] = prev;
        else delete states[id];
        return { states };
      });
      get().toast(t('app.commandFailedError', { error: errorText(err) }), 'error');
    });
  },

  async runScene(id, name) {
    try {
      const r = await api.runScene(id);
      get().toast(r.ok ? t('app.sceneNameActivated', { name }) : t('app.sceneNamePartiallyExecuted', { name }), r.ok ? 'success' : 'error');
    } catch (err) {
      get().toast(errorText(err), 'error');
    }
  },

  dismissPopup: () => set({ popup: null, popupOverride: null }),

  suppressCameraPopups(minutes) {
    // only the offered durations: guards against typos / stale UI values creating endless pauses
    if (!CAMERA_POPUP_PAUSE_MINUTES.some((value) => value === minutes)) return;
    const until = Date.now() + minutes * 60000;
    saveCameraPopupPause(until);
    set({ cameraPopupsSuppressedUntil: until, popup: null, popupOverride: null });
    get().toast(t('app.cameraPopupsTemporarilySuppressed'), 'success');
  },

  resumeCameraPopups() {
    saveCameraPopupPause(0);
    set({ cameraPopupsSuppressedUntil: 0 });
  },

  previewPopup(position, size) {
    // any camera will do for the preview; without cameras a placeholder id is shown
    const cam = get().cameras[0];
    set({
      popupOverride: { position, size },
      popup: {
        cameraId: cam?.id ?? '1',
        name: cam?.name ?? t('common.camera'),
        ts: Date.now(),
        source: t('cameras.preview'),
        kind: 'motion',
        reason: null,
        popup: true,
      },
    });
  },

  showPrinterPopup(e, look) {
    const seconds =
      e.reason === 'preview' ? PRINTER_PREVIEW_SECONDS : (get().config?.octoprint?.popupSeconds ?? PRINTER_POPUP_DEFAULT_SECONDS);
    clearTimeout(printerPopupTimer);
    set({ printerPopup: { ...e, until: Date.now() + seconds * 1000, look } });
    printerPopupTimer = window.setTimeout(() => {
      // a newer pop-up (other id) has its own timer
      if (get().printerPopup?.id === e.id) set({ printerPopup: null });
    }, seconds * 1000);
  },

  dismissPrinterPopup() {
    clearTimeout(printerPopupTimer);
    set({ printerPopup: null });
  },

  hidePrinterPopupsForJob(jobId) {
    saveHiddenPrinterJob(jobId);
    set({ printerPopupHiddenJob: jobId });
    get().dismissPrinterPopup();
    get().toast(t('app.printerPopupsHiddenUntilThis'), 'success');
  },

  async spotifyCommand(cmd) {
    const before = get().spotify;
    const shown = before ? applyCommand(before, cmd) : null;
    if (shown) set({ spotify: shown });
    try {
      await api.spotifyCommand(cmd);
      return true;
    } catch (err) {
      get().toast(errorText(err), 'error');
      // Overlapping commands build on each other's assumed state, so a snapshot could bring back
      // the effect of another failed command: load the real state instead.
      try {
        const real = await api.spotifyState();
        set({ spotify: { ...real, receivedAt: Date.now() } });
      } catch {
        // still unreachable: restore the snapshot unless something newer arrived meanwhile
        if (before && get().spotify === shown) set({ spotify: before });
      }
      return false;
    }
  },

  dismissAlert(a) {
    // entries of alerts that are no longer active are dropped, so the stored map stays small
    const active = new Set(get().alerts.map((x) => x.id));
    const next = Object.fromEntries(Object.entries({ ...get().dismissedAlerts, [a.id]: a.since }).filter(([id]) => active.has(id)));
    storeLocal(DISMISSED_KEY, JSON.stringify(next));
    set({ dismissedAlerts: next });
  },

  async ackAlert(id) {
    try {
      // the server pushes the new list to every browser, including this one
      if (id) await api.ackAlert(id);
      else await api.ackAllAlerts();
    } catch (err) {
      get().toast(t('app.couldNotAcknowledgeError', { error: errorText(err) }), 'error');
    }
  },

  openTarget(view, room = null) {
    if (view && isView(view)) get().setView(view, view === 'rooms' ? room : null);
  },

  openCamera: (id) => set({ focusCamera: id }),
  showNotifications: (notificationsOpen) => set({ notificationsOpen }),
  showChangelog: (changelogOpen) => set({ changelogOpen }),

  setDisplay(p) {
    const display = { ...get().display, ...p };
    saveDisplay(display);
    set({ display });
  },
  setMenuOpen: (menuOpen) => set({ menuOpen }),
  editDashboard: (dashboardDraft) => set({ dashboardDraft }),

  async saveDashboard(dashboard) {
    try {
      const r = await api.saveDashboard(dashboard);
      const config = get().config;
      if (config) set({ config: { ...config, customDashboard: r.dashboard } });
      get().toast(t('app.homePageSaved'), 'success');
      return true;
    } catch (err) {
      get().toast(t('app.couldNotSaveError', { error: errorText(err) }), 'error');
      return false;
    }
  },

  /** Shows a toast for 4 seconds; at most four toasts are visible at once (the oldest is dropped). */
  toast(text, kind = 'info') {
    const id = ++toastId;
    set((s) => ({ toasts: [...s.toasts, { id, text, kind }].slice(-MAX_TOASTS) }));
    setTimeout(() => {
      // skip the update (and the re-render) when the toast was already pushed out by newer ones
      if (get().toasts.some((t) => t.id === id)) set((s) => ({ toasts: s.toasts.filter((t) => t.id !== id) }));
    }, TOAST_MS);
  },
}));

/**
 * The shown language changed (choice of this device or the app default): the push channel switches to it and
 * the server data (notifications, status and error texts) is loaded again, now worded in the new language.
 */
let shownLocale = getLocale();
subscribeLocale(() => {
  const next = getLocale();
  if (next === shownLocale) return;
  shownLocale = next;
  sendLocale();
  if (useStore.getState().ready) void useStore.getState().boot();
});
