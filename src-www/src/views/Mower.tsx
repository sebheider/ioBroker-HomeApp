/**
 * Lawn mower page ("Rasenmäher"): live map of the current session, state, progress and battery, the commands
 * (start, pause, resume, back to the station) plus maintenance (status refresh, reset the map, determine the
 * charging station again) and details. The values come from the device's ioBroker datapoints – the mower's
 * ioBroker adapter (e.g. navimow) has to provide them, which the page names below its header; several
 * mowers are switched with chips in the header.
 */
import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { CloudOff, Eraser, Expand, MapPinOff, RefreshCw, TriangleAlert, X } from 'lucide-react';
import { isOn, useStateValues } from '../lib/store';
import { useDevices } from '../lib/selectors';
import { useNow } from '../lib/hooks';
import { LawnMower } from '../lib/icons';
import { clockTime, num, timeAgo } from '../lib/format';
import { MAINTENANCE_LABELS, areaText, commandTarget, isDocked, mowerStatus, parsePoint, parseTrack } from '../lib/mower';
import { adapterInstancesOf } from '../lib/integrations';
import { t } from '../lib/i18n';
import type { Device } from '../lib/types';
import { ArcGauge, LiquidGauge, toneStyle } from '../components/Hud';
import { Empty, Modal, OpenSettingsButton, PageHeader, Panel, Rise, Stagger } from '../components/ui';
import {
  MAP_COLORS,
  MowerCommandButtons,
  MowerMap,
  MowerStateChip,
  hasMapData,
  msOrNull,
  numOrNull,
  useMowerCommand,
} from '../components/Mower';
import { DataSourceNote } from '../components/DataSource';

/** A position counts as live while it is younger than this (the mower reports about every two seconds). */
const LIVE_MS = 30_000;

/** Keys of the drive commands and of the maintenance buttons that are sent like a command. */
const DRIVE_COMMANDS = ['start', 'pause', 'resume', 'home'];
const MAINTENANCE_COMMANDS = ['refresh', 'resetMap'];

/** Button that asks once more before it acts (the second tap within four seconds confirms). */
function ConfirmButton({
  icon,
  label,
  question,
  busy,
  onConfirm,
}: {
  icon: ReactNode;
  label: string;
  question: string;
  busy: boolean;
  onConfirm: () => void;
}) {
  const [armed, setArmed] = useState(false);
  useEffect(() => {
    if (!armed) return;
    const t = setTimeout(() => setArmed(false), 4000);
    return () => clearTimeout(t);
  }, [armed]);
  return (
    <button
      type="button"
      className={`btn ${armed ? 'danger' : ''}`}
      aria-busy={busy}
      onClick={() => {
        if (!armed) return setArmed(true);
        setArmed(false);
        onConfirm();
      }}
    >
      {icon}
      {armed ? question : label}
    </button>
  );
}

/** Small key figure (label above, value below). */
function Fact({ label, value, sub }: { label: string; value: ReactNode; sub?: ReactNode }) {
  return (
    <div className="rounded-2xl p-3 border border-line bg-[color-mix(in_srgb,var(--fg)_5%,transparent)] min-w-0">
      <div className="text-[0.7rem] uppercase tracking-wider text-muted truncate">{label}</div>
      <div className="mt-1 text-xl font-bold tabular-nums truncate">{value}</div>
      {sub && <div className="text-xs text-muted truncate">{sub}</div>}
    </div>
  );
}

/** Legend entry of the map. */
function Key({ color, label, round = true }: { color: string; label: string; round?: boolean }) {
  return (
    <span className="inline-flex items-center gap-1.5">
      <i className={`inline-block w-2.5 h-2.5 ${round ? 'rounded-full' : 'rounded-[3px]'}`} style={{ background: color }} />
      {label}
    </span>
  );
}

