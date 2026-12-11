/**
 * Thin REST client for the HomeApp server. Credentials of ioBroker and the
 * Synology are never handled here – the server keeps them.
 *
 * All paths are resolved against the Vite `base` (`/homeapp/` in production), because the app is
 * mounted as an extension of the ioBroker web adapter and must also work behind reverse proxies with
 * a path prefix. The live push channel (WebSocket) lives in lib/store/connection.ts.
 */
import type { CustomDashboard } from './widgets';
import type { ExtensionManifest, InstalledExtension } from './extensions';
import { getLocale, t } from './i18n.ts';
import type {
  ActiveAlert,
  AppConfig,
  CameraInfo,
  Device,
  EnergyConfig,
  MotionEvent,
  ObjectHit,
  PrinterCommand,
  PrinterData,
  PrinterTempHistory,
  Room,
  Scene,
  Series,
  SpotifyCollection,
  SpotifyCommand,
  SpotifyDevice,
  SpotifySearchResult,
  SpotifyState,
  SpotifyTrack,
  StateEntry,
  Status,
  KioskAgent,
  PushoverConfig,
  PushoverStatus,
  VentilationData,
  WasteData,
  WasteDay,
  WasteEntry,
  WasteField,
  WasteFile,
  WasteItem,
  WasteRule,
} from './types';

/** Path relative to the adapter's web-extension mount point (leading slashes of `path` are ignored). */
export const appPath = (path: string) => `${import.meta.env.BASE_URL}${path.replace(/^\/+/, '')}`;

/**
 * JSON fetch wrapper; turns non-2xx responses into an Error carrying the server's `error` message.
 * Requests with a body are sent as JSON unless `init.headers` sets another content type (uploads).
 * Every request names the language of the app, so the server answers (and words its errors) in it.
 * An empty answer (204) resolves to `undefined`.
 */
async function request<T = unknown>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(appPath(url), {
    ...init,
    headers: {
      'Accept-Language': getLocale(),
      ...(init?.body ? { 'Content-Type': 'application/json' } : {}),
      ...init?.headers,
    },
  });
  if (!res.ok) {
    let msg = t('app.errorStatus', { status: res.status });
    try {
      const body = (await res.json()) as { error?: unknown } | null;
      if (typeof body?.error === 'string' && body.error) msg = body.error;
    } catch {
      /* no JSON body (e.g. an HTML error page of a proxy) */
    }
    throw new Error(msg);
  }
  if (res.status === 204) return undefined as T;
  return res.json() as Promise<T>;
}

/** Everything the app needs on start-up, loaded with one request. */
export interface Bootstrap {
  config: AppConfig;
  states: Record<string, StateEntry>;
  status: Status;
  cameras: CameraInfo[];
  recentMotion: MotionEvent[];
  alerts: ActiveAlert[];
  /** 3D printer state; missing with older servers. */
  printer?: PrinterData;
  /** Spotify playback state; missing with older servers. */
  spotify?: SpotifyState;
  /** Upcoming waste pickups; missing with older servers. */
  waste?: WasteData | null;
  /** Ventilation advice; missing with older servers. */
  ventilation?: VentilationData | null;
  /** Manifests of the installed external modules; missing with older servers. */
  extensions?: ExtensionManifest[];
  /** The ioBroker user of the session and whether it may change the settings; missing with older servers. */
  access?: Access;
}

/** Who is logged in at the web adapter; only administrators may change the app's settings (see server app/access.js). */
export interface Access {
  /** ioBroker user name, e.g. `admin`; null without ioBroker (development server). */
  user: string | null;
  admin: boolean;
}

/**
 * A waste calendar as the settings page sees it before saving: the address (`url`) or uploaded file
 * (`file`), its dates under the unsaved assignment and the entries of every field to assign.
 */
export interface WastePreview {
  url?: string;
  file?: WasteFile;
  count: number;
  upcoming: number;
  last: string | null;
  kinds: WasteItem[];
  next: WasteDay[];
  entries: Record<WasteField, WasteEntry[]>;
}

/** What the waste preview evaluates: source, address or file, the assignment; `fresh` downloads again. */
export interface WastePreviewRequest {
  source: 'url' | 'file';
  url?: string;
  file?: WasteFile | null;
  field?: WasteField;
  mapping?: WasteRule[];
  fresh?: boolean;
}

/** Live preview of the pop-up schedule rules. */
export interface PopupPreview {
  /** Server time as text. */
  now: string;
  /** Number of enabled rules. */
  rules: number;
  motion: boolean;
  people: boolean;
}

