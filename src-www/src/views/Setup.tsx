/**
 * Setup assistant ("Einrichtungsassistent", page `#setup`, loaded on demand).
 *
 * Guides through the configuration in the recommended order of lib/setupGuide.ts: it first asks which
 * systems the home has, then leads through the connection, the device discovery, rooms, the assignment of
 * the devices and the scenes, then through the chosen functions (PV system, weather, cameras, 3D printer …)
 * and ends with Pushover, which delivers what the others report. Every step is the matching settings area
 * itself, so assistant and settings always configure the same; each step explains its purpose and
 * prerequisites (GuideBox). "Next" saves the step, so nothing is lost when the assistant is left early.
 *
 * App.tsx opens the assistant by itself for administrators on the first start, until it was completed or
 * skipped (`config.setup.completed`). It can be restarted any time (Settings → General & app, Help).
 */
import { useEffect, useRef, useState, type ComponentType } from 'react';
import { ArrowLeft, ArrowRight, Check, Circle, CircleDashed, Lock, ScanSearch, Square, SquareCheck, X } from 'lucide-react';
import { api } from '../lib/api';
import { useStore } from '../lib/store';
import { setAppLocale, t } from '../lib/i18n';
import type { AppConfig } from '../lib/types';
import {
  DEFAULT_SYSTEMS,
  SOURCE_INFO,
  SYSTEMS,
  SYSTEM_GROUPS,
  applySystems,
  areaConfigured,
  buildSteps,
  completeSetup,
  type SetupStep,
  type SystemId,
} from '../lib/setupGuide';
import { Empty, Loading, PageHeader } from '../components/ui';
import { Card, Field, type TabProps } from './settings/shared';
import { GuideBox, SourceChip } from './settings/Guide';
import { LanguageSelect } from './settings/LanguageSelect';
import { IntegrationsCard, KnownAdapters } from './settings/IntegrationsCard';
import { DiscoveryDialog } from './settings/DiscoveryDialog';
import { ConnectionTab } from './settings/ConnectionTab';
import { RoomsTab } from './settings/RoomsTab';
import { DevicesTab } from './settings/DevicesTab';
import { ScenesTab } from './settings/ScenesTab';
import { EnergyTab } from './settings/EnergyTab';
import { WeatherTab } from './settings/WeatherTab';
import { VentilationTab } from './settings/VentilationTab';
import { WasteTab } from './settings/WasteTab';
import { CamerasTab } from './settings/CamerasTab';
import { PrinterTab } from './settings/PrinterTab';
import { SpotifyTab } from './settings/SpotifyTab';
import { KioskTab } from './settings/KioskTab';
import { AlertsTab } from './settings/AlertsTab';
import { PushoverTab } from './settings/PushoverTab';

const KNOWN_SYSTEMS = new Set<string>(SYSTEMS.map((system) => system.id));
/** The stored choice, without ids an older or newer version may have written. */
const systemsOf = (ids: string[] = []) => ids.filter((id): id is SystemId => KNOWN_SYSTEMS.has(id));

/* ------------------------------------------------------------ steps of their own */

/**
 * First step: language of the app and the choice of the systems the home has. The systems are grouped by
 * where their data comes from – an ioBroker adapter that has to be installed, or HomeApp itself – and every
 * one names what it needs, with the live state of the adapters the discovery knows for it.
 */