/** Map with legend and a button for the large view. */
function MapCard({ d, v, onExpand }: { d: Device; v: Record<string, unknown>; onExpand: () => void }) {
  const now = useNow(5000);
  const located = msOrNull(v.positionTime);
  const live = located !== null && now - located < LIVE_MS;
  const status = mowerStatus(v.state, d.options.stateMap);
  const mapped = ['track', 'frame', 'x', 'y'].some((k) => d.states[k]);
  const data = hasMapData(v);
  return (
    <Panel
      title={t('mower.map')}
      right={
        <div className="flex items-center gap-2">
          {live && (
            <span className="chip on !cursor-default" style={toneStyle(status.color)}>
              <i className="w-1.5 h-1.5 rounded-full bg-white anim-breathe" /> {t('common.live')}
            </span>
          )}
          {data && (
            <button type="button" className="btn btn-icon" onClick={onExpand} aria-label={t('mower.showMapFullSize')}>
              <Expand size={16} />
            </button>
          )}
        </div>
      }
    >
      {data ? (
        <>
          <button
            type="button"
            className="mower-ground block w-full p-0 cursor-zoom-in"
            onClick={onExpand}
            aria-label={t('mower.showMapFullSize')}
          >
            <MowerMap d={d} values={v} className="mower-map-page" />
          </button>
          <div className="flex flex-wrap gap-x-4 gap-y-1 mt-3 text-xs text-muted">
            <Key color={MAP_COLORS.swath} label={t('mower.mowedThisSession')} round={false} />
            <Key color={MAP_COLORS.start} label={t('mower.start')} />
            <Key color={status.color} label={t('mower.mower')} round={false} />
            {d.states.station && <Key color={MAP_COLORS.station} label={t('mower.chargingStation')} round={false} />}
            {located !== null && <span className="ml-auto">{t('mower.positionTime', { time: timeAgo(located) })}</span>}
          </div>
        </>
      ) : (
        <p className="text-sm text-muted">{mapped ? t('mower.noMapDataYetThe') : t('mower.toShowTheMapAssign')}</p>
      )}
    </Panel>
  );
}

/** State, progress, battery and mowed areas. */
function StatusCard({ d, v }: { d: Device; v: Record<string, unknown> }) {
  const status = mowerStatus(v.state, d.options.stateMap);
  const track = useMemo(() => parseTrack(v.track), [v.track]);
  const progress = numOrNull(v.progress) ?? track?.percentage ?? null;
  const area = numOrNull(v.area) ?? track?.area ?? null;
  const battery = numOrNull(v.battery);
  const charging = status.activity === 'charging' || (isDocked(status.activity) && battery !== null && battery < 100);
  const showProgress = Boolean(d.states.progress || d.states.track);
  return (
    <Panel title={t('common.status')} className="h-full">
      {(showProgress || d.states.battery) && (
        <div className="grid grid-cols-2 gap-3 justify-items-center">
          {showProgress && (
            <div className="w-full max-w-[10rem]">
              <ArcGauge value={progress} max={100} unit="%" colors={['#0ea5e9', status.color]} label={t('common.progress')} />
            </div>
          )}
          {d.states.battery && (
            <div className="w-full max-w-[10rem]">
              <LiquidGauge
                percent={battery}
                color={battery !== null && battery <= 20 ? '#f43f5e' : '#34d399'}
                charging={charging}
                label={t(charging ? 'mower.batteryCharging' : 'common.battery2')}
              />
            </div>
          )}
        </div>
      )}
      {(d.states.area || d.states.weekArea || area !== null) && (
        <div className="grid grid-cols-2 gap-2.5 mt-4">
          <Fact
            label={t('mower.thisSession')}
            value={areaText(area)}
            sub={progress !== null ? t('mower.valueOfTheArea', { value: num(progress, 0) }) : undefined}
          />
          {d.states.weekArea && <Fact label={t('mower.thisWeek')} value={areaText(numOrNull(v.weekArea))} />}
        </div>
      )}
    </Panel>
  );
}

/** Start / pause / resume / back to the station (beside the state on narrow pages, so the map moves up). */
function ControlsCard({ d, v }: { d: Device; v: Record<string, unknown> }) {
  const status = mowerStatus(v.state, d.options.stateMap);
  const hasCommands = DRIVE_COMMANDS.some((k) => commandTarget(d, k));
  return (
    <Panel title={t('mower.controls')} className="h-full flex flex-col">
      {hasCommands ? (
        <MowerCommandButtons d={d} activity={status.activity} fill />
      ) : (
        <p className="text-sm text-muted">{t('mower.noControlsAreMappedUnder')}</p>
      )}
    </Panel>
  );
}

