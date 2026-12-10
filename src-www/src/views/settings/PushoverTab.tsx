/**
 * Settings tab "Pushover": push notifications to phones – credentials, test message, which events are sent
 * with which priority, and quiet hours.
 */
import { useEffect, useState } from 'react';
import { Send } from 'lucide-react';
import { api } from '../../lib/api';
import { useStore } from '../../lib/store';
import type { PushEvent, PushPriority, PushoverConfig, PushoverStatus } from '../../lib/types';
import { Toggle } from '../../components/ui';
import { Card, Field, LONG_MASK, SecretInput, Switch, dimUnless, type TabProps, useBusyAction } from './shared';
import { t, intlLocale } from '../../lib/i18n';

const ev = (enabled: boolean, priority: PushPriority) => ({ enabled, priority });
const DEFAULT_PUSHOVER: PushoverConfig = {
  enabled: false,
  device: '',
  sound: '',
  appUrl: '',
  quietFrom: '',
  quietUntil: '',
  attachImage: true,
  cameraFollowPopup: true,
  printerProgressMinutes: 30,
  events: {
    alarm: ev(true, 1),
    warning: ev(true, 0),
    info: ev(false, -1),
    cleared: ev(false, -1),
    waste: ev(true, 0),
    ventilation: ev(false, -1),
    printerDone: ev(true, 0),
    printerError: ev(true, 1),
    printerCancelled: ev(false, 0),
    printerPaused: ev(true, 0),
    printerProgress: ev(false, -1),
    people: ev(true, 0),
    motion: ev(false, -1),
  },
};

const PRIORITIES: { value: PushPriority; label: string }[] = [
  { value: -1, label: 'common.low' },
  { value: 0, label: 'settings.pushover.normal' },
  { value: 1, label: 'settings.pushover.highEvenInDoNot' },
  { value: 2, label: 'settings.pushover.emergencyRepeatsUntilAcknowledged' },
];

/** Choices for the interval of the printer status updates (minutes). */
const PROGRESS_MINUTES = [10, 15, 20, 30, 45, 60, 90, 120, 180, 240];
const minutesLabel = (m: number) =>
  m < 60
    ? t('common.countMinutes', { count: m })
    : m === 60
      ? t('common.n1Hour')
      : m % 60
        ? t('settings.pushover.hoursHMinutesMin', { hours: Math.floor(m / 60), minutes: m % 60 })
        : t('common.countHours', { count: m / 60 });

const SOUNDS = [
  'pushover',
  'bike',
  'bugle',
  'cashregister',
  'classical',
  'cosmic',
  'falling',
  'gamelan',
  'incoming',
  'intermission',
  'magic',
  'mechanical',
  'pianobar',
  'siren',
  'spacealarm',
  'tugboat',
  'alien',
  'climb',
  'persistent',
  'echo',
  'updown',
  'vibrate',
  'none',
];

/** Events grouped as shown in the settings (`title`, `hint` and the labels are catalog keys). */
const GROUPS: { id: string; title: string; hint?: string; events: { key: PushEvent; label: string; hint: string }[] }[] = [
  {
    id: 'rules',
    title: 'settings.pushover.customNotificationsSensors',
    hint: 'settings.pushover.rulesFromNotificationsPushoverCan',
    events: [
      { key: 'alarm', label: 'settings.pushover.alarms', hint: 'settings.pushover.rulesOfTypeAlarm' },
      { key: 'warning', label: 'settings.pushover.warnings', hint: 'settings.pushover.rulesOfTypeWarning' },
      { key: 'info', label: 'common.notices', hint: 'settings.pushover.rulesOfTypeNotice' },
      { key: 'cleared', label: 'settings.pushover.allClear', hint: 'settings.pushover.whenTheConditionForA' },
    ],
  },
  {
    id: 'reminders',
    title: 'settings.pushover.reminders',
    events: [
      { key: 'waste', label: 'common.wasteCollection', hint: 'settings.pushover.onTheEveningBeforeAnd' },
      { key: 'ventilation', label: 'common.ventilation', hint: 'settings.pushover.ventilationRecommendedOrCloseThe' },
    ],
  },
  {
    id: 'printer',
    title: 'common.n3dPrinter',
    events: [
      { key: 'printerDone', label: 'settings.pushover.printFinished', hint: 'settings.pushover.withDurationAndWebcamImage' },
      { key: 'printerError', label: 'settings.pushover.printError', hint: 'settings.pushover.printEndedWithAnError' },
      { key: 'printerCancelled', label: 'settings.pushover.printCancelled', hint: '' },
      { key: 'printerPaused', label: 'settings.pushover.printPaused', hint: 'settings.pushover.eGFilamentRanOut' },
      {
        key: 'printerProgress',
        label: 'settings.pushover.statusUpdatesDuringPrinting',
        hint: 'settings.pushover.regularlyWithProgressRemainingTime',
      },
    ],
  },
  {
    id: 'cameras',
    title: 'common.cameras',
    events: [
      { key: 'people', label: 'cameras.personDetected', hint: 'settings.pushover.advancedDetection' },
      { key: 'motion', label: 'common.motion', hint: 'settings.pushover.normalMotionDetection' },
    ],
  },
];