/** All REST endpoints of the server. */
export const api = {
  bootstrap: () => request<Bootstrap>('/api/bootstrap'),
  /** Writes a datapoint value through the server. */
  setState: (id: string, value: unknown) => request('/api/state', { method: 'POST', body: JSON.stringify({ id, value }) }),
  runScene: (id: string) => request<{ ok: boolean; failed: number }>(`/api/scenes/${encodeURIComponent(id)}/run`, { method: 'POST' }),
  /** Recorded values of the given datapoints for the last `hours`. */
  history: (ids: string[], hours: number) =>
    request<Record<string, Series>>(`/api/history?ids=${encodeURIComponent(ids.join(','))}&hours=${hours}`),
  /** Searches ioBroker objects by id and name (max. 25 hits). */
  search: (q: string) => request<ObjectHit[]>(`/api/iobroker/search?q=${encodeURIComponent(q)}&limit=25`),
  /** The settings; the tokens of the webhook and the kiosk agents only for administrators. */
  getConfig: () => request<{ config: AppConfig; webhookToken?: string; kioskToken?: string }>('/api/config'),
  /** Wall display agents that reported to the server. */
  kioskAgents: () => request<{ agents: KioskAgent[] }>('/api/kiosk'),
  waste: () => request<WasteData>('/api/waste'),
  wasteRefresh: () => request<WasteData>('/api/waste/refresh', { method: 'POST' }),
  wastePreview: (preview: WastePreviewRequest) =>
    request<WastePreview>('/api/waste/preview', { method: 'POST', body: JSON.stringify(preview) }),
  /** Uploads a calendar file; it replaces the calendar once the settings are saved with the returned `file`. */
  wasteImport: (name: string, content: string) =>
    request<WastePreview & { file: WasteFile }>('/api/waste/import', { method: 'POST', body: JSON.stringify({ name, content }) }),
  pushoverStatus: () => request<PushoverStatus>('/api/pushover'),
  /** Sends a test message with the (unsaved) settings; empty keys = the stored ones. */
  pushoverTest: (cfg: PushoverConfig) => request<{ ok: boolean }>('/api/pushover/test', { method: 'POST', body: JSON.stringify(cfg) }),
  /** Saves the settings of all tabs (secrets sent empty keep their stored value). */
  saveConfig: (config: AppConfig) => request('/api/config', { method: 'PUT', body: JSON.stringify(config) }),
  /** Saves the freely designable start page (pushed to every browser); returns the cleaned version. */
  saveDashboard: (dashboard: CustomDashboard) =>
    request<{ ok: boolean; dashboard: CustomDashboard }>('/api/dashboard', { method: 'PUT', body: JSON.stringify(dashboard) }),
  /** Installed external modules incl. broken packages. */
  extensions: () => request<{ extensions: InstalledExtension[]; manifestVersion: number }>('/api/extensions'),
  /** Installs or updates an external module from a ZIP package or a module.json. */
  installExtension: (file: Blob) =>
    request<{ ok: boolean; manifest: ExtensionManifest; previousVersion: string | null }>('/api/extensions', {
      method: 'POST',
      body: file,
      headers: { 'Content-Type': 'application/octet-stream' },
    }),
  removeExtension: (id: string) => request<{ ok: boolean }>(`/api/extensions/${encodeURIComponent(id)}`, { method: 'DELETE' }),
  cameras: () => request<CameraInfo[]>('/api/cameras'),
  /** Scans ioBroker for rooms, devices, scenes, energy and weather datapoints. */
  /** Device proposal of the discovery; `scope` limits it to object folders, rooms and functions. */
  discover: (scope?: DiscoveryScope) => request<Discovery>('/api/discovery', { method: 'POST', body: JSON.stringify({ scope }) }),
  /** What a discovery can be limited to (object folders, ioBroker rooms and functions). */
  discoveryScopes: () => request<DiscoveryScopes>('/api/discovery/scopes'),
  /** The ioBroker adapters the app takes devices from automatically, with the state of their instances. */
  integrations: () => request<IntegrationsReport>('/api/integrations'),
  /** Which kinds of detection may pop up right now according to the saved rules (server time). */
  popupPreview: () => request<PopupPreview>('/api/popup-preview'),
  /** Which controlled datapoints the logged-in ioBroker user may not write (object ACL), incl. a fix script. */
  permissions: () => request<PermissionReport>('/api/iobroker/permissions'),
  /** Internet forecast for the configured location (`configured: false` until a location is set). */
  weather: () => request<WeatherData>('/api/weather'),
  geocode: (q: string) => request<GeoHit[]>(`/api/weather/geocode?q=${encodeURIComponent(q)}`),
  radar: () => request<RadarIndex>('/api/weather/radar'),
  /** Acknowledges one notification (for every browser). */
  ackAlert: (id: string) => request<{ ok: boolean }>(`/api/alerts/${encodeURIComponent(id)}/ack`, { method: 'POST' }),
  /** Acknowledges every notification that waits for it. */
  ackAllAlerts: () => request<{ ok: boolean; acknowledged: number }>('/api/alerts/ack', { method: 'POST' }),
  /** Temperature curves of the 3D printer (last ~30 minutes). */
  printerTemps: () => request<PrinterTempHistory>('/api/printer/temps'),
  /** Controls a Bambu Lab printer (pause, resume, stop, light, speed); answers with the new state. */
  printerCommand: (cmd: PrinterCommand) => request<PrinterData>('/api/printer/command', { method: 'POST', body: JSON.stringify(cmd) }),
  /** Controls Spotify playback (the server pushes the new state). */
  spotifyCommand: (cmd: SpotifyCommand) => request<{ ok: boolean }>('/api/spotify/command', { method: 'POST', body: JSON.stringify(cmd) }),
  /** Current Spotify playback state. */
  spotifyState: () => request<SpotifyState>('/api/spotify'),
  /** Spotify search: tracks, albums, artists and playlists (at most 10 each). */
  spotifySearch: (q: string) => request<SpotifySearchResult>(`/api/spotify/search?q=${encodeURIComponent(q)}`),
  spotifyPlaylists: () => request<SpotifyCollection[]>('/api/spotify/playlists'),
  spotifyDevices: () => request<SpotifyDevice[]>('/api/spotify/devices'),
  spotifyQueue: () => request<SpotifyTrack[]>('/api/spotify/queue'),
  spotifyRecent: () => request<SpotifyTrack[]>('/api/spotify/recent'),
  /** Removes the Spotify login from the server. */
  spotifyLogout: () => request<{ ok: boolean }>('/api/spotify/logout', { method: 'POST' }),

  /* web components of ioBroker adapters (lib/webComponents): every call runs with the rights of the user */
  /** The instances that bring web components and the ids of all instances. */
  webComponents: () => request<WebComponentCatalogAnswer>('/api/webcomponents'),
  wcGetState: (id: string) => request<{ state: unknown }>(`/api/wc/state?id=${encodeURIComponent(id)}`),
  wcSetState: (id: string, state: { val: unknown; ack: boolean }) =>
    request<{ ok: boolean }>('/api/wc/state', { method: 'POST', body: JSON.stringify({ id, state }) }),
  wcGetObject: (id: string) => request<{ object: unknown }>(`/api/wc/object?id=${encodeURIComponent(id)}`),
  wcObjectView: (type: string, start = '', end = '') =>
    request<{ objects: Record<string, unknown> }>(`/api/wc/view?${new URLSearchParams({ type, start, end })}`),
  wcHistory: (id: string, options: object) =>
    request<{ result: unknown }>(`/api/wc/history?${new URLSearchParams({ id, options: JSON.stringify(options ?? {}) })}`),
  wcSendTo: (instance: string, command: string, data: unknown) =>
    request<{ result: unknown }>('/api/wc/sendto', { method: 'POST', body: JSON.stringify({ instance, command, data }) }),
};

