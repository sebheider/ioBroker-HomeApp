/**
 * Guide to the configuration of the app: what each settings area is for, of which kind it is, what it
 * builds on and in which order a new installation is best set up.
 *
 * One description serves three places, so they never contradict each other:
 *   - the settings page shows a guide box per area (views/settings/Guide.tsx: purpose, kind, prerequisites,
 *     what builds on it),
 *   - the help shows the recommended order (SetupOrderCard),
 *   - the setup assistant (views/Setup.tsx) walks through exactly these steps.
 *
 * All texts are catalog keys (i18n/<language>/frontend.json, namespaces `guide` and `setup`), so the
 * explanations are translated like every other text of the app.
 */
import type { AppConfig, Status } from './types';

/** The areas of the settings page. */
export type SettingsArea =
  | 'display'
  | 'layout'
  | 'alerts'
  | 'pushover'
  | 'rooms'
  | 'devices'
  | 'scenes'
  | 'cameras'
  | 'printer'
  | 'spotify'
  | 'weather'
  | 'waste'
  | 'ventilation'
  | 'kiosk'
  | 'energy'
  | 'general'
  | 'modules'
  | 'connection'
  | 'help';

/** Catalog key of the name of every settings area. */
export const AREA_LABELS: Record<SettingsArea, string> = {
  display: 'common.displayControls',
  layout: 'settings.pagesOrder',
  alerts: 'common.notifications',
  pushover: 'settings.pushoverPhone',
  rooms: 'common.rooms',
  devices: 'common.devices',
  scenes: 'common.scenes',
  cameras: 'settings.camerasPopUps',
  printer: 'common.n3dPrinter',
  spotify: 'common.spotify',
  weather: 'common.weather',
  waste: 'common.wasteCollection',
  ventilation: 'common.ventilation',
  kiosk: 'common.kioskSensors',
  energy: 'common.pvSystem',
  general: 'settings.generalApp',
  modules: 'common.modules',
  connection: 'common.connectionsAccess',
  help: 'settings.helpTitle',
};

/**
 * What an area configures:
 *   - connection: connects HomeApp to a system or service (ioBroker, Surveillance Station, OctoPrint …),
 *   - home: rooms, devices and what is built from them – shared by all devices,
 *   - feature: an optional function on top of the home,
 *   - device: only this browser, effective immediately,
 *   - app: the app as a whole.
 */
export type AreaKind = 'connection' | 'home' | 'feature' | 'device' | 'app';

/** Name and explanation (catalog keys) and accent colour of every kind. */
export const KIND_INFO: Record<AreaKind, { label: string; hint: string; color: string }> = {
  connection: { label: 'guide.kind.connection', hint: 'guide.kind.connectionHint', color: '#38bdf8' },
  home: { label: 'guide.kind.home', hint: 'guide.kind.homeHint', color: '#a78bfa' },
  feature: { label: 'guide.kind.feature', hint: 'guide.kind.featureHint', color: '#34d399' },
  device: { label: 'guide.kind.device', hint: 'guide.kind.deviceHint', color: '#fbbf24' },
  app: { label: 'guide.kind.app', hint: 'guide.kind.appHint', color: '#94a3b8' },
};

/**
 * Where the data of an area comes from – the most important thing to know before setting it up:
 *   - adapter: from the objects an ioBroker adapter creates; without that adapter installed and running in
 *     ioBroker there is nothing to show (HomeApp never talks to the devices itself),
 *   - native: HomeApp talks to the service directly, no ioBroker adapter is needed,
 *   - mixed: partly direct, partly from ioBroker (see the text of the area),
 *   - app: a setting of the app itself, without external data.
 */
export type DataSource = 'adapter' | 'native' | 'mixed' | 'app';

/** Name, explanation (catalog keys) and accent colour of every data source. */
export const SOURCE_INFO: Record<DataSource, { label: string; text: string; color: string }> = {
  adapter: { label: 'guide.source.adapter', text: 'guide.source.adapterText', color: '#f59e0b' },
  native: { label: 'guide.source.native', text: 'guide.source.nativeText', color: '#10b981' },
  mixed: { label: 'guide.source.mixed', text: 'guide.source.mixedText', color: '#38bdf8' },
  app: { label: 'guide.source.app', text: 'guide.source.appText', color: '#94a3b8' },
};

