/**
 * Settings tab "Müllabfuhr": the pickup calendar – the address of the local disposal company's calendar
 * (ICS / webcal, downloaded every six hours) or an uploaded ICS file –, the reminder window and the kinds of
 * waste without reminders.
 *
 * One source at a time: an uploaded file replaces every date once the settings are saved; uploading again or
 * switching to an address and saving deletes the imported dates (see server waste/service.js).
 *
 * Calendars name their pickups differently, so after an address was tested or a file uploaded the
 * assignment card (WasteMapping.tsx) asks which entry is which kind of waste. The dates shown here are the
 * server's evaluation of the calendar under the unsaved assignment (POST /api/waste/preview).
 */
import { useEffect, useRef, useState } from 'react';
import { CalendarCheck, Link2, RotateCw, Upload } from 'lucide-react';
import { api, type WastePreview, type WastePreviewRequest } from '../../lib/api';
import { useStore } from '../../lib/store';
import { daysUntil, pickupDay } from '../../lib/waste';
import type { WasteConfig, WasteData, WasteItem } from '../../lib/types';
import { Toggle } from '../../components/ui';
import { WasteBin } from '../../components/Waste';
import { Card, Field, dimUnless, toggleItem, type TabProps, useBusyAction } from './shared';
import { WasteMappingCard } from './WasteMapping';
import { t, intlLocale } from '../../lib/i18n';

const DEFAULT_WASTE: WasteConfig = {
  enabled: false,
  source: 'url',
  url: '',
  file: null,
  remindFrom: '17:00',
  remindUntil: '10:00',
  severity: 'warning',
  hidden: [],
  field: 'summary',
  mapping: [],
};
/** Largest calendar file accepted (KB); the server refuses larger ones as well. */
const MAX_UPLOAD_KB = 900;
/** Pause after the last change of the assignment before the preview is evaluated again (ms). */
const PREVIEW_DEBOUNCE_MS = 300;

/** Date and time of an upload, short. */
const uploadTime = (ms: number) => new Date(ms).toLocaleString(intlLocale(), { dateStyle: 'short', timeStyle: 'short' });

/**
 * Warns when the calendar runs out soon (the yearly calendars of many disposal companies end on 31 Dec);
 * `fromFile`: asks for a new file instead of a new address.
 */
function ExpiryNote({ last, fromFile = false }: { last: string | null | undefined; fromFile?: boolean }) {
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
      {t(fromFile ? 'settings.waste.pleaseUploadTheNewFile' : 'settings.waste.pleaseGetTheAddressFor')}
    </p>
  );
}

