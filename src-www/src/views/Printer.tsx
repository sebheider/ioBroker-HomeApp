/**
 * Printer page ("3D-Drucker"): webcam (tap = MJPEG live view), the current print with progress gauge,
 * remaining time and expected end, temperatures with the curve of the last 30 minutes and details
 * of the job and the connection (OctoPrint or Bambu Lab). For Bambu Lab printers also health
 * messages, state and controls and the AMS. The data is pushed by the server (see server octoprint.js).
 */
import { useEffect, useState } from 'react';
import { CloudOff, Expand, Printer3d, Radio, X } from 'lucide-react';
import { api } from '../lib/api';
import { useStore } from '../lib/store';
import { clockTime, num } from '../lib/format';
import { duration, fileLabel, filamentText, percent, printerStatus, sourceName, wifiText } from '../lib/printer';
import type { PrinterData, PrinterTempHistory } from '../lib/types';
import { AreaChart, Legend, type ChartSeries } from '../components/Charts';
import { ArcGauge, toneStyle } from '../components/Hud';
import { Empty, Modal, OpenSettingsButton, PageHeader, Panel, Rise, Stagger } from '../components/ui';
import { PrintFacts, PrintProgressBar, PrinterLive, PrinterStateChip, PrinterWebcam } from '../components/Printer';
import { AmsCard, BambuStatusCard, HmsCard } from '../components/Bambu';
import { t } from '../lib/i18n';

/** Curve colours per sensor. */
const TEMP_COLORS: Record<string, string> = { tool0: '#fb923c', tool1: '#f43f5e', tool2: '#facc15', bed: '#38bdf8', chamber: '#a78bfa' };
const tempColor = (key: string) => TEMP_COLORS[key] ?? '#94a3b8';

/** Where OctoPrint's remaining time comes from. */
const LEFT_ORIGIN: Record<string, string> = {
  linear: 'printer.linearlyExtrapolated',
  analysis: 'printer.gCodeAnalysis',
  estimate: 'printer.estimate',
  average: 'printer.averageOfPreviousPrints',
  'mixed-analysis': 'printer.analysisAndEstimate',
  'mixed-average': 'printer.averageAndEstimate',
};

/** Temperature curves of the last ~30 minutes, refreshed every 30 seconds while the page is open. */
function useTempHistory(enabled: boolean) {
  const [data, setData] = useState<PrinterTempHistory>({});
  useEffect(() => {
    if (!enabled) return;
    let alive = true;
    const load = () => {
      if (document.hidden) return;
      api
        .printerTemps()
        .then((d) => alive && setData(d))
        .catch(() => {
          /* keep the last curve */
        });
    };
    load();
    const t = setInterval(load, 30000);
    return () => {
      alive = false;
      clearInterval(t);
    };
  }, [enabled]);
  return data;
}

/** Webcam picture in the ratio of the camera; a tap opens the live view. */
function WebcamCard({ p, onLive }: { p: PrinterData; onLive: () => void }) {
  return (
    <button className="glass block w-full overflow-hidden p-0 text-left relative" onClick={onLive} aria-label={t('printer.openLiveImage')}>
      <div className="relative" style={{ aspectRatio: p.webcam.ratio === '4:3' ? '4 / 3' : '16 / 9' }}>
        <PrinterWebcam className="absolute inset-0" />
        <div className="absolute inset-x-0 top-0 p-3 flex items-center gap-2 bg-gradient-to-b from-black/60 to-transparent text-white">
          <span className="w-2 h-2 rounded-full bg-red-500 anim-breathe" />
          <span className="text-sm font-semibold drop-shadow">{t('common.webcam')}</span>
          <Expand size={14} className="ml-auto opacity-70" />
        </div>
      </div>
    </button>
  );
}

/** The current (or last) print: gauge, file, progress bar and times. */
function JobCard({ p }: { p: PrinterData }) {
  const st = printerStatus(p);
  const pct = percent(p);
  if (!p.job) {
    return (
      <Panel title="printer.printJob">
        <p className="text-sm text-muted">
          {p.connected
            ? t('printer.noPrintJobLoaded')
            : t('printer.noDataWhileSourceIs', { source: t(p.kind === 'bambu' ? 'printer.thePrinter' : 'common.octoprint') })}
        </p>
      </Panel>
    );
  }
  return (
    <Panel title={p.active ? 'printer.currentPrint' : 'printer.lastPrint'} right={<PrinterStateChip p={p} />}>
      {/* gauge beside the text only if the card itself is wide enough for the three times (container query, see SpotifyView) */}
      <div className="@container">
        <div className="grid gap-4 items-center @min-[26rem]:grid-cols-[minmax(0,8rem)_minmax(0,1fr)]" style={toneStyle(st.color)}>
          <div className="w-full max-w-[9rem] mx-auto">
            <ArcGauge value={pct} max={100} unit="%" colors={['#6366f1', st.color]} />
          </div>
          <div className="min-w-0">
            <div className="font-semibold break-words leading-snug" title={p.job.file}>
              {fileLabel(p.job.file)}
            </div>
            <PrintProgressBar p={p} className="mt-3" />
            {p.active ? (
              <PrintFacts p={p} className="mt-3" />
            ) : (
              <p className="text-sm text-muted mt-3">
                {t('printer.printTime')} {duration(p.progress?.printTime)}
              </p>
            )}
          </div>
        </div>
      </div>
      {p.printerError && <p className="text-sm text-rose-400 mt-3">{p.printerError}</p>}
    </Panel>
  );
}

