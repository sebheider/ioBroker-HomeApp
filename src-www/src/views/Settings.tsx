/**
 * Settings page (loaded on demand). Edits a local draft of the configuration and saves it in one go;
 * the individual tabs live in ./settings/.
 */
import { useEffect, useMemo, useRef, useState, type ComponentType } from 'react';
import {
  Bell,
  BellRing,
  Camera,
  ChevronDown,
  CloudOff,
  CloudSun,
  Fan,
  Info,
  LayoutGrid,
  LayoutList,
  LifeBuoy,
  Lock,
  MonitorSmartphone,
  Music,
  Network,
  Plug,
  Printer3d,
  Puzzle,
  Radar,
  RotateCw,
  Save,
  Search,
  Sparkles,
  Trash2,
  Zap,
  type LucideIcon,
} from 'lucide-react';
import { api } from '../lib/api';
import { useStore } from '../lib/store';
import type { AppConfig } from '../lib/types';
import { Empty, Loading, Modal, PageHeader } from '../components/ui';
import type { TabProps } from './settings/shared';
import { ConnectionTab } from './settings/ConnectionTab';
import { DevicesTab } from './settings/DevicesTab';
import { RoomsTab } from './settings/RoomsTab';
import { ScenesTab } from './settings/ScenesTab';
import { CamerasTab } from './settings/CamerasTab';
import { EnergyTab } from './settings/EnergyTab';
import { WeatherTab } from './settings/WeatherTab';
import { GeneralTab } from './settings/GeneralTab';
import { LayoutTab } from './settings/LayoutTab';
import { AlertsTab } from './settings/AlertsTab';
import { DisplayTab } from './settings/DisplayTab';
import { PrinterTab } from './settings/PrinterTab';
import { SpotifyTab } from './settings/SpotifyTab';
import { KioskTab } from './settings/KioskTab';
import { WasteTab } from './settings/WasteTab';
import { VentilationTab } from './settings/VentilationTab';
import { PushoverTab } from './settings/PushoverTab';
import { ModulesTab } from './settings/ModulesTab';
import { HelpTab } from './settings/HelpTab';
import { t, intlLocale } from '../lib/i18n';
import { AREA_LABELS, type SettingsArea } from '../lib/setupGuide';
import { GuideBox } from './settings/Guide';

/** A settings area (the ids are shared with the explanations of lib/setupGuide.ts). */
type Tab = SettingsArea;