/** Status line: active, last message, last error. */
function StatusLine({ status, enabled }: { status: PushoverStatus | null; enabled: boolean }) {
  if (!status || !enabled) return null;
  const time = (ts: number) =>
    new Date(ts).toLocaleString(intlLocale(), { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });
  if (status.demo) return <p className="text-sm text-muted mb-3">{t('settings.pushover.noEventsAreSentIn')}</p>;
  return (
    <div className="text-sm mb-3 grid gap-0.5">
      {status.active ? (
        <p className="text-emerald-400">{t('settings.pushover.active')}</p>
      ) : (
        <p className="text-muted">{t('settings.pushover.activeAfterSavingOnceThe')}</p>
      )}
      {status.lastSent && (
        <p className="text-muted">
          {t('settings.pushover.lastSentTitleTime', { title: status.lastSent.title, time: time(status.lastSent.ts) })}
        </p>
      )}
      {status.lastError && (!status.lastSent || status.lastError.ts > status.lastSent.ts) && (
        <p className="text-rose-400">
          {status.lastError.message} · {time(status.lastError.ts)}
        </p>
      )}
    </div>
  );
}

/** Tab "Pushover": keys of the Pushover account and which events are pushed to the phone. */
export function PushoverTab({ draft, setDraft }: TabProps) {
  const p: PushoverConfig = { ...DEFAULT_PUSHOVER, ...draft.pushover, events: { ...DEFAULT_PUSHOVER.events, ...draft.pushover?.events } };
  const set = (patch: Partial<PushoverConfig>) => setDraft({ ...draft, pushover: { ...p, ...patch } });
  const setEvent = (key: PushEvent, patch: Partial<PushoverConfig['events'][PushEvent]>) =>
    set({ events: { ...p.events, [key]: { ...p.events[key], ...patch } } });
  const toast = useStore((s) => s.toast);
  const [status, setStatus] = useState<PushoverStatus | null>(null);
  const [testing, run] = useBusyAction();
  useEffect(() => {
    let alive = true;
    api
      .pushoverStatus()
      .then((s) => alive && setStatus(s))
      .catch(() => alive && setStatus(null));
    return () => {
      alive = false;
    };
  }, []);
  const hasKeys = Boolean((p.user || p.userSet) && (p.token || p.tokenSet));

  const test = () =>
    run(async () => {
      await api.pushoverTest(p);
      toast(t('settings.pushover.testMessageSent'), 'success');
    });

  return (
    <>
      <Card
        title="settings.pushover.pushover"
        right={<Toggle checked={p.enabled} onChange={(v) => set({ enabled: v })} label="settings.pushover.pushover" />}
      >
        <StatusLine status={status} enabled={p.enabled} />
        <p className="text-sm text-muted mb-4">
          {t('settings.pushover.sendsNotificationsToYourPhone')}{' '}
          <a className="underline" href="https://pushover.net" target="_blank" rel="noreferrer">
            pushover.net
          </a>{' '}
          {t('settings.pushover.signInInstallThePushover')}
        </p>
        <div className={`grid sm:grid-cols-2 gap-4 ${dimUnless(p.enabled)}`}>
          {/* the stored keys are never sent to the browser; an empty field keeps them */}
          <Field
            label={t('settings.pushover.userOrGroupKey')}
            hint={(p.userSet ? t('common.savedLeaveBlankToKeep') + ' ' : '') + t('settings.pushover.shownAtTheTopOf')}
          >
            <SecretInput mono mask={LONG_MASK} value={p.user} isSet={p.userSet} onChange={(user) => set({ user })} />
          </Field>
          <Field
            label={t('settings.pushover.applicationApiToken')}
            hint={(p.tokenSet ? t('common.savedLeaveBlankToKeep') + ' ' : '') + t('settings.pushover.tokenForYourPushoverApplication')}
          >
            <SecretInput mono mask={LONG_MASK} value={p.token} isSet={p.tokenSet} onChange={(token) => set({ token })} />
          </Field>
          <Field label={t('common.devices')} hint={t('settings.pushover.pushoverDeviceNamesSeparatedBy')}>
            <input
              className="field"
              value={p.device}
              maxLength={100}
              placeholder={t('settings.pushover.eGIphoneIpad')}
              onChange={(e) => set({ device: e.target.value })}
            />
          </Field>
          <Field label={t('settings.pushover.sound')}>
            <select className="field" value={p.sound} onChange={(e) => set({ sound: e.target.value })}>
              <option value="">{t('settings.pushover.accountDefault')}</option>
              {SOUNDS.map((s) => (
                <option key={s} value={s}>
                  {s}
                </option>
              ))}
            </select>
          </Field>
          <Field
            label={t('settings.pushover.appUrlForLinks')}
            className="sm:col-span-2"
            hint={t('settings.pushover.tappingTheLinkInThe')}
            note={
              p.appUrl !== location.origin && (
                <button type="button" className="btn !py-1 !text-xs mt-2" onClick={() => set({ appUrl: location.origin })}>
                  {t('settings.pushover.useThisAddressOrigin', { origin: location.origin })}
                </button>
              )
            }
          >
            <input
              className="field"
              value={p.appUrl}
              placeholder="https://homeapp.fritz.box:8080"
              onChange={(e) => set({ appUrl: e.target.value })}
            />
          </Field>
        </div>
        <div className={`mt-4 ${dimUnless(p.enabled)}`}>
          <button className="btn" disabled={!hasKeys || testing} onClick={test}>
            <Send size={15} /> {testing ? t('settings.pushover.sending') : t('settings.pushover.sendTestMessage')}
          </button>
        </div>
      </Card>

      <div className={dimUnless(p.enabled)}>
        {GROUPS.map((g) => (
          <Card key={g.id} title={g.title}>
            {g.hint && <p className="text-xs text-muted -mt-2 mb-3">{t(g.hint)}</p>}
            <div className="grid gap-3">
              {g.events.map((e) => {
                const cur = p.events[e.key];
                return (
                  <div key={e.key} className="flex flex-wrap items-center gap-x-4 gap-y-2">
                    <div className="flex-1 min-w-[10rem]">
                      <div className="text-sm">{t(e.label)}</div>
                      {e.hint && <div className="text-[0.7rem] text-muted">{t(e.hint)}</div>}
                    </div>
                    <select
                      className={`field !w-auto ${cur.enabled ? '' : 'opacity-50'}`}
                      aria-label={t('settings.pushover.priorityLabel', { label: t(e.label) })}
                      value={cur.priority}
                      onChange={(x) => setEvent(e.key, { priority: Number(x.target.value) as PushPriority })}
                    >
                      {PRIORITIES.map((o) => (
                        <option key={o.value} value={o.value}>
                          {t(o.label)}
                        </option>
                      ))}
                    </select>
                    <Toggle checked={cur.enabled} onChange={(v) => setEvent(e.key, { enabled: v })} label={t(e.label)} />
                  </div>
                );
              })}
            </div>
            {g.id === 'printer' && (
              <div className={`mt-3 ${p.events.printerProgress.enabled ? '' : 'opacity-50'}`}>
                <Field label={t('settings.pushover.statusUpdateEvery')} hint={t('settings.pushover.onlyWhilePrintingShowThe')}>
                  <select
                    className="field !w-auto"
                    value={p.printerProgressMinutes}
                    onChange={(e) => set({ printerProgressMinutes: Number(e.target.value) })}
                  >
                    {[...new Set([...PROGRESS_MINUTES, p.printerProgressMinutes])]
                      .sort((a, b) => a - b)
                      .map((m) => (
                        <option key={m} value={m}>
                          {minutesLabel(m)}
                        </option>
                      ))}
                  </select>
                </Field>
              </div>
            )}
            {g.id === 'cameras' && (
              <div className="mt-3 grid sm:grid-cols-2 gap-x-8">
                <Switch
                  label="settings.pushover.onlyWhenThePopUp"
                  checked={p.cameraFollowPopup}
                  onChange={(v) => set({ cameraFollowPopup: v })}
                />
                <Switch
                  label="settings.pushover.attachCameraOrWebcamImage"
                  checked={p.attachImage}
                  onChange={(v) => set({ attachImage: v })}
                />
              </div>
            )}
          </Card>
        ))}

        <Card title={t('common.quietHours')}>
          <p className="text-sm text-muted mb-3">{t('settings.pushover.duringTheseHoursNormalAnd')}</p>
          <div className="grid grid-cols-2 gap-4 max-w-md">
            <Field label={t('common.from')}>
              <input className="field" type="time" value={p.quietFrom} onChange={(e) => set({ quietFrom: e.target.value })} />
            </Field>
            <Field label={t('common.to')}>
              <input className="field" type="time" value={p.quietUntil} onChange={(e) => set({ quietUntil: e.target.value })} />
            </Field>
          </div>
          {(p.quietFrom || p.quietUntil) && (
            <button type="button" className="btn !py-1 !text-xs mt-3" onClick={() => set({ quietFrom: '', quietUntil: '' })}>
              {t('settings.pushover.noQuietHours')}
            </button>
          )}
        </Card>
      </div>
    </>
  );
}