function SystemsStep({
  draft,
  setDraft,
  systems,
  setSystems,
}: Pick<TabProps, 'draft' | 'setDraft'> & { systems: SystemId[]; setSystems: (s: SystemId[]) => void }) {
  const toggle = (id: SystemId) => setSystems(systems.includes(id) ? systems.filter((x) => x !== id) : [...systems, id]);
  return (
    <>
      <Card title="setup.languageTitle">
        <Field label="settings.general.defaultLanguage" hint="setup.languageHint">
          <LanguageSelect
            value={draft.app.language ?? 'auto'}
            onChange={(language) => {
              setDraft({ ...draft, app: { ...draft.app, language } });
              // the assistant itself switches right away
              setAppLocale(language);
            }}
            autoLabel={t('settings.general.automaticBrowserLanguage')}
          />
        </Field>
      </Card>
      <Card title="setup.alwaysTitle" right={<SourceChip source="adapter" />}>
        <p className="text-sm text-muted">{t('setup.alwaysText')}</p>
        <p className="text-sm mt-2">{t('setup.alwaysAdapters')}</p>
        <KnownAdapters areas={['*']} className="mt-2" />
      </Card>
      {SYSTEM_GROUPS.map((group) => (
        <Card key={group.source} title={group.title} right={<SourceChip source={group.source} />}>
          <p className="text-sm text-muted mb-3">{t(group.text)}</p>
          <div className="grid sm:grid-cols-2 gap-2">
            {SYSTEMS.filter((system) => system.source === group.source).map((system) => {
              const on = systems.includes(system.id);
              return (
                <button
                  key={system.id}
                  type="button"
                  role="checkbox"
                  aria-checked={on}
                  onClick={() => toggle(system.id)}
                  className={`text-left rounded-2xl border p-3 transition-colors ${on ? 'border-violet-400/60 bg-violet-500/10' : 'border-line hover:bg-white/5'}`}
                >
                  <span className="flex items-center gap-2 font-medium text-sm">
                    {on ? <SquareCheck size={16} className="text-violet-300" aria-hidden /> : <Square size={16} aria-hidden />}
                    {t(system.label)}
                  </span>
                  <span className="block text-xs text-muted mt-1">{t(system.description)}</span>
                  <span className="block text-xs mt-2" style={{ color: SOURCE_INFO[system.source].color }}>
                    {t(system.needs)}
                  </span>
                  {system.adapters && <KnownAdapters areas={system.adapters} className="mt-1.5" />}
                </button>
              );
            })}
          </div>
        </Card>
      ))}
      <p className="text-xs text-muted">{t('setup.modulesHint')}</p>
    </>
  );
}

/** Device discovery: the adapters the discovery knows and the search itself, which fills the draft. */
function DiscoveryStep({ draft, setDraft }: TabProps) {
  const connected = useStore((s) => Boolean(s.status?.source.connected && !s.status.demo));
  const [open, setOpen] = useState(false);
  return (
    <>
      <IntegrationsCard />
      <Card title="setup.discoveryTitle">
        <p className="text-sm text-muted mb-3">{t('setup.discoveryText')}</p>
        <div className="flex flex-wrap items-center gap-3">
          <button className="btn primary" disabled={!connected} onClick={() => setOpen(true)}>
            <ScanSearch size={16} /> {t('settings.devices.discoverAutomatically')}
          </button>
          <span className="text-sm text-muted">
            {t('setup.draftSummary', { devices: draft.devices.length, rooms: draft.rooms.length, scenes: draft.scenes.length })}
          </span>
        </div>
        {!connected && <p className="text-xs text-amber-300 mt-2">{t('settings.devices.requiresALiveConnectionTo')}</p>}
      </Card>
      {open && <DiscoveryDialog draft={draft} setDraft={setDraft} onClose={() => setOpen(false)} />}
    </>
  );
}

/**
 * Lawn mower: it comes from the device discovery once the manufacturer's ioBroker adapter runs; this step
 * tells whether one was found and shows the state of the adapters the discovery knows for mowers.
 */
function MowerStep({ draft }: TabProps) {
  const mowers = draft.devices.filter((device) => device.type === 'mower');
  return (
    <Card title="common.lawnMower" right={<SourceChip source="adapter" />}>
      <p className="text-sm">{t('setup.needs.mower')}</p>
      <KnownAdapters areas={['mower']} className="mt-2" />
      <p className="text-sm mt-3">
        {mowers.length ? t('setup.mowerFound', { names: mowers.map((m) => m.name).join(', ') }) : t('setup.mowerMissing')}
      </p>
    </Card>
  );
}

/** Camera systems (Surveillance Station, Frigate): their connections (part of "Connections & access"), saved before the cameras step. */
const SurveillanceStep = (props: TabProps) => <ConnectionTab {...props} only="surveillance" />;

