/**
 * Settings tab "Anzeige & Bedienung": display settings of THIS device (overview design, animation details, menu,
 * kiosk mode, night dimming, screensaver). They take effect immediately and are stored in the browser, not in the server
 * configuration, so the "Speichern" button is not needed here.
 */
import { useEffect, useState } from 'react';
import { Maximize, Minimize, MonitorSmartphone, Pencil } from 'lucide-react';
import { useStore } from '../../lib/store';
import { api, appPath } from '../../lib/api';
import type { KioskAgent } from '../../lib/types';
import { normalizeDashboard } from '../../lib/widgets';
import {
  KIOSK_ZOOMS,
  kioskScale,
  kioskState,
  menuMode,
  menuModeSettings,
  screenHint,
  type DashboardDesign,
  type DisplaySettings,
  type EffectsLevel,
  type MenuMode,
} from '../../lib/display';
import { useScreenInfo } from '../../lib/displayHooks';
import { Card, Field, NumInput, Switch, dimUnless } from './shared';
import { LanguageSelect } from './LanguageSelect';
import { LOCALES, intlLocale, resolveLocale, setLocalePreference, t, useAppLocale, useLocalePreference } from '../../lib/i18n';

const DIM_LEVELS = [
  { value: 0.3, label: 'settings.display.light' },
  { value: 0.55, label: 'common.medium' },
  { value: 0.75, label: 'settings.display.strong' },
];

/** Selectable designs of the overview page. */
const DESIGNS: { id: DashboardDesign; name: string; text: string }[] = [
  {
    id: 'standard',
    name: 'common.standard',
    text: 'settings.display.commandCenterWithHomeCore',
  },
  {
    id: 'nexus',
    name: 'settings.display.nexus',
    text: 'settings.display.holographicDigitalTwinOfThe',
  },
  {
    id: 'custom',
    name: 'settings.display.custom',
    text: 'settings.display.customizableArrangeClockWeatherGauges',
  },
];

/** Levels of the animation details, from all effects to the most economical one. */
const EFFECTS: { id: EffectsLevel; name: string; text: string }[] = [
  { id: 'high', name: 'common.high', text: 'settings.display.allEffectsGlassBlurMoving' },
  { id: 'medium', name: 'common.medium', text: 'settings.display.stillBackgroundLighterBlurAnd' },
  { id: 'low', name: 'common.low2', text: 'settings.display.noBlurOrContinuousEntrance' },
];

/** Sizes of the menu; the hide button of the docked menu steps through them in this order. */
const MENU_MODES: { id: MenuMode; name: string; text: string }[] = [
  { id: 'full', name: 'settings.display.full', text: 'settings.display.landscapeSidebarWithLabelsClock' },
  { id: 'small', name: 'settings.display.compact', text: 'settings.display.iconsOnlyNarrowSidebarOr' },
  { id: 'hidden', name: 'common.hidden', text: 'settings.display.noPinnedMenuTopLeft' },
];