/** Current temperatures and their curves (actual as area, target as thin line). */
function TempCard({ p }: { p: PrinterData }) {
  const history = useTempHistory(p.enabled && p.connected);
  const series: ChartSeries[] = [];
  for (const [key, s] of Object.entries(history)) {
    series.push({ id: key, label: t(s.label), color: tempColor(key), data: s.actual });
    if (s.target.some(([, v]) => v > 0))
      series.push({
        id: `${key}-target`,
        label: t('printer.labelTarget', { label: t(s.label) }),
        color: `${tempColor(key)}99`,
        data: s.target,
        line: true,
      });
  }
  return (
    <Panel title="printer.temperatures" right={series.length > 0 && <Legend items={series} />}>
      {p.temps.length ? (
        <div className="grid grid-cols-2 sm:grid-cols-3 gap-3">
          {p.temps.map((temp) => {
            const heating = temp.target != null && temp.target > 0 && temp.actual != null && temp.actual < temp.target - 2;
            return (
              <div
                key={temp.key}
                className="rounded-xl px-3 py-2 border border-line"
                style={{
                  background: `color-mix(in srgb, ${tempColor(temp.key)} 8%, transparent)`,
                  borderTop: `2px solid ${tempColor(temp.key)}`,
                }}
              >
                <div className="text-[0.65rem] text-muted uppercase tracking-wider">
                  {t(temp.label)}
                  {heating ? ` · ${t('common.heating')}` : ''}
                </div>
                <div className="text-2xl font-bold tabular-nums">
                  {temp.actual == null ? '–' : num(temp.actual, 1)}
                  <span className="text-sm text-muted font-semibold"> °C</span>
                </div>
                <div className="text-xs text-muted">
                  {temp.target ? `${t('common.target')} ${num(temp.target, 0)} °C` : t('printer.heaterOff')}
                </div>
              </div>
            );
          })}
        </div>
      ) : (
        <p className="text-sm text-muted">
          {p.connected && p.kind !== 'bambu' ? t('printer.thePrinterIsNotConnected') : t('printer.noData')}
        </p>
      )}
      {series.length > 0 && (
        <div className="mt-4">
          <div className="text-[0.65rem] text-muted uppercase tracking-[0.18em] mb-1">{t('printer.last30Minutes')}</div>
          <AreaChart series={series} height={200} unit="°C" format={(v) => num(v, 0)} />
        </div>
      )}
    </Panel>
  );
}

/** File, source, filament and connection details. */
function DetailsCard({ p }: { p: PrinterData }) {
  const rows: [string, string][] = [];
  if (p.job) {
    rows.push([t('printer.file'), p.job.file]);
    if (p.job.size != null) rows.push([t('common.size'), `${num(p.job.size / 1048576, 1)} MB`]);
    rows.push([
      t('printer.location'),
      p.job.origin === 'sdcard' ? t('printer.printerSdCard') : p.job.origin === 'cloud' ? 'Bambu Cloud' : t('common.octoprint'),
    ]);
    if (p.job.user) rows.push([t('printer.startedBy'), p.job.user]);
    const fil = filamentText(p.job.filament);
    if (fil) rows.push([t('printer.filament'), fil]);
    if (p.job.estimatedPrintTime != null) rows.push([t('printer.estimatedPrintTime'), duration(p.job.estimatedPrintTime)]);
    const origin = p.progress?.printTimeLeftOrigin;
    if (p.active && origin) rows.push([t('printer.timeRemainingFrom'), t(LEFT_ORIGIN[origin] ?? origin)]);
  }
  rows.push([`${t('common.status')} (${sourceName(p)})`, p.stateText || '–']);
  const b = p.bambu;
  if (b?.model) rows.push([t('common.model'), b.model]);
  if (p.version) rows.push([t('common.version'), p.version]);
  if (b) {
    if (b.serial) rows.push([t('common.serialNumber'), b.serial]);
    for (const n of b.nozzles) {
      const value = [n.diameter ? `${num(n.diameter, 1)} mm` : null, n.type, n.active ? t('common.active') : null]
        .filter(Boolean)
        .join(' · ');
      if (value) rows.push([t(n.label), value]);
    }
    const wifi = wifiText(b.wifi);
    if (wifi) rows.push([t('printer.wiFi'), wifi]);
    if (b.sdcard != null) rows.push([t('printer.memoryCard'), b.sdcard ? t('printer.inserted') : t('printer.missing')]);
    if (b.timelapse != null) rows.push([t('printer.timelapse'), b.timelapse ? t('common.on') : t('common.off')]);
  }
  if (p.user) rows.push([t('printer.signedInAs'), p.user]);
  rows.push([t('printer.updated'), clockTime(p.updatedAt)]);
  return (
    <Panel title="common.details">
      <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-1.5 text-sm">
        {rows.map(([k, v]) => (
          <div key={k} className="contents">
            <dt className="text-muted">{k}</dt>
            <dd className="break-words">{v}</dd>
          </div>
        ))}
      </dl>
    </Panel>
  );
}

