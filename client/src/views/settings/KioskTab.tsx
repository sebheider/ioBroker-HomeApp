/**
 * Settings tab "Kiosk-Sensoren": sensors at the Raspberry Pi of a wall display (LD2410 presence radar,
 * BH1750 light sensor, SCD41 CO₂ sensor). A small agent on the Pi (folder kiosk-agent/) reports the
 * values to the server and switches / dims the screen (presence, always-on times, waking on camera
 * pop-ups and notifications outside the quiet hours, fixed off / dim times without sensors); its values become read-only datapoints
 * `homeapp.kiosk.<agent>.<value>` for devices, notifications and the ventilation advice.
 */
import { useEffect, useState } from 'react';
import { RotateCw } from 'lucide-react';
import { api, appPath } from '../../lib/api';
import { num, timeAgo } from '../../lib/format';
import type { KioskAgent, KioskConfig, Severity } from '../../lib/types';
import { Card, CopyUrl, Field, NumInput, Switch, dimUnless, type TabProps } from './shared';
import { ALL_DAYS, TimeWindowList } from './TimeWindows';
import { t } from '../../lib/i18n';

const DEFAULT_KIOSK: KioskConfig = {
  screenOff: true,
  screenOffSeconds: 180,
  alwaysOn: [],
  wakeOnCamera: true,
  wakeOnAlerts: true,
  wakeSeverity: 'info',
  wakeSeconds: 120,
  quietHours: [{ days: ALL_DAYS, from: '22:00', to: '06:00' }],
  offTimes: [],
  dimTimes: [],
  dimBrightness: 15,
  fullBrightness: 100,
  autoBrightness: true,
  minBrightness: 15,
  maxBrightness: 100,
  luxDark: 5,
  luxBright: 400,
  presenceMaxDistance: 0,
  intervalSeconds: 10,
  co2Altitude: 0,
  temperatureOffset: 0,
};

const WAKE_SEVERITIES: { value: Severity; label: string }[] = [
  { value: 'info', label: 'settings.kiosk.allIncludingNotices' },
  { value: 'warning', label: 'settings.kiosk.warningsAndAlarms' },
  { value: 'alarm', label: 'settings.kiosk.alarmsOnly' },
];

const VALUE_LABEL: Record<string, (v: number | boolean) => string> = {
  presence: (v) => (v ? t('settings.kiosk.present') : t('settings.kiosk.nobody')),
  distance: (v) => `${v} cm`,
  lux: (v) => `${num(Number(v), 0)} lx`,
  co2: (v) => `${v} ppm CO₂`,
  temperature: (v) => `${num(Number(v), 1)} °C`,
  humidity: (v) => t('settings.kiosk.humidityValueRh', { value: num(Number(v), 0) }),
  screen: (v) => (v ? t('settings.kiosk.displayOn') : t('settings.kiosk.displayOff')),
  wake: (v) => (v ? t('settings.kiosk.pausesScheduleNotification') : ''),
  brightness: (v) => t('settings.kiosk.brightnessValue', { value: String(v) }),
};

/** Display methods of the agent that can not set the brightness. */
const NO_DIMMING = ['wlr-randr', 'xset', 'none'];

/** What the agent does without sensors (the fixed times of the card below apply). */
function fallbackHints(a: KioskAgent) {
  if (!a.online) return [];
  return [
    a.values.presence === undefined && t('settings.kiosk.noPresenceRadarDisplayFollows'),
    a.values.lux === undefined &&
      (NO_DIMMING.includes(a.display.method ?? '')
        ? t('settings.kiosk.noLightSensorBrightnessCannot')
        : t('settings.kiosk.noLightSensorBrightnessFollows')),
  ].filter((h): h is string => Boolean(h));
}