/** Tabs in display order with their components. */
const TABS: { id: Tab; label: string; group: string; description: string; icon: LucideIcon; Component: ComponentType<TabProps> }[] = [
  {
    id: 'display',
    label: AREA_LABELS.display,
    group: 'settings.everydayUse',
    description: 'settings.designAnimationDetailMenuKiosk',
    icon: MonitorSmartphone,
    Component: DisplayTab,
  },
  {
    id: 'layout',
    label: AREA_LABELS.layout,
    group: 'settings.everydayUse',
    description: 'settings.groupLightsAndClimateSort',
    icon: LayoutList,
    Component: LayoutTab,
  },
  {
    id: 'alerts',
    label: AREA_LABELS.alerts,
    group: 'settings.everydayUse',
    description: 'settings.configureAlertsAndNotices',
    icon: Bell,
    Component: AlertsTab,
  },
  {
    id: 'pushover',
    label: AREA_LABELS.pushover,
    group: 'settings.everydayUse',
    description: 'settings.pushNotificationsOnYourPhone',
    icon: BellRing,
    Component: PushoverTab,
  },
  {
    id: 'rooms',
    label: AREA_LABELS.rooms,
    group: 'settings.myHome',
    description: 'settings.nameRoomsAssignFloorsAnd',
    icon: LayoutGrid,
    Component: RoomsTab,
  },
  {
    id: 'devices',
    label: AREA_LABELS.devices,
    group: 'settings.myHome',
    description: 'settings.findDevicesMapDatapointsAnd',
    icon: Plug,
    Component: DevicesTab,
  },
  {
    id: 'scenes',
    label: AREA_LABELS.scenes,
    group: 'settings.myHome',
    description: 'settings.runSeveralActionsWithOne',
    icon: Sparkles,
    Component: ScenesTab,
  },
  {
    id: 'cameras',
    label: AREA_LABELS.cameras,
    group: 'settings.features',
    description: 'settings.configureCamerasMotionDetectionPreviews',
    icon: Camera,
    Component: CamerasTab,
  },
  {
    id: 'printer',
    label: AREA_LABELS.printer,
    group: 'settings.features',
    description: 'settings.connectOctoprintOrBambuLab',
    icon: Printer3d,
    Component: PrinterTab,
  },
  {
    id: 'spotify',
    label: AREA_LABELS.spotify,
    group: 'settings.features',
    description: 'settings.connectASpotifyAccountChoose',
    icon: Music,
    Component: SpotifyTab,
  },
  {
    id: 'weather',
    label: AREA_LABELS.weather,
    group: 'settings.features',
    description: 'settings.configureTheLocationWeatherStation',
    icon: CloudSun,
    Component: WeatherTab,
  },
  {
    id: 'waste',
    label: AREA_LABELS.waste,
    group: 'settings.features',
    description: 'settings.subscribeToACollectionCalendar',
    icon: Trash2,
    Component: WasteTab,
  },
  {
    id: 'ventilation',
    label: AREA_LABELS.ventilation,
    group: 'settings.features',
    description: 'settings.ventilationAdviceBasedOnHumidity',
    icon: Fan,
    Component: VentilationTab,
  },
  {
    id: 'kiosk',
    label: AREA_LABELS.kiosk,
    group: 'settings.features',
    description: 'settings.ld2410PresenceRadarLightSensor',
    icon: Radar,
    Component: KioskTab,
  },
  {
    id: 'energy',
    label: AREA_LABELS.energy,
    group: 'settings.features',
    description: 'settings.mapSolarBatteryGridAnd',
    icon: Zap,
    Component: EnergyTab,
  },
  {
    id: 'general',
    label: AREA_LABELS.general,
    group: 'settings.system',
    description: 'settings.appNameVersionReleaseNotes',
    icon: Info,
    Component: GeneralTab,
  },
  {
    id: 'modules',
    label: AREA_LABELS.modules,
    group: 'settings.system',
    description: 'settings.disableBuiltInModulesInstall',
    icon: Puzzle,
    Component: ModulesTab,
  },
  {
    id: 'connection',
    label: AREA_LABELS.connection,
    group: 'settings.system',
    description: 'settings.configureTheDataSourceAnd',
    icon: Network,
    Component: ConnectionTab,
  },
  {
    id: 'help',
    label: AREA_LABELS.help,
    group: 'settings.system',
    description: 'settings.gettingStartedTipsFrequentlyAsked',
    icon: LifeBuoy,
    Component: HelpTab,
  },
];
/** Group headings in the order of their first area. */
const GROUPS = [...new Set(TABS.map((t) => t.group))];

/** The given areas sorted into their groups; groups without a match are left out (used by picker and side nav). */
const groupTabs = (tabs: TabInfo[]) =>
  GROUPS.map((group) => ({ group, entries: tabs.filter((t) => t.group === group) })).filter((g) => g.entries.length > 0);

/** Area to open from the address (`?tab=spotify`, used when Spotify's login returns). */
function tabFromAddress(): Tab {
  const tab = new URLSearchParams(location.search).get('tab');
  return TABS.some((t) => t.id === tab) ? (tab as Tab) : 'display';
}

/** Announces the result of a Spotify login (`spotify=connected|error`, `message`) once and cleans the address. */
function useLoginResult() {
  const toast = useStore((s) => s.toast);
  useEffect(() => {
    const params = new URLSearchParams(location.search);
    const result = params.get('spotify');
    if (result === 'connected') toast(t('settings.spotifyConnected'), 'success');
    else if (result === 'error') toast('Spotify: ' + (params.get('message') || t('settings.connectionFailed')), 'error');
    if (params.has('tab') || result) history.replaceState(null, '', `${location.pathname}${location.hash}`);
  }, []);
}

type TabInfo = (typeof TABS)[number];

/** Areas whose label, group or description contain the search text. */
const searchTabs = (query: string) => {
  const q = query.trim().toLocaleLowerCase(intlLocale());
  return TABS.filter((tab) => `${t(tab.label)} ${t(tab.group)} ${t(tab.description)}`.toLocaleLowerCase(intlLocale()).includes(q));
};

/** Search field over the settings areas. */
function TabSearch({ query, setQuery, autoFocus = false }: { query: string; setQuery: (q: string) => void; autoFocus?: boolean }) {
  return (
    <div className="relative">
      <Search size={16} className="absolute left-3 top-1/2 -translate-y-1/2 text-muted pointer-events-none" />
      <input
        className="field !pl-9"
        type="search"
        placeholder={t('settings.findASection')}
        aria-label={t('settings.searchSettingsSections')}
        value={query}
        onChange={(e) => setQuery(e.target.value)}
        autoFocus={autoFocus}
      />
    </div>
  );
}