/** Purpose, kind, data source and dependencies of one area. */
export interface AreaGuide {
  kind: AreaKind;
  source: DataSource;
  /** Catalog key: what exactly the data comes from (adapters or services); app settings share one text. */
  sourceText?: string;
  /**
   * Integration areas (lib/integrations.ts) whose known adapters are shown with their live state; `*` for
   * all known adapters.
   */
  adapters?: string[];
  /** Catalog key: what the area is for and how it relates to the others. */
  purpose: string;
  /** Areas that have to be set up first – without them this area cannot work. */
  requires: SettingsArea[];
  /** Areas this one takes data from when they are set up (it works without them). */
  uses: SettingsArea[];
}

export const AREA_GUIDE: Record<SettingsArea, AreaGuide> = {
  connection: {
    kind: 'connection',
    source: 'mixed',
    sourceText: 'guide.sourceOf.connection',
    purpose: 'guide.purpose.connection',
    requires: [],
    uses: [],
  },
  rooms: { kind: 'home', source: 'app', purpose: 'guide.purpose.rooms', requires: [], uses: [] },
  devices: {
    kind: 'home',
    source: 'adapter',
    sourceText: 'guide.sourceOf.devices',
    adapters: ['*'],
    purpose: 'guide.purpose.devices',
    requires: ['connection', 'rooms'],
    uses: [],
  },
  scenes: {
    kind: 'home',
    source: 'adapter',
    sourceText: 'guide.sourceOf.scenes',
    purpose: 'guide.purpose.scenes',
    requires: ['devices'],
    uses: [],
  },
  layout: { kind: 'home', source: 'app', purpose: 'guide.purpose.layout', requires: ['devices'], uses: ['rooms'] },
  energy: {
    kind: 'home',
    source: 'adapter',
    sourceText: 'guide.sourceOf.energy',
    adapters: ['pv'],
    purpose: 'guide.purpose.energy',
    requires: ['connection'],
    uses: [],
  },
  weather: {
    kind: 'feature',
    source: 'mixed',
    sourceText: 'guide.sourceOf.weather',
    adapters: ['weatherStation'],
    purpose: 'guide.purpose.weather',
    requires: [],
    uses: ['connection'],
  },
  ventilation: {
    kind: 'feature',
    source: 'mixed',
    sourceText: 'guide.sourceOf.ventilation',
    purpose: 'guide.purpose.ventilation',
    requires: ['rooms', 'devices'],
    uses: ['weather'],
  },
  waste: { kind: 'feature', source: 'native', sourceText: 'guide.sourceOf.waste', purpose: 'guide.purpose.waste', requires: [], uses: [] },
  cameras: {
    kind: 'feature',
    source: 'native',
    sourceText: 'guide.sourceOf.cameras',
    purpose: 'guide.purpose.cameras',
    requires: ['connection'],
    uses: [],
  },
  alerts: {
    kind: 'feature',
    source: 'adapter',
    sourceText: 'guide.sourceOf.alerts',
    purpose: 'guide.purpose.alerts',
    requires: ['connection'],
    uses: ['devices'],
  },
  pushover: {
    kind: 'connection',
    source: 'native',
    sourceText: 'guide.sourceOf.pushover',
    purpose: 'guide.purpose.pushover',
    requires: [],
    uses: ['alerts', 'cameras', 'waste', 'ventilation', 'printer'],
  },
  printer: {
    kind: 'connection',
    source: 'native',
    sourceText: 'guide.sourceOf.printer',
    purpose: 'guide.purpose.printer',
    requires: [],
    uses: [],
  },
  spotify: {
    kind: 'connection',
    source: 'native',
    sourceText: 'guide.sourceOf.spotify',
    purpose: 'guide.purpose.spotify',
    requires: [],
    uses: [],
  },
  kiosk: {
    kind: 'connection',
    source: 'native',
    sourceText: 'guide.sourceOf.kiosk',
    purpose: 'guide.purpose.kiosk',
    requires: [],
    uses: ['display'],
  },
  display: { kind: 'device', source: 'app', purpose: 'guide.purpose.display', requires: [], uses: ['kiosk'] },
  general: { kind: 'app', source: 'app', purpose: 'guide.purpose.general', requires: [], uses: [] },
  modules: { kind: 'app', source: 'app', purpose: 'guide.purpose.modules', requires: [], uses: [] },
  help: { kind: 'app', source: 'app', purpose: 'guide.purpose.help', requires: [], uses: [] },
};

/** Areas that require or use `area` (what builds on it), in the order of the settings. */
export const dependentsOf = (area: SettingsArea): SettingsArea[] =>
  (Object.keys(AREA_GUIDE) as SettingsArea[]).filter(
    (other) => AREA_GUIDE[other].requires.includes(area) || AREA_GUIDE[other].uses.includes(area),
  );