/** One kiosk agent: online state, current readings, what it falls back to without sensors and its errors. */
function AgentRow({ a }: { a: KioskAgent }) {
  const values = Object.entries(VALUE_LABEL)
    .filter(([k]) => a.values[k] !== undefined)
    .map(([k, f]) => f(a.values[k]))
    .filter(Boolean);
  const fallback = fallbackHints(a);
  return (
    <li className="py-2.5">
      <div className="flex items-center gap-2">
        <span className={`w-2 h-2 rounded-full ${a.online ? 'bg-emerald-400' : 'bg-rose-500'}`} aria-hidden />
        <b className="text-sm">{a.name}</b>
        <span className="text-xs text-muted">
          ({a.id}
          {a.version ? ` · v${a.version}` : ''}
          {a.address ? ` · ${a.address}` : ''})
        </span>
        <span className="text-xs text-muted ml-auto">
          {a.online ? t('common.online') : t('settings.kiosk.offlineTime', { time: timeAgo(a.lastSeen) })}
        </span>
      </div>
      <p className="text-xs mt-1">
        {values.join(' · ') || t('settings.kiosk.noReadingsYet')}
        {a.display.method ? t('settings.kiosk.controlMethod', { method: a.display.method }) : ''}
      </p>
      {fallback.length > 0 && <p className="text-xs text-sky-400 mt-1">{fallback.join(' · ')}</p>}
      {a.errors.length > 0 && <p className="text-xs text-amber-400 mt-1">{a.errors.join(' · ')}</p>}
      <p className="text-[0.7rem] text-muted mt-1 font-mono break-all">
        {t('settings.kiosk.datapointsHomeappKioskIdPresence', { id: a.id })}
      </p>
    </li>
  );
}