/** Status refresh, map reset and determining the charging station again, with a note on the delay of the adapter. */
function MaintenanceCard({ d }: { d: Device }) {
  const { busy, send } = useMowerCommand(d);
  const hasMaintenance = MAINTENANCE_COMMANDS.some((k) => commandTarget(d, k)) || Boolean(d.states.station);
  const hasCommands = DRIVE_COMMANDS.some((k) => commandTarget(d, k));
  if (!hasMaintenance && !hasCommands) return null;
  return (
    <Panel title={t('mower.maintenance')}>
      {hasMaintenance && (
        <div className="flex flex-wrap gap-2 mb-4">
          {commandTarget(d, 'refresh') && (
            <button
              type="button"
              className="btn"
              aria-busy={busy === 'refresh'}
              onClick={() => send('refresh', t(MAINTENANCE_LABELS.refresh))}
            >
              <RefreshCw size={15} className={busy === 'refresh' ? 'anim-spin-fast anim-loader' : ''} /> {t(MAINTENANCE_LABELS.refresh)}
            </button>
          )}
          {commandTarget(d, 'resetMap') && (
            <ConfirmButton
              icon={<Eraser size={15} />}
              label={t(MAINTENANCE_LABELS.resetMap)}
              question={t('mower.areYouSureYouWant')}
              busy={busy === 'resetMap'}
              onConfirm={() => send('resetMap', t(MAINTENANCE_LABELS.resetMap))}
            />
          )}
          {d.states.station && (
            <ConfirmButton
              icon={<MapPinOff size={15} />}
              label={t(MAINTENANCE_LABELS.station)}
              question={t('mower.forgetStation')}
              busy={busy === 'station'}
              onConfirm={() => send('station', t(MAINTENANCE_LABELS.station), '')}
            />
          )}
        </div>
      )}
      <p className="text-xs text-muted leading-relaxed">
        {t('mower.commandsGoThroughTheAdapter')}
        {d.states.station && ' ' + t('mower.theAdapterDetectsAForgotten')}
      </p>
    </Panel>
  );
}

/** Raw state, model, firmware, times, position, the cloud connection and the adapter the data comes from. */
function DetailsCard({ d, v }: { d: Device; v: Record<string, unknown> }) {
  useNow(15000);
  const updated = msOrNull(v.updated);
  const located = msOrNull(v.positionTime);
  const x = numOrNull(v.x);
  const y = numOrNull(v.y);
  const station = parsePoint(v.station);
  const at = (t: number) => `${clockTime(t)} (${timeAgo(t)})`;
  const rows: [string, string][] = [];
  if (v.state != null && v.state !== '') rows.push([t('mower.statusAdapter'), String(v.state)]);
  if (v.model) rows.push([t('common.model'), String(v.model)]);
  if (v.firmware) rows.push([t('common.firmware'), String(v.firmware)]);
  if (updated) rows.push([t('mower.lastStatusUpdate'), at(updated)]);
  if (located) rows.push([t('mower.lastPosition'), at(located)]);
  if (x !== null && y !== null) rows.push([t('common.position'), `x ${num(x, 2)} m · y ${num(y, 2)} m`]);
  if (d.states.station)
    rows.push([
      t('mower.chargingStation'),
      station ? `x ${num(station.x, 2)} m · y ${num(station.y, 2)} m` : t('mower.unknownDetectedWhenDocking'),
    ]);
  if (d.states.online) rows.push([t('mower.cloudConnection'), isOn(v.online) ? t('mower.connected') : t('mower.disconnected')]);
  if (!rows.length) return null;
  return (
    <Panel title={t('common.details')}>
      <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-1.5 text-sm">
        {rows.map(([k, val]) => (
          <div key={k} className="contents">
            <dt className="text-muted">{k}</dt>
            <dd className="break-words">{val}</dd>
          </div>
        ))}
      </dl>
    </Panel>
  );
}

/** Hint above the cards: no cloud connection, or a state that needs attention (lifted, error). */
function Problem({ d, v }: { d: Device; v: Record<string, unknown> }) {
  const status = mowerStatus(v.state, d.options.stateMap);
  const offline = Boolean(d.states.online) && !isOn(v.online);
  if (!offline && !status.problem) return null;
  // the adapter instance that reports the connection, e.g. navimow.0
  const adapter = adapterInstancesOf([d.states.online, d.states.state])[0] ?? 'ioBroker';
  const [title, text] = offline
    ? [t('mower.noCloudConnection'), t('mower.adapterHasNoCloudConnection', { adapter })]
    : status.activity === 'lifted'
      ? [t('mower.mowerLifted'), t('mower.theMowerReportsThatIt')]
      : [t('mower.mowerReportsStatus', { status: t(status.label) }), t('mower.checkTheMower')];
  return (
    <div className="glass tile tone-alert active p-4 mb-4 flex items-start gap-3" role="status">
      <div className="icon-bubble on">{offline ? <CloudOff size={20} /> : <TriangleAlert size={20} />}</div>
      <div className="min-w-0">
        <div className="font-semibold">{title}</div>
        <p className="text-sm text-muted mt-0.5">{text}</p>
      </div>
    </div>
  );
}