/** Tiny drawing of a design for the selection cards. */
function DesignPreview({ id }: { id: DashboardDesign }) {
  if (id === 'custom') {
    // freely placed widgets of different sizes on a dashed grid
    const cells: [number, number, number, number, string][] = [
      [0, 0, 5, 2, '#22d3ee'],
      [5, 0, 3, 2, '#a78bfa'],
      [8, 0, 4, 1, '#facc15'],
      [8, 1, 4, 3, '#34d399'],
      [0, 2, 3, 2, '#fb7185'],
      [3, 2, 5, 2, '#22d3ee'],
    ];
    return (
      <svg
        viewBox="0 0 160 70"
        className="w-full h-20 rounded-xl"
        style={{ background: 'linear-gradient(135deg, #1b1f45, #2a1b45)' }}
        aria-hidden
      >
        {Array.from({ length: 12 }, (_, i) => (
          <rect key={i} x={6 + i * 12.5} y="4" width="10.5" height="62" rx="2" fill="rgba(255,255,255,.04)" />
        ))}
        {cells.map(([x, y, w, h, c], i) => (
          <rect
            key={`c${i}`}
            x={6 + x * 12.5}
            y={4 + y * 16}
            width={w * 12.5 - 2}
            height={h * 16 - 2}
            rx="4"
            fill="rgba(255,255,255,.07)"
            stroke={c}
            strokeOpacity=".7"
          />
        ))}
      </svg>
    );
  }
  if (id === 'standard') {
    return (
      <svg
        viewBox="0 0 160 70"
        className="w-full h-20 rounded-xl"
        style={{ background: 'linear-gradient(135deg, #1b1f45, #0f2a3a)' }}
        aria-hidden
      >
        <rect x="6" y="6" width="148" height="22" rx="5" fill="rgba(255,255,255,.07)" stroke="rgba(34,211,238,.4)" />
        <circle cx="80" cy="17" r="8" fill="none" stroke="#22d3ee" strokeWidth="1.5" />
        <rect x="12" y="12" width="26" height="8" rx="2" fill="rgba(255,255,255,.55)" />
        {[0, 1, 2, 3].map((i) => (
          <g key={i}>
            <rect x={6 + i * 37.5} y="33" width="33" height="31" rx="5" fill="rgba(255,255,255,.06)" stroke="rgba(255,255,255,.12)" />
            <circle
              cx={22.5 + i * 37.5}
              cy="48.5"
              r="9"
              fill="none"
              stroke={['#facc15', '#34d399', '#22d3ee', '#fb7185'][i]}
              strokeWidth="2.5"
              strokeDasharray="40 60"
            />
          </g>
        ))}
      </svg>
    );
  }
  // isometric house with two floating storeys
  const iso = (x: number, y: number, z: number) => `${80 + (x - y) * 6.9},${30 + (x + y) * 4 - z * 8}`;
  const plate = (z: number, c: string) => (
    <polygon
      points={[iso(0, 0, z), iso(6, 0, z), iso(6, 4, z), iso(0, 4, z)].join(' ')}
      fill={c}
      fillOpacity=".25"
      stroke={c}
      strokeWidth="1"
    />
  );
  return (
    <svg
      viewBox="0 0 160 70"
      className="w-full h-20 rounded-xl"
      style={{ background: 'radial-gradient(circle at 50% 40%, #1d2a6b, #050816 75%)' }}
      aria-hidden
    >
      <polygon points="45,66 115,66 135,4 25,4" fill="rgba(34,228,255,.08)" />
      <ellipse cx="80" cy="64" rx="34" ry="5" fill="none" stroke="#22e4ff" strokeOpacity=".8" />
      {plate(-2.2, '#3b82f6')}
      {plate(0, '#2dffa8')}
      {plate(2.2, '#ffb020')}
      <polyline points={`${iso(1, 1, 2.2)} 34,14 22,14`} fill="none" stroke="#ffb020" strokeWidth=".8" />
      <polyline points={`${iso(5, 2, 0)} 128,38 140,38`} fill="none" stroke="#2dffa8" strokeWidth=".8" />
    </svg>
  );
}

/** Opens the own start page in edit mode (an unsaved draft is kept). */
function EditDashboardButton() {
  const setView = useStore((s) => s.setView);
  const edit = useStore((s) => s.editDashboard);
  const admin = useStore((s) => s.access.admin);
  if (!admin) return null;
  return (
    <button
      className="btn"
      onClick={() => {
        const s = useStore.getState();
        if (!s.dashboardDraft) edit(normalizeDashboard(s.config?.customDashboard));
        setView('home');
      }}
    >
      <Pencil size={15} /> {t('common.editStartPage')}
    </button>
  );
}

/** True while the page is shown in fullscreen. */
function useFullscreen() {
  const [on, setOn] = useState(Boolean(document.fullscreenElement));
  useEffect(() => {
    const update = () => setOn(Boolean(document.fullscreenElement));
    document.addEventListener('fullscreenchange', update);
    return () => document.removeEventListener('fullscreenchange', update);
  }, []);
  return on;
}

