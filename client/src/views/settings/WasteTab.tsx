/**
 * Settings tab "Müllabfuhr": address of the pickup calendar (ICS / webcal of the local disposal company),
 * reminder window and kinds of waste without reminders.
 */
import { useEffect, useState } from 'react';
import { CalendarCheck, RotateCw } from 'lucide-react';
import { api, type WastePreview } from '../../lib/api';
import { useStore } from '../../lib/store';
import { daysUntil, pickupDay } from '../../lib/waste';
import type { WasteConfig, WasteData, WasteItem } from '../../lib/types';
import { Toggle } from '../../components/ui';
import { WasteBin } from '../../components/Waste';
import { Card, Field, dimUnless, toggleItem, type TabProps, useBusyAction } from './shared';
import { t, intlLocale } from '../../lib/i18n';

const DEFAULT_WASTE: WasteConfig = { enabled: false, url: '', remindFrom: '17:00', remindUntil: '10:00', severity: 'warning', hidden: [] };

/** Warns when the calendar runs out soon (the yearly calendars of many disposal companies end on 31 Dec). */
function ExpiryNote({ last }: { last: string | null | undefined }) {
  if (!last) return null;
  const left = daysUntil(last, new Date());
  if (left > 21)
    return (
      <p className="text-xs text-muted mt-1">
        {t('settings.waste.datesThroughDate', { date: new Date(`${last}T12:00`).toLocaleDateString(intlLocale()) })}
      </p>
    );
  return (
    <p className="text-xs text-amber-400 mt-1">
      {t(left < 0 ? 'settings.waste.theCalendarHasNoFuture' : 'settings.waste.theCalendarEndsInCount', { count: left })}{' '}
      {t('settings.waste.pleaseGetTheAddressFor')}
    </p>
  );
}

