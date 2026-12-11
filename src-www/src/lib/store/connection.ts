/**
 * Push channel to the server (WebSocket).
 *
 * Flow: `boot()` (lib/store.ts) calls {@link ensureConnected} → a short-lived token is fetched from
 * `/api/ws-token` (the ioBroker web adapter authenticates that REST call; the WebSocket itself cannot carry
 * the session cookie through every proxy) → the socket is opened with `?token=…`. Every pushed message is
 * applied to the zustand store. When the socket closes (or the token request fails) a reconnect is
 * scheduled with a linearly growing delay (1 s, 2 s, … capped at 10 s); after a successful reconnect
 * the whole bootstrap is reloaded, because pushes may have been missed while offline.
 *
 * Exactly one socket (or one connection attempt / pending reconnect) exists at any time, see
 * {@link ensureConnected}.
 *
 * The socket is opened with the app language (`?lang=`); {@link sendLocale} tells the server when the user
 * switches it, so pushed messages (notifications, status texts) follow the new language.
 */
import { reloadIfUpdated } from '../pwa';
import { shouldShowCameraPopup } from '../cameraPopups';
import { saveHiddenPrinterJob, shouldShowPrinterPopup } from '../printer';
import type { CustomDashboard } from '../widgets';
import type {
  ActiveAlert,
  MotionEvent,
  PrinterData,
  PrinterPopupEvent,
  RadarFrame,
  SpotifyState,
  StateEntry,
  Status,
  VentilationData,
  WasteData,
} from '../types';
import { useStore } from '../store';
import { appPath } from '../api';
import { getLocale, t } from '../i18n';

/** Messages pushed by the server over the WebSocket. */
type ServerMessage =
  | { t: 'states'; states: Record<string, StateEntry> }
  | { t: 'status'; status: Status }
  | { t: 'config' }
  | { t: 'dashboard'; dashboard: CustomDashboard }
  | { t: 'motion'; event: MotionEvent }
  | { t: 'alerts'; alerts: ActiveAlert[] }
  | { t: 'printer'; printer: PrinterData }
  | { t: 'printerPopup'; popup: PrinterPopupEvent }
  | { t: 'spotify'; spotify: SpotifyState }
  | { t: 'waste'; waste: WasteData }
  | { t: 'ventilation'; ventilation: VentilationData }
  | { t: 'radar'; agent: string; frame: RadarFrame }
  | { t: 'wcStates'; states: Record<string, unknown> }
  | { t: 'wcObject'; id: string; obj: unknown };

/** Messages of the server for the web components of ioBroker adapters (see lib/webComponents/socket.ts). */
export type LiveBridgeMessage = Extract<ServerMessage, { t: 'wcStates' | 'wcObject' }>;

/** Someone who sends over the push channel: told about its messages and about every (re)opened socket. */
export interface LiveListener {
  message: (msg: LiveBridgeMessage) => void;
  /** The socket is open (again): the server forgot the subscriptions of the old one. */
  open: () => void;
}
const liveListeners = new Set<LiveListener>();

/**
 * Registers a listener of the push channel (the web components' socket); returns the function that removes it.
 * A listener added while the socket is open is told so at once.
 */
export function addLiveListener(listener: LiveListener): () => void {
  liveListeners.add(listener);
  if (ws?.readyState === WebSocket.OPEN) listener.open();
  return () => liveListeners.delete(listener);
}

/**
 * Sends a message over the push channel; false while it is not open (a {@link LiveListener} sends again when
 * it opens).
 */
export function sendLive(msg: object): boolean {
  if (ws?.readyState !== WebSocket.OPEN) return false;
  ws.send(JSON.stringify(msg));
  return true;
}

/** Number of motion events kept for the activity timeline. */
const MOTION_HISTORY_LIMIT = 5000;
/** Reconnect delay per failed attempt and its upper limit (ms). */
const RECONNECT_STEP_MS = 1000;
const RECONNECT_MAX_MS = 10_000;
/** Delay before reloading the camera list after a motion event of an unknown camera (ms). */
const CAMERA_REFRESH_DELAY_MS = 300;