/** What the browser reports about this screen, so a kiosk browser can be set up (zoom, orientation). */
function ScreenDiagnostics({ zoom, kiosk }: { zoom: number; kiosk: boolean }) {
  const i = useScreenInfo();
  const hint = screenHint(i);
  const scale = kiosk && i.kioskFits ? kioskScale(i.w, i.h, zoom) : 1;
  const scalePercent = Math.round(scale * 100);
  // label (catalog key) and value (shown as it is) of each line
  const rows: [string, string][] = [
    ['common.window', `${i.w} × ${i.h} px`],
    ['settings.display.pixelRatio', new Intl.NumberFormat(intlLocale(), { maximumFractionDigits: 2 }).format(i.dpr)],
    ['settings.display.physicalResolution', `${Math.round(i.w * i.dpr)} × ${Math.round(i.h * i.dpr)} px`],
    ['settings.display.orientation', t(i.portrait ? 'settings.display.portrait' : 'settings.display.landscape')],
    ['settings.display.kioskOverview', t(!kiosk ? 'common.off' : i.kioskFits ? 'common.active' : 'settings.display.tooSmall')],
    ['settings.display.scale', zoom > 0 ? t('settings.display.valueManual', { value: scalePercent }) : `${scalePercent} %`],
  ];
  return (
    <div className="rounded-xl border border-line p-3 mt-3">
      <div className="text-xs font-semibold mb-2">{t('settings.display.displayDiagnostics')}</div>
      <dl className="grid grid-cols-2 sm:grid-cols-3 gap-x-4 gap-y-1.5 text-xs">
        {rows.map(([k, v]) => (
          <div key={k} className="min-w-0">
            <dt className="text-muted">{t(k)}</dt>
            <dd className="font-semibold tabular-nums truncate">{v}</dd>
          </div>
        ))}
      </dl>
      {hint && kiosk && <p className="text-[0.7rem] text-amber-300 mt-2">{hint}</p>}
    </div>
  );
}

/**
 * Group of selection cards (name, "aktiv" chip, description) that behaves like radio buttons – used for the
 * animation level and the menu size. (The design cards differ: they show a preview and glow when active.)
 */
function RadioCards<T extends string>({
  options,
  value,
  onPick,
  label,
  className,
}: {
  options: { id: T; name: string; text: string }[];
  value: T;
  onPick: (id: T) => void;
  label: string;
  className: string;
}) {
  return (
    <div className={className} role="radiogroup" aria-label={t(label)}>
      {options.map((o) => {
        const active = value === o.id;
        return (
          <button
            key={o.id}
            className={`flex flex-col text-left rounded-2xl p-3 border transition ${active ? 'border-violet-400/70 bg-violet-500/10' : 'border-line hover:border-violet-400/40'}`}
            onClick={() => onPick(o.id)}
            role="radio"
            aria-checked={active}
          >
            <div className="flex items-center gap-2 min-h-9">
              <span className="font-semibold">{t(o.name)}</span>
              {active && <span className="chip on">{t('common.active')}</span>}
            </div>
            <p className="text-xs text-muted mt-1">{t(o.text)}</p>
          </button>
        );
      })}
    </div>
  );
}