/** Answer of `/api/webcomponents`: the instance objects as far as the web components need them. */
export interface WebComponentCatalogAnswer {
  instances: { _id: string; common: { name: string; version?: string; webComponents: unknown[] } }[];
  allInstances: string[];
}

/** Address that starts the Spotify login; Spotify returns to this app's address (must be registered as redirect URI). */
export const spotifyLoginUrl = () => `${appPath('/api/spotify/login')}?origin=${encodeURIComponent(location.origin)}`;
/** Redirect URI to register in the Spotify developer dashboard for the address this browser uses. */
export const spotifyRedirectUri = () => `${location.origin}${appPath('/api/spotify/callback')}`;

/** Result of the location search. */
export interface GeoHit {
  name: string;
  region: string;
  latitude: number;
  longitude: number;
  elevation: number | null;
}

/** RainViewer frame index: tile host plus the path of each radar frame (time in Unix seconds). */
export interface RadarIndex {
  host: string;
  frames: { time: number; path: string }[];
}

/** Forecast as delivered by the server (times are Unix seconds, `timezone` is the IANA name of the location). */
export interface WeatherData {
  configured: boolean;
  demo?: boolean;
  stale?: boolean;
  timezone: string;
  fetchedAt: number;
  current: {
    time: number;
    temp: number | null;
    feelsLike: number | null;
    humidity: number | null;
    pressure: number | null;
    wind: number | null;
    gust: number | null;
    windDir: number | null;
    precip: number | null;
    cloud: number | null;
    code: number | null;
    isDay: boolean;
    uv: number | null;
  };
  hourly: {
    t: number;
    temp: number | null;
    pop: number | null;
    precip: number | null;
    code: number | null;
    uv: number | null;
    isDay: boolean;
  }[];
  daily: {
    t: number;
    code: number | null;
    tMax: number | null;
    tMin: number | null;
    sunrise: number | null;
    sunset: number | null;
    daylight: number | null;
    uvMax: number | null;
    precip: number | null;
    pop: number | null;
    wind: number | null;
  }[];
  /** Precipitation (mm) per 15 minutes. */
  nowcast: { t: number; precip: number }[];
}