/** The open (or opening) socket; null while disconnected. */
let ws: WebSocket | null = null;
/** True while the token for a new socket is being fetched (`ws` is still null then). */
let connecting = false;
/** Pending reconnect timer (0 = none). */
let reconnectTimer = 0;
/** Number of failed connection attempts in a row (drives the reconnect delay). */
let retry = 0;
/** Open radar views; the server streams the live radar frames to this browser while there is one. */
let radarWatchers = 0;

/** Marks the channel as down and schedules the next attempt with a growing delay. */
function scheduleReconnect() {
  useStore.setState({ wsConnected: false });
  retry++;
  clearTimeout(reconnectTimer);
  reconnectTimer = window.setTimeout(
    () => {
      reconnectTimer = 0;
      void connect();
    },
    Math.min(RECONNECT_MAX_MS, RECONNECT_STEP_MS * retry),
  );
}

/** Fetches a one-time WebSocket token; the REST call carries the login of the ioBroker web adapter. */
async function fetchToken(): Promise<string> {
  const response = await fetch(appPath('/api/ws-token'), { cache: 'no-store', headers: { 'Accept-Language': getLocale() } });
  if (!response.ok) throw new Error(t('app.websocketSignInFailedStatus', { status: response.status }));
  const { token } = (await response.json()) as { token: string };
  return token;
}

/** Parses a pushed frame; malformed frames are ignored instead of breaking the message handler. */
function parseMessage(data: unknown): ServerMessage | null {
  if (typeof data !== 'string') return null;
  try {
    const msg = JSON.parse(data) as ServerMessage | null;
    return msg && typeof msg === 'object' && typeof msg.t === 'string' ? msg : null;
  } catch {
    return null;
  }
}

/**
 * Applies one pushed message to the store.
 * Message types: `states` (changed datapoints), `status` (connections), `config` (reload), `dashboard`
 * (the freely designable start page was saved), `motion` (camera detected movement -> pop-up), `alerts`
 * (active notifications), `printer` (state of the 3D printer), `printerPopup` (webcam pop-up of the printer),
 * `spotify` (Spotify playback), `waste`, `ventilation` and `radar` (live frame of a presence radar, only while
 * this browser watches, see {@link watchRadar}).
 */
function handleMessage(msg: ServerMessage) {
  const s = useStore.getState();
  switch (msg.t) {
    case 'states':
      useStore.setState({ states: { ...s.states, ...msg.states } });
      break;
    case 'status': {
      // the Surveillance Station or Frigate may finish loading its cameras after the page was opened
      const changed = (prev?: { connected: boolean; cameras: number }, next?: { connected: boolean; cameras: number }) =>
        prev?.connected !== next?.connected || prev?.cameras !== next?.cameras;
      const before = s.status;
      useStore.setState({ status: msg.status });
      if (!before || changed(before.surveillance, msg.status.surveillance) || changed(before.frigate, msg.status.frigate))
        void s.refreshCameras();
      break;
    }
    case 'config':
      void s.boot();
      break;
    case 'dashboard':
      if (s.config) useStore.setState({ config: { ...s.config, customDashboard: msg.dashboard } });
      break;
    case 'motion': {
      const e = msg.event;
      // a camera the list does not know yet (e.g. list still empty) -> reload the list
      if (!s.cameras.some((c) => c.id === e.cameraId)) setTimeout(() => void useStore.getState().refreshCameras(), CAMERA_REFRESH_DELAY_MS);
      // The server already decided whether this kind of event may pop up. A running people
      // pop-up is not replaced by a normal motion event, but a people event replaces anything.
      const show = shouldShowCameraPopup(e, s.popup, s.cameraPopupsSuppressedUntil);
      // security first: a camera pop-up replaces the webcam pop-up of the printer
      if (show && s.printerPopup) s.dismissPrinterPopup();
      useStore.setState({
        motion: [e, ...s.motion].slice(0, MOTION_HISTORY_LIMIT),
        popup: show ? e : s.popup,
        popupOverride: show ? null : s.popupOverride,
      });
      break;
    }
    case 'printer':
      // the print whose pop-ups were hidden ended (or another one started): show them again next time
      if (s.printerPopupHiddenJob && msg.printer.jobId !== s.printerPopupHiddenJob) {
        saveHiddenPrinterJob(null);
        useStore.setState({ printer: msg.printer, printerPopupHiddenJob: null });
      } else {
        useStore.setState({ printer: msg.printer });
      }
      break;
    case 'printerPopup':
      if (
        shouldShowPrinterPopup(msg.popup, {
          hiddenJob: s.printerPopupHiddenJob,
          cameraPopup: s.popup != null,
          onPrinterPage: s.view === 'printer',
        })
      ) {
        s.showPrinterPopup(msg.popup);
      }
      break;
    case 'spotify':
      // `receivedAt` lets the player extrapolate the position between two pushes (lib/spotify.ts)
      useStore.setState({ spotify: { ...msg.spotify, receivedAt: Date.now() } });
      break;
    case 'waste':
      useStore.setState({ waste: msg.waste });
      break;
    case 'ventilation':
      useStore.setState({ ventilation: msg.ventilation });
      break;
    case 'radar':
      useStore.setState({ radar: { ...s.radar, [msg.agent]: { frame: msg.frame, at: Date.now() } } });
      break;
    case 'alerts': {
      // announce alerts that were not active before (info notifications only appear in the list)
      const known = new Set(s.alerts.map((a) => a.id));
      for (const a of msg.alerts) {
        if (!known.has(a.id) && a.severity !== 'info') s.toast(a.message, a.severity === 'alarm' ? 'error' : 'info');
      }
      useStore.setState({ alerts: msg.alerts });
      break;
    }
    case 'wcStates':
    case 'wcObject':
      for (const listener of liveListeners) listener.message(msg);
      break;
  }
}