/**
 * Whether an area is set up yet, as far as the draft tells: true / false, or null for areas where that
 * cannot be judged (e.g. the display of this device). In demo mode the sample installation counts as home.
 */
export function areaConfigured(area: SettingsArea, draft: AppConfig, status: Status | null): boolean | null {
  const demoHome = Boolean(status?.demo);
  switch (area) {
    case 'connection':
      return Boolean(status?.demo || status?.source.connected);
    case 'rooms':
      return demoHome || draft.rooms.length > 0;
    case 'devices':
      return demoHome || draft.devices.length > 0;
    case 'scenes':
      return demoHome || draft.scenes.length > 0;
    case 'weather':
      return draft.weather.latitude != null || Object.keys(draft.weather.states).length > 0;
    case 'alerts':
      return draft.alerts.length > 0;
    case 'energy':
      return draft.energy.enabled;
    case 'cameras':
      return draft.surveillance.enabled || Boolean(draft.frigate?.enabled);
    default:
      return null;
  }
}

/* ------------------------------------------------------------ setup assistant */

/** Optional systems the assistant asks for; each adds its step and switches its built-in module. */
export type SystemId =
  'pv' | 'weather' | 'mower' | 'ventilation' | 'waste' | 'cameras' | 'alerts' | 'pushover' | 'printer' | 'spotify' | 'kiosk';

/** Built-in modules that can be switched off (config.modules). */
type ModuleId = keyof AppConfig['modules'];

/**
 * A system the user can choose: name and explanation (catalog keys), where its data comes from (which groups
 * the choice), what it needs in ioBroker or as a service, and the module it switches.
 */
export interface SystemInfo {
  id: SystemId;
  label: string;
  description: string;
  source: 'adapter' | 'native';
  /** Catalog key: the adapter (with examples) or the service the system needs. */
  needs: string;
  /** Integration areas whose known adapters are shown with their live state. */
  adapters?: string[];
  module?: ModuleId;
}

/** The two groups of the choice: systems that need an ioBroker adapter, and those HomeApp runs by itself. */
export const SYSTEM_GROUPS = [
  { source: 'adapter', title: 'setup.group.adapter', text: 'setup.group.adapterText' },
  { source: 'native', title: 'setup.group.native', text: 'setup.group.nativeText' },
] as const;

/** The choosable systems in display order. */
export const SYSTEMS: SystemInfo[] = [
  { id: 'pv', label: 'common.pvSystem', description: 'setup.system.pv', source: 'adapter', needs: 'setup.needs.pv', adapters: ['pv'] },
  {
    id: 'mower',
    label: 'common.lawnMower',
    description: 'setup.system.mower',
    source: 'adapter',
    needs: 'setup.needs.mower',
    adapters: ['mower'],
    module: 'mower',
  },
  {
    id: 'ventilation',
    label: 'common.ventilation',
    description: 'setup.system.ventilation',
    source: 'adapter',
    needs: 'setup.needs.ventilation',
  },
  { id: 'alerts', label: 'common.notifications', description: 'setup.system.alerts', source: 'adapter', needs: 'setup.needs.alerts' },
  {
    id: 'weather',
    label: 'common.weather',
    description: 'setup.system.weather',
    source: 'native',
    needs: 'setup.needs.weather',
    module: 'weather',
  },
  { id: 'cameras', label: 'settings.camerasPopUps', description: 'setup.system.cameras', source: 'native', needs: 'setup.needs.cameras' },
  { id: 'waste', label: 'common.wasteCollection', description: 'setup.system.waste', source: 'native', needs: 'setup.needs.waste' },
  {
    id: 'pushover',
    label: 'settings.pushoverPhone',
    description: 'setup.system.pushover',
    source: 'native',
    needs: 'setup.needs.pushover',
  },
  {
    id: 'printer',
    label: 'common.n3dPrinter',
    description: 'setup.system.printer',
    source: 'native',
    needs: 'setup.needs.printer',
    module: 'printer',
  },
  {
    id: 'spotify',
    label: 'common.spotify',
    description: 'setup.system.spotify',
    source: 'native',
    needs: 'setup.needs.spotify',
    module: 'spotify',
  },
  { id: 'kiosk', label: 'common.kioskSensors', description: 'setup.system.kiosk', source: 'native', needs: 'setup.needs.kiosk' },
];

/** Choice of a first run: what most homes want and costs nothing to set up. */
export const DEFAULT_SYSTEMS: SystemId[] = ['weather', 'alerts'];