/** Page content of one mower. */
function MowerPanels({ d, chooser }: { d: Device; chooser: ReactNode }) {
  const v = useStateValues(d.states);
  const [big, setBig] = useState(false);
  useNow(30000);
  const updated = msOrNull(v.updated);
  const subtitle =
    [v.model ? t('mower.modelName', { name: String(v.model) }) : null, updated ? t('mower.statusTime', { time: timeAgo(updated) }) : null]
      .filter(Boolean)
      .join(' · ') || undefined;
  // two columns only when the page itself is wide enough (map | state, controls, maintenance, details); below,
  // state and controls side by side above the map (from about 32rem, e.g. a 1200×1920 display at DPR 2),
  // on phones everything in one column: state, controls, map, maintenance, details
  const col = 'contents @5xl:flex flex-col gap-4 min-w-0';
  const wide = 'min-w-0 @lg:col-span-2 @5xl:col-span-1 @5xl:order-none';
  return (
    <div className="@container">
      <PageHeader title={d.name} subtitle={subtitle}>
        {chooser}
        <MowerStateChip value={v.state} stateMap={d.options.stateMap} />
      </PageHeader>
      <DataSourceNote ids={Object.values(d.states)} className="-mt-2 mb-4" />
      <Problem d={d} v={v} />
      <Stagger className="grid gap-4 @lg:grid-cols-2 @5xl:grid-cols-[minmax(0,1.4fr)_minmax(0,1fr)] @5xl:items-start">
        <Rise className={col}>
          <div className={`order-3 ${wide}`}>
            <MapCard d={d} v={v} onExpand={() => setBig(true)} />
          </div>
        </Rise>
        <Rise className={col}>
          <div className="min-w-0 order-1 @5xl:order-none">
            <StatusCard d={d} v={v} />
          </div>
          <div className="min-w-0 order-2 @5xl:order-none">
            <ControlsCard d={d} v={v} />
          </div>
          <div className={`order-4 ${wide}`}>
            <MaintenanceCard d={d} />
          </div>
          <div className={`order-5 ${wide}`}>
            <DetailsCard d={d} v={v} />
          </div>
        </Rise>
      </Stagger>
      <Modal open={big} onClose={() => setBig(false)} wide zoom>
        <div className="flex flex-col gap-3">
          <div className="flex items-center gap-3">
            <h2 className="text-lg font-semibold flex-1 truncate">{d.name}</h2>
            <MowerStateChip value={v.state} stateMap={d.options.stateMap} />
            <button type="button" className="btn btn-icon" onClick={() => setBig(false)} aria-label={t('common.close')}>
              <X size={18} />
            </button>
          </div>
          <div className="mower-ground">
            <MowerMap d={d} values={v} className="mower-map-large" />
          </div>
        </div>
      </Modal>
    </div>
  );
}

/** Page of the lawn mowers. */
export function MowerView() {
  const devices = useDevices();
  const mowers = useMemo(() => devices.filter((d) => d.type === 'mower'), [devices]);
  const [selected, setSelected] = useState<string | null>(null);
  const d = mowers.find((m) => m.id === selected) ?? mowers[0];
  if (!d) {
    return (
      <div>
        <PageHeader title={t('common.lawnMower')} />
        <Empty icon={<LawnMower size={28} />} title={t('mower.noMowerConfigured')} text={t('mower.addAMowerUnder')}>
          <OpenSettingsButton />
        </Empty>
      </div>
    );
  }
  const chooser = mowers.length > 1 && (
    <div className="flex flex-wrap gap-2">
      {mowers.map((m) => (
        <button
          key={m.id}
          type="button"
          className={`chip ${m.id === d.id ? 'on' : ''}`}
          onClick={() => setSelected(m.id)}
          aria-pressed={m.id === d.id}
        >
          {m.name}
        </button>
      ))}
    </div>
  );
  return <MowerPanels key={d.id} d={d} chooser={chooser} />;
}