/** Last step: what is set up, what is still open and where to change it later. */
function FinishStep({ draft, steps }: { draft: AppConfig; steps: SetupStep[] }) {
  const status = useStore((s) => s.status);
  // one entry per area: the camera systems step repeats the area of the connection step
  const shown = steps.filter((step) => step.area && step.id !== 'surveillance');
  return (
    <>
      <Card title="setup.summaryTitle">
        <ul className="grid sm:grid-cols-2 gap-2">
          {shown.map((step) => {
            const done = areaConfigured(step.area!, draft, status);
            return (
              <li key={step.id} className="flex items-center gap-2 text-sm">
                {done === true && <Check size={15} className="text-emerald-400" aria-hidden />}
                {done === false && <CircleDashed size={15} className="text-amber-300" aria-hidden />}
                {done === null && <Circle size={12} className="text-muted" aria-hidden />}
                {t(step.title)}
                {done === false && <span className="text-xs text-muted">{t('setup.notYet')}</span>}
              </li>
            );
          })}
        </ul>
      </Card>
      <Card title="setup.nextTitle">
        <ul className="list-disc pl-5 space-y-1.5 text-sm">
          <li>{t('setup.nextSettings')}</li>
          <li>{t('setup.nextDisplay')}</li>
          <li>{t('setup.nextRestart')}</li>
        </ul>
      </Card>
    </>
  );
}

/** Steps that are a settings area as it is. */
const AREA_STEPS: Record<string, ComponentType<TabProps>> = {
  discovery: DiscoveryStep,
  rooms: RoomsTab,
  devices: DevicesTab,
  scenes: ScenesTab,
  energy: EnergyTab,
  weather: WeatherTab,
  mower: MowerStep,
  ventilation: VentilationTab,
  surveillance: SurveillanceStep,
  cameras: CamerasTab,
  waste: WasteTab,
  printer: PrinterTab,
  spotify: SpotifyTab,
  kiosk: KioskTab,
  alerts: AlertsTab,
  pushover: PushoverTab,
};

/** Numbered trail of the steps; finished ones can be opened again. */
function StepTrail({ steps, position, onPick }: { steps: SetupStep[]; position: number; onPick: (index: number) => void }) {
  return (
    <ol className="flex flex-wrap gap-1.5 mb-5" aria-label={t('setup.progress')}>
      {steps.map((step, i) => (
        <li key={step.id}>
          <button
            type="button"
            className={`chip !py-1 !px-2.5 !text-xs ${i === position ? 'on' : ''}`}
            aria-current={i === position ? 'step' : undefined}
            disabled={i > position}
            onClick={() => onPick(i)}
          >
            {i < position ? <Check size={12} aria-hidden /> : <span className="tabular-nums">{i + 1}</span>}
            {t(step.title)}
          </button>
        </li>
      ))}
    </ol>
  );
}

/* ------------------------------------------------------------ the assistant */