/** Tab "Müllabfuhr": subscribe to the pickup calendar (ICS / webcal), check it and set the reminders. */
export function WasteTab({ draft, setDraft }: TabProps) {
  const w = { ...DEFAULT_WASTE, ...draft.waste };
  const set = (p: Partial<WasteConfig>) => setDraft({ ...draft, waste: { ...w, ...p } });
  const toast = useStore((s) => s.toast);
  const live = useStore((s) => s.waste);
  const [preview, setPreview] = useState<WastePreview | null>(null);
  const [server, setServer] = useState<WasteData | null>(null);
  const [busy, run] = useBusyAction();

  // reload the server's calendar whenever a new one was pushed; a late answer of an older request is dropped
  useEffect(() => {
    let alive = true;
    api
      .waste()
      .then((d) => alive && setServer(d))
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, [live?.fetchedAt]);

  const test = () =>
    run(
      async () => {
        const p = await api.wastePreview(w.url);
        setPreview(p);
        if (p.url !== w.url) set({ url: p.url });
        toast(t('settings.waste.countDatesFound', { count: p.count }), 'success');
      },
      () => setPreview(null),
    );
  const refresh = () =>
    run(async () => {
      const d = await api.wasteRefresh();
      setServer(d);
      if (d.error) toast(d.error, 'error');
      else toast(t('settings.waste.wasteCalendarRefreshed'), 'success');
    });

  // kinds of waste: from the check of a new address, otherwise from the calendar the server holds
  const kinds: WasteItem[] = preview?.kinds ?? server?.kinds ?? [];
  const next = preview?.next ?? server?.upcoming.slice(0, 5) ?? [];
  const last = preview ? preview.last : server?.last;
  return (
    <>
      <Card
        title={t('settings.waste.collectionCalendar')}
        right={<Toggle checked={w.enabled} onChange={(v) => set({ enabled: v })} label={t('settings.waste.showWasteCollection')} />}
      >
        <div className={`grid gap-4 ${dimUnless(w.enabled)}`}>
          <Field
            label={t('settings.waste.calendarUrlIcsOrWebcal')}
            hint={t('settings.waste.copyTheIcalSubscriptionLink')}
            note={<ExpiryNote last={last} />}
          >
            <div className="flex gap-2">
              <input
                className="field flex-1"
                value={w.url}
                placeholder="https://…/ics"
                onChange={(e) => {
                  set({ url: e.target.value });
                  setPreview(null);
                }}
              />
              <button className="btn" disabled={busy || !w.url.trim()} onClick={test}>
                <CalendarCheck size={15} /> {t('settings.waste.test')}
              </button>
            </div>
          </Field>
          {server?.error && !preview && (
            <p className="text-xs text-amber-400">{t('settings.waste.lastFetchError', { error: server.error })}</p>
          )}
          {next.length > 0 && (
            <div>
              <div className="lbl">
                {t(preview ? 'settings.waste.upcomingDatesTest' : 'settings.waste.upcomingDates')}
                {server?.demo && !preview ? ' – ' + t('settings.waste.sampleCalendarDemoMode') : ''}
              </div>
              <ul className="grid gap-1 text-sm">
                {next.map((d) => (
                  <li key={d.date} className="flex items-center gap-3">
                    <span className="w-24 text-muted shrink-0">{pickupDay(d.date, new Date())}</span>
                    <span className="flex flex-wrap gap-x-3 gap-y-1">
                      {d.items.map((i) => (
                        <span key={i.key} className="inline-flex items-center gap-1.5">
                          <WasteBin item={i} size={12} /> {i.label}
                        </span>
                      ))}
                    </span>
                  </li>
                ))}
              </ul>
            </div>
          )}
          <div>
            <button className="btn !py-1 !text-xs" disabled={busy || !server?.enabled} onClick={refresh}>
              <RotateCw size={13} /> {t('settings.waste.refreshNow')}
            </button>
            <span className="text-xs text-muted ml-2">
              {server?.fetchedAt
                ? t('settings.waste.lastFetchedTime', {
                    time: new Date(server.fetchedAt).toLocaleString(intlLocale(), { dateStyle: 'short', timeStyle: 'short' }),
                  })
                : ''}{' '}
              {t('settings.waste.automaticallyEvery6HoursSaved')}
            </span>
          </div>
        </div>
      </Card>

      <Card title={t('settings.waste.reminder')}>
        <div className={`grid sm:grid-cols-3 gap-4 ${dimUnless(w.enabled)}`}>
          <Field label={t('settings.waste.onTheEveningBeforeFrom')} hint={t('settings.waste.tomorrowNotice')}>
            <input className="field" type="time" value={w.remindFrom} onChange={(e) => set({ remindFrom: e.target.value || '17:00' })} />
          </Field>
          <Field label={t('settings.waste.onCollectionDayUntil')} hint={t('settings.waste.todayNotice')}>
            <input className="field" type="time" value={w.remindUntil} onChange={(e) => set({ remindUntil: e.target.value || '10:00' })} />
          </Field>
          <Field label={t('common.display')}>
            <select className="field" value={w.severity} onChange={(e) => set({ severity: e.target.value as WasteConfig['severity'] })}>
              <option value="warning">{t('common.bannerNotificationProminent')}</option>
              <option value="info">{t('common.onlyInNotifications')}</option>
            </select>
          </Field>
          <div className="sm:col-span-3">
            <div className="lbl">{t('settings.waste.remindAbout')}</div>
            {kinds.length === 0 ? (
              <p className="text-xs text-muted">{t('settings.waste.wasteTypesFromTheCalendar')}</p>
            ) : (
              <div className="flex flex-wrap gap-2">
                {kinds.map((k) => (
                  <label key={k.key} className={`chip cursor-pointer ${w.hidden.includes(k.key) ? '' : 'on'}`} title={k.summary}>
                    <input
                      type="checkbox"
                      className="sr-only"
                      checked={!w.hidden.includes(k.key)}
                      onChange={() => set({ hidden: toggleItem(w.hidden, k.key) })}
                    />
                    <WasteBin item={k} size={12} /> {k.label}
                  </label>
                ))}
              </div>
            )}
            <p className="text-[0.7rem] text-muted mt-2">{t('settings.waste.hiddenWasteTypesAppearNeither')}</p>
          </div>
        </div>
      </Card>
    </>
  );
}