/** Presence radar / light sensor of a kiosk agent at this display (see Einstellungen → Kiosk-Sensoren). */
function PresenceCard({ d, set }: { d: DisplaySettings; set: (p: Partial<DisplaySettings>) => void }) {
  const [agents, setAgents] = useState<KioskAgent[]>([]);
  useEffect(() => {
    api
      .kioskAgents()
      .then((r) => setAgents(r.agents))
      .catch(() => undefined);
  }, []);
  const presence = useStore((s) => (d.presenceAgent ? s.states[kioskState(d.presenceAgent, 'presence')]?.val : undefined));
  const lux = useStore((s) => (d.presenceAgent ? s.states[kioskState(d.presenceAgent, 'lux')]?.val : undefined));
  const known = agents.some((a) => a.id === d.presenceAgent);
  return (
    <Card title="settings.display.presenceAndLightSensor">
      <Field label="settings.display.sensorForThisDisplay" hint="settings.display.kioskAgentOnTheRaspberry">
        <select className="field" value={d.presenceAgent} onChange={(e) => set({ presenceAgent: e.target.value })}>
          <option value="">{t('settings.display.noSensor')}</option>
          {agents.map((a) => (
            <option key={a.id} value={a.id}>
              {a.name} ({a.id}){a.online ? '' : t('settings.display.offline')}
            </option>
          ))}
          {d.presenceAgent && !known && <option value={d.presenceAgent}>{d.presenceAgent}</option>}
        </select>
      </Field>
      {d.presenceAgent && (
        <p className="text-xs text-muted mt-2">
          {t('settings.display.nowStatus', {
            status: t(
              presence === true
                ? 'settings.display.someonePresent'
                : presence === false
                  ? 'settings.display.noOnePresent'
                  : 'settings.display.noPresenceData',
            ),
          })}
          {typeof lux === 'number' ? ` · ${Math.round(lux)} lx` : ''}
        </p>
      )}
      <div className={`mt-2 ${dimUnless(Boolean(d.presenceAgent))}`}>
        <Switch
          label="settings.display.enableTheScreensaverWheneverNo"
          checked={d.presenceScreensaver}
          onChange={(v) => set({ presenceScreensaver: v })}
        />
        <Switch label="settings.display.dimTheScreenWhenThe" checked={d.lightDim} onChange={(v) => set({ lightDim: v })} />
        <div className={`grid sm:grid-cols-3 gap-4 mt-1 ${dimUnless(d.lightDim)}`}>
          <Field label="settings.display.darkBelowLux">
            <NumInput value={d.lightDimLux} onChange={(v) => set({ lightDimLux: Math.max(0, v ?? 5) })} />
          </Field>
        </div>
      </div>
      <p className="text-[0.7rem] text-muted mt-2">{t('settings.display.presenceInFrontOfThe')}</p>
    </Card>
  );
}

/**
 * Settings of this device / browser (design, animations, menu, kiosk, night mode, presence). They are kept
 * locally and apply at once, so the tab does not use the config draft of the other tabs.
 */