/**
 * Touch-friendly choice of the settings area (phones, tablets, kiosk in portrait format): a large button with
 * the current area opens a sheet with all areas as tiles, grouped and searchable.
 */
function TabPicker({ active, onPick }: { active: TabInfo; onPick: (tab: Tab) => void }) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const matches = searchTabs(query);
  const ActiveIcon = active.icon;
  const pick = (tab: Tab) => {
    onPick(tab);
    setOpen(false);
    setQuery('');
  };
  return (
    <div className="settings-select lg:hidden min-w-0">
      <button
        className="settings-picker glass w-full"
        onClick={() => setOpen(true)}
        aria-haspopup="dialog"
        aria-label={t('settings.settingsSectionLabelChangeSection', { label: t(active.label) })}
      >
        <span className="icon-bubble on tone-violet">
          <ActiveIcon size={20} />
        </span>
        <span className="flex-1 min-w-0 text-left">
          <span className="block text-xs text-muted">{t(active.group)}</span>
          <span className="block font-semibold truncate">{t(active.label)}</span>
        </span>
        <span className="hidden sm:inline text-sm text-muted">{t('settings.changeSection')}</span>
        <ChevronDown size={18} className="text-muted shrink-0" />
      </button>
      <Modal open={open} onClose={() => setOpen(false)} title={t('settings.settingsSection')} wide>
        <div className="grid gap-5">
          <TabSearch query={query} setQuery={setQuery} />
          {groupTabs(matches).map(({ group, entries }) => (
            <section key={group}>
              <h3 className="section-title mb-2">{t(group)}</h3>
              <div className="grid gap-2.5 sm:grid-cols-2">
                {entries.map((tabItem) => {
                  const Icon = tabItem.icon;
                  const current = tabItem.id === active.id;
                  return (
                    <button
                      key={tabItem.id}
                      className={`settings-tile ${current ? 'on' : ''}`}
                      onClick={() => pick(tabItem.id)}
                      aria-current={current ? 'page' : undefined}
                    >
                      <span className={`icon-bubble tone-violet ${current ? 'on' : ''}`}>
                        <Icon size={20} />
                      </span>
                      <span className="min-w-0">
                        <span className="block font-semibold">{t(tabItem.label)}</span>
                        <span className="block text-xs text-muted line-clamp-2">{t(tabItem.description)}</span>
                      </span>
                    </button>
                  );
                })}
              </div>
            </section>
          ))}
          {matches.length === 0 && (
            <p className="text-sm text-muted" role="status">
              {t('settings.noMatchingSectionFound')}
            </p>
          )}
        </div>
      </Modal>
    </div>
  );
}