/** Tab "Müllabfuhr": subscribe to the pickup calendar (ICS / webcal) or upload it, check it and set the reminders. */
export function WasteTab({ draft, setDraft }: TabProps) {
  const w = { ...DEFAULT_WASTE, ...draft.waste };
  const set = (p: Partial<WasteConfig>) => setDraft({ ...draft, waste: { ...w, ...p } });
  const toast = useStore((s) => s.toast);
  const live = useStore((s) => s.waste);
  const [preview, setPreview] = useState<WastePreview | null>(null);
  const [server, setServer] = useState<WasteData | null>(null);
  const [busy, run] = useBusyAction();
  const fileInput = useRef<HTMLInputElement>(null);
  const mappingRef = useRef<HTMLDivElement>(null);
  const fromFile = w.source === 'file';
  // the address whose calendar may be evaluated without "Test": the saved one, then the last tested one
  const [knownUrl, setKnownUrl] = useState(() => (draft.waste?.source === 'file' ? '' : (draft.waste?.url ?? '')));
  // a calendar was just read (test or upload): the assignment card asks to check it
  const [review, setReview] = useState(false);

  // the calendar the page shows, evaluated under the unsaved assignment whenever one of them changes
  const target: WastePreviewRequest | null = fromFile
    ? w.file
      ? { source: 'file', file: w.file }
      : null
    : w.url && w.url === knownUrl
      ? { source: 'url', url: w.url }
      : null;
  const targetKey = JSON.stringify(target);
  const assignmentKey = JSON.stringify([w.field, w.mapping]);
  useEffect(() => {
    if (!target) return;
    let alive = true;
    const timer = setTimeout(() => {
      api
        .wastePreview({ ...target, field: w.field, mapping: w.mapping })
        .then((p) => alive && setPreview(p))
        // problems of the calendar itself are reported by "Test" and the upload
        .catch(() => alive && setPreview(null));
    }, PREVIEW_DEBOUNCE_MS);
    return () => {
      alive = false;
      clearTimeout(timer);
    };
  }, [targetKey, assignmentKey]);
  // after a calendar was read, bring the assignment into view
  useEffect(() => {
    if (review && preview) mappingRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }, [review, Boolean(preview)]);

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
        const p = await api.wastePreview({ source: 'url', url: w.url, field: w.field, mapping: w.mapping, fresh: true });
        setPreview(p);
        setKnownUrl(p.url ?? w.url);
        setReview(true);
        if (p.url && p.url !== w.url) set({ url: p.url });
        toast(t('settings.waste.countDatesFound', { count: p.count }), 'success');
      },
      () => setPreview(null),
    );
  /** Changes the source; switching to the address drops the file (the server deletes it on saving). */
  const chooseSource = (source: 'url' | 'file') => {
    if (source === (w.source ?? 'url')) return;
    set(source === 'url' ? { source, file: null } : { source });
    setPreview(null);
    setReview(false);
  };
  /** Uploads a calendar file; it replaces every date once the settings are saved. */
  const upload = (file: File) =>
    run(
      async () => {
        if (file.size > MAX_UPLOAD_KB * 1000) throw new Error(t('settings.waste.fileTooLarge', { size: MAX_UPLOAD_KB }));
        const p = await api.wasteImport(file.name, await file.text());
        setPreview(p);
        setReview(true);
        set({ source: 'file', file: p.file });
        toast(t('settings.waste.countDatesImported', { count: p.count }), 'success');
      },
      () => setPreview(null),
    );
  // what saving will do: a new file replaces, switching to the address deletes the imported dates
  const pendingUpload = fromFile && Boolean(w.file) && w.file?.importedAt !== server?.file?.importedAt;
  const dropsImport = !fromFile && server?.source === 'file';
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
          <Field label="settings.waste.sourceLabel" hint="settings.waste.replaceWarning">
            <div className="flex flex-wrap gap-2" role="radiogroup" aria-label={t('settings.waste.sourceLabel')}>
              <button
                type="button"
                role="radio"
                aria-checked={!fromFile}
                className={`chip ${fromFile ? '' : 'on'}`}
                onClick={() => chooseSource('url')}
              >
                <Link2 size={14} /> {t('settings.waste.sourceUrl')}
              </button>
              <button
                type="button"
                role="radio"
                aria-checked={fromFile}
                className={`chip ${fromFile ? 'on' : ''}`}
                onClick={() => chooseSource('file')}
              >
                <Upload size={14} /> {t('settings.waste.sourceFile')}
              </button>
            </div>
          </Field>
          {fromFile ? (
            <Field label="settings.waste.calendarFile" hint="settings.waste.fileHint" note={<ExpiryNote last={last} fromFile />}>
              <div className="flex flex-wrap items-center gap-3">
                <input
                  ref={fileInput}
                  type="file"
                  accept=".ics,.ical,.ifb,.icalendar,text/calendar"
                  className="hidden"
                  onChange={(e) => {
                    const file = e.target.files?.[0];
                    // the same file can be chosen again later
                    e.target.value = '';
                    if (file) void upload(file);
                  }}
                />
                <button className="btn" disabled={busy} onClick={() => fileInput.current?.click()}>
                  <Upload size={15} /> {t(w.file ? 'settings.waste.uploadNewFile' : 'settings.waste.chooseFile')}
                </button>
                <span className="text-sm text-muted">
                  {w.file
                    ? t('settings.waste.importedFile', { name: w.file.name, time: uploadTime(w.file.importedAt) })
                    : t('settings.waste.noFileYet')}
                </span>
              </div>
            </Field>
          ) : (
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
                    setReview(false);
                  }}
                />
                <button className="btn" disabled={busy || !w.url.trim()} onClick={test}>
                  <CalendarCheck size={15} /> {t('settings.waste.test')}
                </button>
              </div>
            </Field>
          )}
          {pendingUpload && <p className="text-xs text-amber-400">{t('settings.waste.uploadPendingSave')}</p>}
          {dropsImport && <p className="text-xs text-amber-400">{t('settings.waste.switchDeletesImport')}</p>}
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
          {fromFile ? (
            <p className="text-xs text-muted">{t('settings.waste.fileNoUpdates')}</p>
          ) : (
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
          )}
        </div>
      </Card>

      {preview?.entries && (
        <WasteMappingCard
          ref={mappingRef}
          field={w.field ?? 'summary'}
          mapping={w.mapping ?? []}
          entries={preview.entries}
          review={review}
          onChange={(patch) => set(patch)}
        />
      )}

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