/** A step of the assistant. */
export interface SetupStep {
  id: string;
  /** Catalog key of the title. */
  title: string;
  /** Catalog key: what to do in this step. */
  intro: string;
  /** Settings area the step edits (its guide box is shown). */
  area?: SettingsArea;
  /** Settings area the step belongs to without editing it as a whole (the help links it). */
  opens?: SettingsArea;
  /** Only with this system chosen. */
  system?: SystemId;
  /** Part of the home setup (left out in demo mode, which shows the sample installation instead). */
  home?: boolean;
}

/**
 * Every step in the recommended order: first the connection, then the home from the device discovery to
 * the scenes, then the chosen functions – Pushover last, because it delivers what the others report.
 */
export const SETUP_STEPS: SetupStep[] = [
  { id: 'systems', title: 'setup.step.systems', intro: 'setup.intro.systems' },
  { id: 'connection', title: 'setup.step.connection', intro: 'setup.intro.connection', area: 'connection' },
  // the discovery creates the rooms its devices need, so it comes before the rooms (and has no guide box)
  { id: 'discovery', title: 'setup.step.discovery', intro: 'setup.intro.discovery', opens: 'devices', home: true },
  { id: 'rooms', title: 'setup.step.rooms', intro: 'setup.intro.rooms', area: 'rooms', home: true },
  { id: 'devices', title: 'setup.step.devices', intro: 'setup.intro.devices', area: 'devices', home: true },
  { id: 'scenes', title: 'setup.step.scenes', intro: 'setup.intro.scenes', area: 'scenes', home: true },
  { id: 'energy', title: 'common.pvSystem', intro: 'setup.intro.energy', area: 'energy', system: 'pv' },
  { id: 'weather', title: 'common.weather', intro: 'setup.intro.weather', area: 'weather', system: 'weather' },
  { id: 'mower', title: 'common.lawnMower', intro: 'setup.intro.mower', system: 'mower' },
  { id: 'ventilation', title: 'common.ventilation', intro: 'setup.intro.ventilation', area: 'ventilation', system: 'ventilation' },
  // the camera systems (Surveillance Station, Frigate) are connected (and saved) before their cameras can be chosen
  { id: 'surveillance', title: 'setup.step.cameraSystems', intro: 'setup.intro.surveillance', area: 'connection', system: 'cameras' },
  { id: 'cameras', title: 'settings.camerasPopUps', intro: 'setup.intro.cameras', area: 'cameras', system: 'cameras' },
  { id: 'waste', title: 'common.wasteCollection', intro: 'setup.intro.waste', area: 'waste', system: 'waste' },
  { id: 'printer', title: 'common.n3dPrinter', intro: 'setup.intro.printer', area: 'printer', system: 'printer' },
  { id: 'spotify', title: 'common.spotify', intro: 'setup.intro.spotify', area: 'spotify', system: 'spotify' },
  { id: 'kiosk', title: 'common.kioskSensors', intro: 'setup.intro.kiosk', area: 'kiosk', system: 'kiosk' },
  { id: 'alerts', title: 'common.notifications', intro: 'setup.intro.alerts', area: 'alerts', system: 'alerts' },
  { id: 'pushover', title: 'settings.pushoverPhone', intro: 'setup.intro.pushover', area: 'pushover', system: 'pushover' },
  { id: 'finish', title: 'setup.step.finish', intro: 'setup.intro.finish' },
];

/**
 * The steps for a choice of systems: the fixed steps, the steps of the chosen systems, without the home
 * steps in demo mode.
 * @param systems the chosen systems
 * @param demo whether the saved configuration shows the sample installation
 */
export function buildSteps(systems: readonly SystemId[], demo: boolean): SetupStep[] {
  return SETUP_STEPS.filter((step) => (!step.system || systems.includes(step.system)) && !(demo && step.home));
}

/**
 * The draft with the choice of the assistant applied: the built-in modules of chosen systems are on, those
 * of other systems off (they can be switched on again under Settings → Modules); the choice is remembered.
 */
export function applySystems(draft: AppConfig, systems: readonly SystemId[]): AppConfig {
  const modules = { ...draft.modules };
  for (const system of SYSTEMS) if (system.module) modules[system.module] = systems.includes(system.id);
  return { ...draft, modules, setup: { ...(draft.setup ?? { completed: false, completedAt: null }), systems: [...systems] } };
}

/** The draft marked as set up (the assistant no longer opens by itself). */
export const completeSetup = (draft: AppConfig, now = new Date()): AppConfig => ({
  ...draft,
  setup: { systems: draft.setup?.systems ?? [], completed: true, completedAt: now.toISOString() },
});