/** Settings: edits a local draft of the configuration and saves it in one go. */
export function SettingsView() {
  const [draft, setDraft] = useState<AppConfig | null>(null);
  // JSON of the last saved config, used to detect unsaved changes
  const [saved, setSaved] = useState<string>('');
  const [webhookToken, setToken] = useState('');
  const [kioskToken, setKioskToken] = useState('');
  const toast = useStore((s) => s.toast);
  // only ioBroker administrators may change the settings shared by all devices (the server checks it, too)
  const access = useStore((s) => s.access);
  const [tab, setTab] = useState<Tab>(tabFromAddress);
  useLoginResult();
  const [query, setQuery] = useState('');
  const [saving, setSaving] = useState(false);
  const [loadError, setLoadError] = useState('');
  const savingRef = useRef(false);
  // serialising the whole draft is not free, so only redo it when the draft changes
  const dirty = useMemo(() => draft !== null && JSON.stringify(draft) !== saved, [draft, saved]);

  const load = () =>
    api.getConfig().then(({ config, webhookToken, kioskToken }) => {
      setDraft(config);
      setSaved(JSON.stringify(config));
      setToken(webhookToken ?? '');
      setKioskToken(kioskToken ?? '');
    });
  const initialLoad = () => {
    setLoadError('');
    load().catch((e: Error) => setLoadError(e.message || t('settings.theConfigurationCouldNotBe')));
  };
  useEffect(initialLoad, []);
  useEffect(() => {
    if (!dirty) return;
    const warn = (event: BeforeUnloadEvent) => {
      event.preventDefault();
    };
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [dirty]);

  if (!draft) {
    if (!loadError) return <Loading />;
    return (
      <div>
        <PageHeader title={t('common.settings')} />
        <Empty icon={<CloudOff size={28} />} title={t('settings.settingsUnavailable')} text={t(loadError)}>
          <button className="btn primary" onClick={initialLoad}>
            <RotateCw size={15} /> {t('common.tryAgain')}
          </button>
        </Empty>
      </div>
    );
  }

  const save = async () => {
    if (savingRef.current) return;
    savingRef.current = true;
    setSaving(true);
    try {
      await api.saveConfig(draft);
      toast(t('settings.settingsSaved'), 'success');
      // reload so that masked secrets reflect what the server stored
      await load();
    } catch (e) {
      toast((e as Error).message, 'error');
    } finally {
      savingRef.current = false;
      setSaving(false);
    }
  };

  // a new area starts at the top of the page, where the picker shows which one is open
  const pickTab = (next: Tab) => {
    setTab(next);
    document.querySelector('main')?.scrollTo({ top: 0 });
  };
  const props: TabProps = { draft, setDraft, webhookToken, kioskToken, openTab: pickTab };
  const active = TABS.find((t) => t.id === tab)!;
  // "Display & controls" only affects this browser and stays open to everybody
  const readOnly = !access.admin && tab !== 'display';
  const Active = active.Component;
  const matches = searchTabs(query);
  return (
    <div>
      <PageHeader title={t('common.settings')} subtitle={t('settings.yourHomeAndYourInterface')}>
        <button className="btn primary" disabled={!dirty || saving || !access.admin} onClick={save}>
          <Save size={16} /> {saving ? t('settings.saving') : t('common.save')}
        </button>
      </PageHeader>
      {!access.admin && (
        <p className="glass p-3 mb-4 text-sm flex items-start gap-2" role="status">
          <Lock size={16} className="mt-0.5 shrink-0" />
          {t('settings.onlyAdministratorsMayChange', { user: access.user ?? '?' })}
        </p>
      )}
      <div className="settings-grid grid lg:grid-cols-[15rem_minmax(0,1fr)] gap-5 items-start">
        <TabPicker active={active} onPick={pickTab} />
        <nav aria-label={t('settings.searchSettingsSections')} className="settings-nav glass p-3 hidden lg:block">
          <div className="mb-4">
            <TabSearch query={query} setQuery={setQuery} />
          </div>
          <div className="grid gap-4">
            {groupTabs(matches).map(({ group, entries }) => (
              <div key={group}>
                <h2 className="text-xs text-muted font-semibold uppercase tracking-wider px-2 mb-1">{t(group)}</h2>
                <div className="flex flex-col gap-1">
                  {entries.map((tabItem) => {
                    const Icon = tabItem.icon;
                    return (
                      <button
                        key={tabItem.id}
                        aria-current={tab === tabItem.id ? 'page' : undefined}
                        aria-controls="settings-content"
                        className={`chip !rounded-xl text-left !justify-start ${tab === tabItem.id ? 'on' : ''}`}
                        onClick={() => setTab(tabItem.id)}
                      >
                        <Icon size={15} /> {t(tabItem.label)}
                      </button>
                    );
                  })}
                </div>
              </div>
            ))}
          </div>
          {matches.length === 0 && (
            <p className="text-sm text-muted p-2" role="status">
              {t('settings.noMatchingSectionFound')}
            </p>
          )}
        </nav>
        <section id="settings-content" aria-labelledby="settings-heading" className="min-w-0 max-w-5xl">
          <div className="mb-4">
            <h2 id="settings-heading" className="text-xl font-semibold">
              {t(active.label)}
            </h2>
            <p className="text-sm text-muted mt-1">{t(active.description)}</p>
            <p className="text-xs text-muted mt-2">
              {tab === 'display' ? t('settings.thisDeviceOnlyChangesTake') : t('settings.allDevicesClickSaveTo')}
            </p>
            {/* purpose, kind, prerequisites and what builds on this area (lib/setupGuide.ts) */}
            {tab !== 'help' && (
              <div className="mt-3">
                <GuideBox area={tab} draft={draft} onOpen={pickTab} />
              </div>
            )}
          </div>
          <fieldset disabled={saving || readOnly} className="min-w-0">
            <Active {...props} />
          </fieldset>
        </section>
      </div>
      {dirty && access.admin && (
        <div
          className="sticky bottom-3 z-20 glass !bg-[var(--bg2)] p-3 mt-4 flex flex-wrap items-center justify-between gap-3"
          role="status"
        >
          <span className="text-sm">{t('settings.unsavedChangesForAllDevices')}</span>
          <button className="btn primary" disabled={saving} onClick={save}>
            <Save size={16} /> {saving ? t('settings.saving') : t('settings.saveChanges')}
          </button>
        </div>
      )}
    </div>
  );
}