/** Opens the push channel to the server and keeps it alive (reconnect with growing delay). */
async function connect() {
  connecting = true;
  let socket: WebSocket;
  let lang: string;
  try {
    const token = await fetchToken();
    const proto = location.protocol === 'https:' ? 'wss' : 'ws';
    lang = getLocale();
    socket = new WebSocket(`${proto}://${location.host}${appPath('/ws')}?${new URLSearchParams({ token, lang })}`);
  } catch {
    connecting = false;
    scheduleReconnect();
    return;
  }
  connecting = false;
  ws = socket;
  socket.onopen = () => {
    const reconnect = retry > 0;
    retry = 0;
    useStore.setState({ wsConnected: true });
    // the server forgets the radar subscription with the old socket
    if (radarWatchers > 0) sendRadarWatch();
    // the language was switched while the socket was connecting
    if (getLocale() !== lang) sendLocale();
    // the web components subscribe again: the server forgot their subscriptions with the old socket
    for (const listener of liveListeners) listener.open();
    if (reconnect) {
      // pushes were missed while offline: load everything again
      void useStore.getState().boot();
      // the server may have been restarted for an update: switch to the new version
      void reloadIfUpdated();
    }
  };
  socket.onmessage = (ev) => {
    const msg = parseMessage(ev.data);
    if (msg) handleMessage(msg);
  };
  socket.onclose = () => {
    // only the current socket may trigger a reconnect (guards against late events of a replaced one)
    if (ws !== socket) return;
    ws = null;
    scheduleReconnect();
  };
}

/**
 * Opens the push channel unless it is open or being opened already. A pending reconnect is started at
 * once (e.g. the "Erneut versuchen" button calls `boot()` again), but never a second parallel socket.
 */
export function ensureConnected() {
  if (ws || connecting) return;
  if (reconnectTimer) {
    clearTimeout(reconnectTimer);
    reconnectTimer = 0;
  }
  void connect();
}

/** Tells the server whether this browser shows a radar page (it then streams the live radar frames). */
function sendRadarWatch() {
  if (ws?.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ t: 'radar', watch: radarWatchers > 0 }));
}

/**
 * Tells the server the current app language, so further pushes arrive in it. A socket that is still
 * connecting needs nothing: it is opened with the language of the moment (see {@link connect}).
 */
export function sendLocale() {
  if (ws?.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ t: 'locale', locale: getLocale() }));
}

/**
 * Asks the server for the live frames of the presence radars until the returned function is called.
 * Reference counted: several radar views share one subscription; the stop function is idempotent.
 */
export function watchRadar() {
  radarWatchers++;
  if (radarWatchers === 1) sendRadarWatch();
  let stopped = false;
  return () => {
    if (stopped) return;
    stopped = true;
    radarWatchers--;
    if (radarWatchers === 0) sendRadarWatch();
  };
}