export function DisplayTab() {
  const d = useStore((s) => s.display);
  const setDisplay = useStore((s) => s.setDisplay);
  const preference = useLocalePreference();
  const appLocale = useAppLocale();
  const set = (p: Partial<DisplaySettings>) => setDisplay(p);
  const fullscreen = useFullscreen();
  // the app lives below the base path of the web adapter (e.g. /homeapp/), not at the root of the host
  const appUrl = `${location.origin}${appPath('/')}`;
  const kioskUrl = `${appUrl}?kiosk=1`;
  return (
    <>
      <Card title="settings.display.language">
        <div className="grid sm:grid-cols-2 gap-4 items-end">
          <Field label="settings.display.interfaceLanguage" hint="settings.display.savedOnlyForThisDevice">
            <LanguageSelect
              value={preference}
              onChange={setLocalePreference}
              autoLabel={t('settings.display.automaticLanguage', { language: LOCALES[resolveLocale('auto', appLocale)].nativeName })}
            />
          </Field>
        </div>
      </Card>
      <p className="text-sm text-muted mb-4 flex items-start gap-2">
        <MonitorSmartphone size={16} className="mt-0.5 shrink-0" />
        {t('settings.display.theseSettingsApplyOnlyTo')}
      </p>

      <Card title="settings.display.overviewDesign">
        <div className="grid sm:grid-cols-3 gap-3">
          {DESIGNS.map((o) => {
            const active = d.dashboardDesign === o.id;
            return (
              <button
                key={o.id}
                className={`text-left rounded-2xl p-3 border transition ${active ? 'border-violet-400/70 bg-violet-500/10 shadow-[0_0_26px_-10px_rgba(167,139,250,.9)]' : 'border-line hover:border-violet-400/40'}`}
                onClick={() => set({ dashboardDesign: o.id })}
                aria-pressed={active}
              >
                <DesignPreview id={o.id} />
                <div className="flex items-center gap-2 mt-3">
                  <span className="font-semibold">{t(o.name)}</span>
                  {active && <span className="chip on">{t('common.active')}</span>}
                </div>
                <p className="text-xs text-muted mt-1">{t(o.text)}</p>
              </button>
            );
          })}
        </div>
        {d.dashboardDesign === 'custom' && (
          <div className="flex flex-wrap items-center gap-3 mt-3">
            <EditDashboardButton />
            <p className="text-xs text-muted flex-1 min-w-[14rem]">{t('settings.display.theCustomHomePageIs')}</p>
          </div>
        )}
        <p className="text-[0.7rem] text-muted mt-3">
          {t('settings.display.nexusArrangesRoomsByFloor')} <code className="select-all">{`${appUrl}?design=nexus`}</code>{' '}
          {t('settings.display.or')} <code className="select-all">?design=custom</code>
        </p>
      </Card>

      <Card title="settings.display.animationDetail">
        <RadioCards
          className="grid sm:grid-cols-3 gap-3"
          label="settings.display.animationDetail"
          options={EFFECTS}
          value={d.effects}
          onPick={(effects) => set({ effects })}
        />
        <p className="text-[0.7rem] text-muted mt-3">{t('settings.display.fewerDetailsReduceGraphicsWorkload')}</p>
      </Card>

      <Card title="settings.display.weatherAnimationsInTheHero">
        <p className="text-xs text-muted mb-3">{t('settings.display.animationsAppearInTheStandard')}</p>
        <div className="grid sm:grid-cols-2 gap-x-8">
          <Switch label="common.rain" checked={d.heroWeatherRain} onChange={(v) => set({ heroWeatherRain: v })} />
          <Switch label="settings.display.snow" checked={d.heroWeatherSnow} onChange={(v) => set({ heroWeatherSnow: v })} />
          <Switch label="common.thunderstorm" checked={d.heroWeatherThunder} onChange={(v) => set({ heroWeatherThunder: v })} />
          <Switch label="common.fog" checked={d.heroWeatherFog} onChange={(v) => set({ heroWeatherFog: v })} />
        </div>
      </Card>

      <Card title="common.menu">
        <RadioCards
          className="grid sm:grid-cols-3 gap-3 mb-3"
          label="settings.display.menuSize"
          options={MENU_MODES}
          value={menuMode(d)}
          onPick={(mode) => set(menuModeSettings(mode))}
        />
        <p className="text-[0.7rem] text-muted mb-3">{t('settings.display.inLandscapeTheButtonAt')}</p>
        <div className="grid sm:grid-cols-2 gap-x-8 gap-y-3">
          <div>
            <Switch label="settings.display.hideAutomatically" checked={d.menuAutoHide} onChange={(v) => set({ menuAutoHide: v })} />
            <div className={dimUnless(d.menuAutoHide)}>
              <Field label="settings.display.afterSecondsWithoutInteraction">
                <NumInput value={d.menuAutoHideSeconds} onChange={(v) => set({ menuAutoHideSeconds: Math.max(5, v ?? 20) })} />
              </Field>
            </div>
          </div>
        </div>
      </Card>

      <Card
        title="settings.display.kioskModeAlwaysOnDisplay"
        right={<span className={`chip ${d.kiosk ? 'on' : ''}`}>{t(d.kiosk ? 'common.active' : 'common.off')}</span>}
      >
        <Switch
          label="settings.display.kioskMode"
          checked={d.kiosk}
          onChange={(v) => set(v ? { kiosk: true, menuAutoHide: true } : { kiosk: false })}
        />
        <p className="text-xs text-muted mb-3">
          {t('settings.display.theOverviewFitsOnOne')} <code className="select-all">{kioskUrl}</code>
        </p>
        <div className={`grid sm:grid-cols-2 gap-x-8 gap-y-3 ${dimUnless(d.kiosk)}`}>
          <Field label="settings.display.returnToOverviewAfterSeconds" hint="settings.display.n0NeverThisDoesNot">
            <NumInput value={d.kioskHomeSeconds} onChange={(v) => set({ kioskHomeSeconds: Math.max(0, v ?? 0) })} />
          </Field>
          <div>
            <Switch
              label="settings.display.hideMouseCursorAfter5"
              checked={d.kioskHideCursor}
              onChange={(v) => set({ kioskHideCursor: v })}
            />
            <Switch label="settings.display.shiftTheImageSlightlyTo" checked={d.kioskShift} onChange={(v) => set({ kioskShift: v })} />
            <div>
              <Switch label="settings.display.keepTheScreenOn" checked={d.kioskWakeLock} onChange={(v) => set({ kioskWakeLock: v })} />
              <p className="text-[0.7rem] text-muted">{t('settings.display.inABrowserThisRequires')}</p>
            </div>
            <div>
              <Switch
                label="settings.display.reduceEffectsToSaveGraphics"
                checked={d.kioskReduceEffects}
                onChange={(v) => set({ kioskReduceEffects: v })}
              />
              <p className="text-[0.7rem] text-muted">{t('settings.display.disablesBackgroundBlurOnThe')}</p>
            </div>
          </div>
        </div>
        <div className={`mt-4 ${dimUnless(d.kiosk)}`}>
          <Field label="settings.display.scale" hint="settings.display.automaticFitsTheWindowSize">
            <div className="flex flex-wrap gap-2" role="radiogroup" aria-label={t('settings.display.scale')}>
              {KIOSK_ZOOMS.map((z) => (
                <button
                  key={z}
                  role="radio"
                  aria-checked={d.kioskZoom === z}
                  className={`chip ${d.kioskZoom === z ? 'on' : ''}`}
                  onClick={() => set({ kioskZoom: z })}
                >
                  {z === 0 ? t('settings.display.automatic') : `${Math.round(z * 100)} %`}
                </button>
              ))}
            </div>
          </Field>
        </div>
        <ScreenDiagnostics zoom={d.kioskZoom} kiosk={d.kiosk} />
        {document.fullscreenEnabled && (
          <button
            className="btn mt-4"
            onClick={() => (fullscreen ? document.exitFullscreen() : document.documentElement.requestFullscreen()).catch(() => undefined)}
          >
            {fullscreen ? <Minimize size={15} /> : <Maximize size={15} />}{' '}
            {t(fullscreen ? 'settings.display.exitFullScreen' : 'settings.display.fullScreen')}
          </button>
        )}
      </Card>

      <Card title="settings.display.dimAtNight">
        <Switch label="settings.display.dimTheScreenAtNight" checked={d.nightDim} onChange={(v) => set({ nightDim: v })} />
        <div className={`grid sm:grid-cols-3 gap-4 mt-2 ${dimUnless(d.nightDim)}`}>
          <Field label="common.from">
            <input className="field" type="time" value={d.nightFrom} onChange={(e) => set({ nightFrom: e.target.value })} />
          </Field>
          <Field label="common.to">
            <input className="field" type="time" value={d.nightTo} onChange={(e) => set({ nightTo: e.target.value })} />
          </Field>
          <Field label="settings.display.strength">
            <select className="field" value={d.nightLevel} onChange={(e) => set({ nightLevel: Number(e.target.value) })}>
              {DIM_LEVELS.map((l) => (
                <option key={l.value} value={l.value}>
                  {t(l.label)}
                </option>
              ))}
            </select>
          </Field>
        </div>
        <p className="text-[0.7rem] text-muted mt-2">{t('settings.display.theAppRemainsUsableAnd')}</p>
      </Card>

      <PresenceCard d={d} set={set} />

      <Card
        title="settings.display.screensaver"
        right={<span className={`chip ${d.screensaver ? 'on' : ''}`}>{t(d.screensaver ? 'common.active' : 'common.off')}</span>}
      >
        <Switch label="settings.display.screensaverDuringQuietHours" checked={d.screensaver} onChange={(v) => set({ screensaver: v })} />
        <div className={`grid sm:grid-cols-3 gap-4 mt-2 ${dimUnless(d.screensaver)}`}>
          <Field label="common.from">
            <input className="field" type="time" value={d.screensaverFrom} onChange={(e) => set({ screensaverFrom: e.target.value })} />
          </Field>
          <Field label="common.to">
            <input className="field" type="time" value={d.screensaverTo} onChange={(e) => set({ screensaverTo: e.target.value })} />
          </Field>
          <div className="self-end">
            <Switch label="settings.display.showClock" checked={d.screensaverClock} onChange={(v) => set({ screensaverClock: v })} />
          </div>
        </div>
        <p className="text-[0.7rem] text-muted mt-2">{t('settings.display.afterOneMinuteWithoutInteraction')}</p>
      </Card>
    </>
  );
}