/** Tab "Kiosk-Sensoren": the kiosk agents with their live readings and the presence / light / CO₂ settings. */
export function KioskTab({ draft, setDraft, kioskToken }: TabProps) {
  const k = { ...DEFAULT_KIOSK, ...draft.kiosk };
  const set = (p: Partial<KioskConfig>) => setDraft({ ...draft, kiosk: { ...k, ...p } });
  const [agents, setAgents] = useState<KioskAgent[] | null>(null);
  const load = () =>
    api
      .kioskAgents()
      .then((r) => setAgents(r.agents))
      .catch(() => setAgents([]));
  useEffect(() => {
    load();
    const t = setInterval(load, 10_000);
    return () => clearInterval(t);
  }, []);
  const origin = typeof location !== 'undefined' ? location.origin : '';
  const url = `${origin}${appPath('/api/kiosk/report')}?token=${kioskToken ?? ''}`;

  return (
    <>
      <Card
        title={t('settings.kiosk.wallDisplaysWithSensors')}
        right={
          <button className="btn !py-1 !text-xs" onClick={load}>
            <RotateCw size={13} /> {t('settings.kiosk.refresh')}
          </button>
        }
      >
        {agents === null ? (
          <p className="text-sm text-muted">{t('settings.kiosk.loading')}</p>
        ) : agents.length === 0 ? (
          <p className="text-sm text-muted">{t('settings.kiosk.noKioskAgentHasConnected')}</p>
        ) : (
          <ul className="divide-y divide-[var(--line)]">
            {agents.map((a) => (
              <AgentRow key={a.id} a={a} />
            ))}
          </ul>
        )}
      </Card>

      <Card title={t('settings.kiosk.installationOnRaspberryPi')}>
        <div className="text-sm grid gap-2">
          <p>
            {t('settings.kiosk.theKioskAgentFolder')} <code>kiosk-agent/</code> {t('settings.kiosk.inTheProjectReadsThe')}{' '}
            <b>{t('common.ld2410')}</b> {t('settings.kiosk.uartTheLightSensor')} <b>{t('settings.kiosk.bh1750')}</b>{' '}
            {t('settings.kiosk.andTheCoSensor')} <b>{t('settings.kiosk.scd41')}</b> {t('settings.kiosk.bothICItTurns')}
          </p>
          <p className="text-muted text-xs">
            {t('settings.kiosk.onThePi')} <code>sudo ./install.sh</code> {t('settings.kiosk.runItWithTheFollowing')}
          </p>
          <CopyUrl label={t('settings.kiosk.agentReportingAddress')} url={url} />
        </div>
      </Card>

      <Card title={t('settings.kiosk.displayControlHandledByThe')}>
        <div className="grid sm:grid-cols-2 gap-x-6 gap-y-3">
          <div className="sm:col-span-2">
            <Switch label={t('settings.kiosk.turnOffTheDisplayWhen')} checked={k.screenOff} onChange={(v) => set({ screenOff: v })} />
          </div>
          <Field label={t('settings.kiosk.turnOffAfterSecondsWithout')} hint={t('settings.kiosk.withoutRadarThisIsHow')}>
            <NumInput value={k.screenOffSeconds} onChange={(v) => set({ screenOffSeconds: v ?? 180 })} />
          </Field>
          <Field label={t('settings.kiosk.maximumPresenceDistanceCm')} hint={t('settings.kiosk.n0TheRadarUsesIts')}>
            <NumInput value={k.presenceMaxDistance} onChange={(v) => set({ presenceMaxDistance: v ?? 0 })} />
          </Field>
          <div className="sm:col-span-2">
            <Switch
              label={t('settings.kiosk.adjustBrightnessAutomaticallyToAmbient')}
              checked={k.autoBrightness}
              onChange={(v) => set({ autoBrightness: v })}
            />
          </div>
          <Field label={t('settings.kiosk.minimumBrightness')} hint={t('settings.kiosk.whenItIsDarkLight')}>
            <NumInput value={k.minBrightness} onChange={(v) => set({ minBrightness: v ?? 15 })} />
          </Field>
          <Field label={t('settings.kiosk.maximumBrightness')}>
            <NumInput value={k.maxBrightness} onChange={(v) => set({ maxBrightness: v ?? 100 })} />
          </Field>
          <Field label={t('settings.kiosk.darkBelowLux')} hint={t('settings.kiosk.minimumBrightnessIsUsedBelow')}>
            <NumInput value={k.luxDark} onChange={(v) => set({ luxDark: v ?? 5 })} />
          </Field>
          <Field label={t('settings.kiosk.brightAboveLux')} hint={t('settings.kiosk.fullBrightnessFromThisPoint')}>
            <NumInput value={k.luxBright} onChange={(v) => set({ luxBright: v ?? 400 })} />
          </Field>
        </div>
      </Card>

      <Card title={t('settings.kiosk.fixedHoursWithoutSensors')}>
        <div className="grid gap-4">
          <p className="text-sm text-muted">{t('settings.kiosk.forDisplaysWithoutAPresence')}</p>
          <div>
            <h4 className="text-sm font-semibold mb-1">{t('settings.kiosk.displayOff')}</h4>
            <p className="text-xs text-muted mb-2">{t('settings.kiosk.appliesWhenNoPresenceRadar')}</p>
            <TimeWindowList
              windows={k.offTimes}
              onChange={(offTimes) => set({ offTimes })}
              template={{ days: ALL_DAYS, from: '23:00', to: '06:00' }}
              addLabel={t('settings.kiosk.offPeriod')}
              empty={t('settings.kiosk.noScheduledOffPeriodsWithout')}
            />
          </div>
          <div>
            <h4 className="text-sm font-semibold mb-1">{t('settings.kiosk.dimmed')}</h4>
            <p className="text-xs text-muted mb-2">
              {t('settings.kiosk.appliesWhenNoLightSensor')}
              {k.dimBrightness} {t('settings.kiosk.otherwiseBright')}
              {k.fullBrightness} {t('settings.kiosk.requiresADisplayControllerThat')} <i>{t('common.display2')}</i>
              {t('settings.kiosk.requiresKioskAgentVersion1')}
            </p>
            <div className="grid sm:grid-cols-2 gap-x-6 gap-y-3 mb-3">
              <Field label={t('settings.kiosk.dimmedBrightness')} hint={t('settings.kiosk.duringDimmingHours')}>
                <NumInput value={k.dimBrightness} onChange={(v) => set({ dimBrightness: v ?? 15 })} />
              </Field>
              <Field label={t('settings.kiosk.brightLevel')} hint={t('settings.kiosk.outsideDimmingHours')}>
                <NumInput value={k.fullBrightness} onChange={(v) => set({ fullBrightness: v ?? 100 })} />
              </Field>
            </div>
            <TimeWindowList
              windows={k.dimTimes}
              onChange={(dimTimes) => set({ dimTimes })}
              template={{ days: ALL_DAYS, from: '21:00', to: '07:00' }}
              addLabel={t('settings.kiosk.dimmingPeriod')}
              empty={t('settings.kiosk.noDimmingTimesWithoutA', { brightness: k.fullBrightness })}
            />
          </div>
        </div>
      </Card>

      <Card title={t('settings.kiosk.scheduleWakeUp')}>
        <div className={`grid gap-4 ${dimUnless(k.screenOff || k.offTimes.length > 0)}`}>
          <p className="text-sm text-muted">{t('settings.kiosk.appliesWhenTheDisplayTurns')}</p>
          <div>
            <h4 className="text-sm font-semibold mb-1">{t('settings.kiosk.alwaysOn')}</h4>
            <p className="text-xs text-muted mb-2">{t('settings.kiosk.keepTheDisplayOnDuring')}</p>
            <TimeWindowList
              windows={k.alwaysOn}
              onChange={(alwaysOn) => set({ alwaysOn })}
              template={{ days: [1, 2, 3, 4, 5], from: '06:30', to: '08:00' }}
              addLabel={t('settings.kiosk.timePeriod')}
              empty={t('settings.kiosk.noScheduledPeriodsTheDisplay')}
            />
          </div>
          <div>
            <h4 className="text-sm font-semibold mb-2">{t('settings.kiosk.turnDisplayOnWhen')}</h4>
            <div className="grid sm:grid-cols-2 gap-x-6 gap-y-3">
              <div className="sm:col-span-2">
                <Switch
                  label={t('settings.kiosk.cameraPopUpsMotionPerson')}
                  checked={k.wakeOnCamera}
                  onChange={(v) => set({ wakeOnCamera: v })}
                />
              </div>
              <div className="sm:col-span-2">
                <Switch
                  label={t('settings.kiosk.newNotificationsBellWasteCollection')}
                  checked={k.wakeOnAlerts}
                  onChange={(v) => set({ wakeOnAlerts: v })}
                />
              </div>
              <Field label={t('settings.kiosk.notificationsFromLevel')}>
                <select
                  className="field"
                  value={k.wakeSeverity}
                  disabled={!k.wakeOnAlerts}
                  onChange={(e) => set({ wakeSeverity: e.target.value as Severity })}
                >
                  {WAKE_SEVERITIES.map((o) => (
                    <option key={o.value} value={o.value}>
                      {t(o.label)}
                    </option>
                  ))}
                </select>
              </Field>
              <Field label={t('settings.kiosk.keepOnForSecondsWithout')} hint={t('settings.kiosk.theDisplayStaysOnAs')}>
                <NumInput value={k.wakeSeconds} onChange={(v) => set({ wakeSeconds: v ?? 120 })} />
              </Field>
            </div>
          </div>
          <div>
            <h4 className="text-sm font-semibold mb-1">{t('settings.kiosk.quietHours')}</h4>
            <p className="text-xs text-muted mb-2">{t('settings.kiosk.duringThesePeriodsCameraPopups')}</p>
            <TimeWindowList
              windows={k.quietHours}
              onChange={(quietHours) => set({ quietHours })}
              template={{ days: ALL_DAYS, from: '22:00', to: '06:00' }}
              addLabel={t('common.quietHours')}
              empty={t('settings.kiosk.noQuietHoursPopupsAnd')}
            />
          </div>
        </div>
      </Card>

      <Card title={t('settings.kiosk.measurement')}>
        <div className="grid sm:grid-cols-3 gap-x-6 gap-y-3">
          <Field label={t('settings.kiosk.reportingIntervalSeconds')} hint={t('settings.kiosk.presenceChangesAreReportedImmediately')}>
            <NumInput value={k.intervalSeconds} onChange={(v) => set({ intervalSeconds: v ?? 10 })} />
          </Field>
          <Field label={t('settings.kiosk.elevationAboveSeaLevelM')} hint={t('settings.kiosk.improvesCoReadingsFromThe')}>
            <NumInput value={k.co2Altitude} onChange={(v) => set({ co2Altitude: v ?? 0 })} />
          </Field>
          <Field label={t('settings.kiosk.temperatureCorrectionK')} hint={t('settings.kiosk.thePiWarmsTheSensor')}>
            <NumInput value={k.temperatureOffset} onChange={(v) => set({ temperatureOffset: v ?? 0 })} />
          </Field>
        </div>
      </Card>
    </>
  );
}