/** Live view of the webcam in a large dialog (the MJPEG stream closes with it). */
function LiveDialog({ p, open, onClose }: { p: PrinterData; open: boolean; onClose: () => void }) {
  return (
    <Modal open={open} onClose={onClose} wide zoom>
      <div className="flex flex-col gap-3">
        <div className="flex items-center gap-3">
          <span className="chip on !bg-red-500/90 uppercase">
            <Radio size={13} className="anim-breathe" /> {t('common.live')}
          </span>
          <h2 className="text-lg font-semibold flex-1 truncate">{p.name}</h2>
          <button className="btn btn-icon" onClick={onClose} aria-label={t('common.close')}>
            <X size={18} />
          </button>
        </div>
        <div className="rounded-2xl overflow-hidden bg-black" style={{ aspectRatio: p.webcam.ratio === '4:3' ? '4 / 3' : '16 / 9' }}>
          {open && <PrinterLive className="w-full h-full" />}
        </div>
      </div>
    </Modal>
  );
}

/** Page of the 3D printer. */
export function PrinterView() {
  const p = useStore((s) => s.printer);
  const [live, setLive] = useState(false);

  if (!p?.enabled) {
    return (
      <div>
        <PageHeader title="common.n3dPrinter" />
        <Empty icon={<Printer3d size={28} />} title="printer.no3dPrinterConfigured" text="printer.connectOctoprintOrABambu">
          <OpenSettingsButton />
        </Empty>
      </div>
    );
  }

  const subtitle = !p.connected
    ? (p.error ?? (p.kind === 'bambu' ? t('printer.connectingToPrinter') : t('printer.connectingToOctoprint')))
    : [
        p.demo ? t('printer.simulatedPrinterDemo') : p.version,
        p.active && p.progress?.printTimeLeft != null
          ? t('printer.durationRemaining', { duration: duration(p.progress.printTimeLeft) })
          : null,
      ]
        .filter(Boolean)
        .join(' · ');

  // two columns only when the page itself is wide enough (container query in the scaled rem of the
  // kiosk mode, see SpotifyView); in one column: webcam, current print, printer state (Bambu),
  // AMS (Bambu), temperatures, details
  const col = 'contents @5xl:flex flex-col gap-4 min-w-0';
  return (
    <div className="@container">
      <PageHeader title={p.name} subtitle={subtitle}>
        <PrinterStateChip p={p} />
        {p.webcam.available && (
          <button className="btn" onClick={() => setLive(true)}>
            <Radio size={15} /> {t('common.live')}
          </button>
        )}
      </PageHeader>
      {!p.connected && p.error ? (
        <Empty icon={<CloudOff size={28} />} title={t('printer.sourceUnreachable', { source: sourceName(p) })} text={p.error}>
          <OpenSettingsButton />
        </Empty>
      ) : (
        <>
          {p.bambu && p.bambu.hms.length > 0 && (
            <div className="mb-4">
              <HmsCard hms={p.bambu.hms} />
            </div>
          )}
          <Stagger className="grid gap-4 @5xl:grid-cols-[minmax(0,1.35fr)_minmax(0,1fr)] items-start">
            <Rise className={col}>
              {p.webcam.available && (
                <div className="min-w-0 order-1 @5xl:order-none">
                  <WebcamCard p={p} onLive={() => setLive(true)} />
                </div>
              )}
              {p.bambu && (
                <div className="min-w-0 order-4 @5xl:order-none empty:hidden">
                  <AmsCard b={p.bambu} />
                </div>
              )}
              <div className="min-w-0 order-5 @5xl:order-none">
                <TempCard p={p} />
              </div>
            </Rise>
            <Rise className={col}>
              <div className="min-w-0 order-2 @5xl:order-none">
                <JobCard p={p} />
              </div>
              {p.bambu && (
                <div className="min-w-0 order-3 @5xl:order-none">
                  <BambuStatusCard p={p} />
                </div>
              )}
              <div className="min-w-0 order-6 @5xl:order-none">
                <DetailsCard p={p} />
              </div>
            </Rise>
          </Stagger>
        </>
      )}
      <LiveDialog p={p} open={live} onClose={() => setLive(false)} />
    </div>
  );
}