/** Result of the write-permission check for the controlled datapoints (for the user logged in at web). */
export interface PermissionReport {
  user?: string;
  groups?: string[];
  groupsAllowWrite?: boolean;
  total: number;
  missing?: string[];
  blocked: { id: string; owner?: string; ownerGroup?: string; state?: number }[];
  script: string;
}

/** An integration profile that found datapoints during a discovery run. */
export interface FoundIntegration {
  id: string;
  vendor: string;
  /** ioBroker adapter that provides the datapoints, e.g. `navimow`. */
  adapter: string;
  /** Generic areas: mower, pv, heatpump, climate, weatherStation … */
  areas: string[];
  /** Number of matching units (e.g. mowers) and of devices proposed for them. */
  units: number;
  devices: number;
}

/** Parts of the installation a discovery is limited to; within a kind alternatives, the kinds narrow each other. */
export interface DiscoveryScope {
  /** Object id prefixes, e.g. `hue.0` or `zigbee.0.Kitchen`. */
  folders?: string[];
  /** Room enums (`enum.rooms.*`). */
  rooms?: string[];
  /** Function enums (`enum.functions.*`). */
  functions?: string[];
}

/** One entry to limit the discovery to, with the number of datapoints inside. */
export interface ScopeOption {
  id: string;
  name: string;
  count: number;
}

/** Answer of `/api/discovery/scopes`. */
export interface DiscoveryScopes {
  folders: ScopeOption[];
  rooms: ScopeOption[];
  functions: ScopeOption[];
}

/** Result of the automatic discovery (a proposal, not yet saved). */
export interface Discovery {
  rooms: Room[];
  devices: Device[];
  energy: EnergyConfig | null;
  scenes: Scene[];
  weather: { states: Record<string, string> } | null;
  /** The integrations (ioBroker adapters with a known layout) the proposal comes from. */
  integrations?: FoundIntegration[];
}

/** A known integration with the state of its ioBroker adapter (Settings → Help). */
export interface IntegrationStatus {
  id: string;
  areas: string[];
  vendor: string;
  adapter: string;
  /** `profile`: declarative integration profile; `code`: built-in discovery (Hue, Homematic). */
  discovery: 'profile' | 'code';
  /** An own profile from the data directory of the instance. */
  own: boolean;
  /** Installed instances of the adapter; null when unknown (demo mode). */
  instances: { id: string; enabled: boolean; alive: boolean }[] | null;
  /** Configured devices whose datapoints come from this adapter. */
  devices: number;
}

/** Answer of `/api/integrations`. */
export interface IntegrationsReport {
  demo: boolean;
  integrations: IntegrationStatus[];
  /** Own profiles that could not be loaded. */
  profileErrors: { file: string; error: string }[];
}

/** Resolution / compression level of a camera snapshot. */
export type SnapshotQuality = 'low' | 'balanced' | 'high';

/** Address of a single camera picture; the refreshing image adds a timestamp that defeats the browser cache. */
export const snapshotPath = (id: string, quality: SnapshotQuality = 'balanced') =>
  `${appPath(`/api/cameras/${encodeURIComponent(id)}/snapshot`)}?q=${quality}`;
/** URL of the MJPEG live stream of a camera. */
export const streamUrl = (id: string) => appPath(`/api/cameras/${encodeURIComponent(id)}/stream`);

/** Webcam picture of the 3D printer without cache buster (the refreshing image adds one). */
export const PRINTER_SNAPSHOT_URL = appPath('/api/printer/snapshot');
/** MJPEG live stream of the printer webcam. */
export const PRINTER_STREAM_URL = appPath('/api/printer/stream');