/** The setup assistant page. */
export function SetupView() {
  const access = useStore((s) => s.access);
  const setView = useStore((s) => s.setView);
  const toast = useStore((s) => s.toast);
  const [draft, setDraft] = useState<AppConfig | null>(null);
  // JSON of the stored configuration, to know whether a step has to be saved
  const [saved, setSaved] = useState('');
  // the stored data source decides about the home steps (a changed but unsaved choice does not)
  const [savedDemo, setSavedDemo] = useState(false);
  const [tokens, setTokens] = useState({ webhook: '', kiosk: '' });
  const [systems, setSystems] = useState<SystemId[] | null>(null);
  const [index, setIndex] = useState(0);
  const [busy, setBusy] = useState(false);
  const [loadError, setLoadError] = useState('');
  // stored default language; leaving the assistant without saving ends the preview of another one
  const savedLanguage = useRef<unknown>(undefined);

  const load = async () => {
    const { config, webhookToken, kioskToken } = await api.getConfig();
    savedLanguage.current = config.app.language;
    setDraft(config);
    setSaved(JSON.stringify(config));
    setSavedDemo(config.demo);
    setTokens({ webhook: webhookToken ?? '', kiosk: kioskToken ?? '' });
    // a restarted assistant starts from the stored choice
    setSystems((current) => current ?? (config.setup?.systems.length ? systemsOf(config.setup.systems) : DEFAULT_SYSTEMS));
  };
  useEffect(() => {
    load().catch((e: Error) => setLoadError(e.message || t('settings.theConfigurationCouldNotBe')));
    return () => {
      if (savedLanguage.current !== undefined) setAppLocale(savedLanguage.current);
    };
  }, []);

  if (!access.admin) {
    return (
      <div>
        <PageHeader title="setup.title" />
        <Empty
          icon={<Lock size={28} />}
          title="setup.adminOnlyTitle"
          text={t('settings.onlyAdministratorsMayChange', { user: access.user ?? '?' })}
        />
      </div>
    );
  }
  if (!draft || !systems) {
    if (!loadError) return <Loading />;
    return (
      <div>
        <PageHeader title="setup.title" />
        <Empty icon={<X size={28} />} title="settings.settingsUnavailable" text={loadError} />
      </div>
    );
  }

  // the steps follow the choice and the saved data source (the demo mode has no home of its own)
  const steps = buildSteps(systems, savedDemo);
  const position = Math.min(index, steps.length - 1);
  const step = steps[position];
  const dirty = JSON.stringify(draft) !== saved;
  const props: TabProps = { draft, setDraft, webhookToken: tokens.webhook, kioskToken: tokens.kiosk };
  const Body = AREA_STEPS[step.id];

  /** Saves a configuration; false (with an error message) if that failed. */
  const persist = async (next: AppConfig) => {
    setBusy(true);
    try {
      await api.saveConfig(next);
      await load();
      return true;
    } catch (e) {
      toast((e as Error).message, 'error');
      return false;
    } finally {
      setBusy(false);
    }
  };
  const goTo = (i: number) => {
    setIndex(i);
    document.querySelector('main')?.scrollTo({ top: 0 });
  };
  const next = async () => {
    let target = draft;
    if (step.id === 'systems') target = applySystems(target, systems);
    if (step.id === 'finish') target = completeSetup(applySystems(target, systems));
    if (JSON.stringify(target) !== saved && !(await persist(target))) return;
    if (step.id === 'finish') {
      toast(t('setup.doneToast'), 'success');
      setView('home');
      return;
    }
    goTo(position + 1);
  };
  /** Leaves the assistant; the changes of the open step are kept. It opens again on the next start. */
  const later = async () => {
    if (dirty && !(await persist(draft))) return;
    setView('home');
  };
  /** Marks the setup as done without the assistant and opens the settings. */
  const skipAll = async () => {
    if (!(await persist(completeSetup(draft)))) return;
    toast(t('setup.skippedToast'), 'info');
    setView('settings');
  };

  return (
    <div>
      <PageHeader title="setup.title" subtitle={t('setup.stepOf', { step: position + 1, total: steps.length })}>
        <button className="btn" onClick={later} disabled={busy}>
          <X size={15} /> {t('setup.later')}
        </button>
      </PageHeader>
      <StepTrail steps={steps} position={position} onPick={(i) => i < position && goTo(i)} />
      <section className="max-w-5xl min-w-0" aria-labelledby="setup-step">
        <h2 id="setup-step" className="text-xl font-semibold">
          {t(step.title)}
        </h2>
        <p className="text-sm text-muted mt-1 mb-4">{t(step.intro)}</p>
        {step.area && (
          <div className="mb-4">
            <GuideBox area={step.area} draft={draft} />
          </div>
        )}
        <fieldset disabled={busy} className="min-w-0">
          {step.id === 'systems' && <SystemsStep draft={draft} setDraft={setDraft} systems={systems} setSystems={setSystems} />}
          {step.id === 'connection' && <ConnectionTab {...props} only="source" />}
          {step.id === 'finish' && <FinishStep draft={draft} steps={steps} />}
          {Body && <Body {...props} />}
        </fieldset>
      </section>
      <div className="sticky bottom-3 z-20 glass !bg-[var(--bg2)] p-3 mt-4 flex flex-wrap items-center gap-3">
        <button className="btn" disabled={position === 0 || busy} onClick={() => goTo(position - 1)}>
          <ArrowLeft size={15} /> {t('setup.back')}
        </button>
        <span className="text-xs text-muted flex-1 min-w-40">{dirty ? t('setup.unsavedHint') : ''}</span>
        {step.id === 'systems' && (
          <button className="btn" onClick={skipAll} disabled={busy}>
            {t('setup.skipAll')}
          </button>
        )}
        <button className="btn primary" onClick={next} disabled={busy}>
          {step.id === 'finish' ? (
            <>
              <Check size={15} /> {t('setup.finish')}
            </>
          ) : (
            <>
              {dirty || step.id === 'systems' ? t('setup.saveAndNext') : t('setup.next')} <ArrowRight size={15} />
            </>
          )}
        </button>
      </div>
    </div>
  );
}
