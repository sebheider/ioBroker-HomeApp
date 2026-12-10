/** Centre of the "Nexus" design: the digital twin of the house with its header and state line. */
import { isOn, useStateValues, useStore } from '../../lib/store';
import { num, powerText, toNum } from '../../lib/format';
import { NO_STATES } from '../../lib/selectors';
import { OUTSIDE, floorOf, type Overview } from '../../lib/overview';
import { heatPumpRunning, heatPumpWatts } from '../../lib/heatpump';
import { IDLE_W, type EnergyValues } from '../../components/Energy';
import { useNotifications } from '../../components/Notifications';
import { HomeTwin, NX } from '../../components/HomeTwin';
import { toneStyle } from '../../components/Hud';
import { Panel } from './Panel';
import { t } from '../../lib/i18n';

/** Digital twin with its header and the state line of the house; `framed` (kiosk in portrait format): as a panel, callouts as cards on the right. */
export function Center({ o, energy, framed = false }: { o: Overview; energy: EnergyValues; framed?: boolean }) {
  const setView = useStore((s) => s.setView);
  const show = useStore((s) => s.showNotifications);
  const ws = useStore((s) => s.wsConnected);
  const { visible, open, top } = useNotifications();
  const hp = useStateValues(o.heatpump?.states ?? NO_STATES);
  const indoor = o.rooms.filter((r) => !OUTSIDE.test(r.room.name));
  const floors = new Set(indoor.map((r) => floorOf(r.room))).size;

  // most severe notification per room colours that room
  const alertColors: Record<string, string> = {};
  for (const a of visible)
    if (a.room && a.severity !== 'info' && !alertColors[a.room]) alertColors[a.room] = a.severity === 'alarm' ? NX.red : NX.amber;

  const charging = energy.battery < -IDLE_W;
  const discharging = energy.battery > IDLE_W;
  const cop = hp.cop != null ? toNum(hp.cop) : null;
  const flow = hp.flowTemp != null ? toNum(hp.flowTemp) : null;
  const running = o.heatpump ? heatPumpRunning(o.heatpump, hp) : false;
  const hpState = t(running ? 'common.running' : isOn(hp.power) ? 'nexus.ready' : 'common.off');
  const hpWatts = o.heatpump?.states.electricPower ? heatPumpWatts(o.heatpump, hp.electricPower) : null;
  const hpSub = [
    hpState,
    running && hpWatts != null ? powerText(hpWatts) : null,
    cop != null && flow != null ? t('nexus.flowTemperatureC', { temperature: num(flow, 0) }) : null,
  ]
    .filter(Boolean)
    .join(' · ');

  const state = open.length || top === 'alarm' ? 'alarm' : top === 'warning' ? 'warning' : 'ok';
  const color = state === 'alarm' ? NX.red : state === 'warning' ? NX.amber : NX.cyan;
  const parts: { label: string; value: string; color?: string }[] = [];
  if (energy.enabled)
    parts.push({
      label: 'common.energy',
      value:
        energy.grid > IDLE_W
          ? t('nexus.gridPower', { power: powerText(energy.grid) })
          : energy.grid < -IDLE_W
            ? t('common.exportPower', { power: powerText(-energy.grid) })
            : t('nexus.selfSufficient'),
    });
  if (o.contacts.length)
    parts.push({
      label: 'common.security',
      value: o.openContacts.length ? t('nexus.countOpen', { count: o.openContacts.length }) : t('nexus.allClosed'),
      color: o.openContacts.length ? NX.amber : undefined,
    });
  if (o.avgTemp != null) parts.push({ label: 'common.climate', value: t('nexus.averageTemperatureC', { temperature: num(o.avgTemp, 1) }) });
  if (visible.length) parts.push({ label: 'common.reports', value: String(visible.length), color });

  const live = (
    <span className="nx-live" style={{ ['--dot' as string]: ws ? NX.red : NX.muted }}>
      {t(ws ? 'common.live' : 'common.offline')}
    </span>
  );
  const twin = (
    <HomeTwin
      rail={framed}
      rooms={indoor}
      alertColors={alertColors}
      onRoom={(id) => setView('rooms', id)}
      solar={
        energy.enabled
          ? {
              name: t('common.solar'),
              value: powerText(energy.pv),
              sub: energy.dailyYield != null ? t('common.yieldKwhToday', { yield: num(energy.dailyYield, 1) }) : t('nexus.photovoltaics'),
              color: NX.amber,
              onClick: () => setView('energy'),
            }
          : null
      }
      battery={
        energy.enabled && energy.soc != null
          ? {
              name: t('common.battery'),
              value: `${num(energy.soc, 0)} %`,
              sub: charging
                ? t('common.chargingPower', { power: powerText(-energy.battery) })
                : discharging
                  ? t('common.supplyingPower', { power: powerText(energy.battery) })
                  : t('common.idle'),
              color: NX.green,
              soc: energy.soc,
              onClick: () => setView('energy'),
            }
          : null
      }
      heatpump={
        o.heatpump
          ? {
              name: t('common.heatPump'),
              value: cop != null ? `COP ${num(cop, 1)}` : flow != null ? `${num(flow, 0)} °C` : hpState,
              sub: hpSub,
              color: NX.orange,
              onClick: () => setView('climate'),
            }
          : null
      }
    />
  );
  const status = (
    <button className="nx-status" style={toneStyle(color)} onClick={() => show(true)} aria-label={t('nexus.openNotifications')}>
      <div className="st">{t(state === 'alarm' ? 'common.alarm' : state === 'warning' ? 'common.warning' : 'nexus.systemOptimal')}</div>
      {parts.length > 0 && (
        <div className="ss">
          {parts.map((p) => (
            <span key={p.label}>
              {t(p.label)}
              <b style={p.color ? { color: p.color } : undefined}>{p.value}</b>
            </span>
          ))}
        </div>
      )}
    </button>
  );
  if (framed) {
    return (
      <Panel
        title={t('nexus.digitalTwin')}
        right={
          <span className="nx-twin-r">
            {floors} {t(floors === 1 ? 'common.floor' : 'nexus.floors')} · {indoor.length} {t('common.rooms')}
            {live}
          </span>
        }
        color={color}
        className="nx-twin"
      >
        <div className="nx-stage">{twin}</div>
        {status}
      </Panel>
    );
  }
  return (
    <section className="nx-center">
      <div className="nx-chead">
        <b>{t('nexus.digitalTwin')}</b>
        <span className="mid">
          {floors} {t(floors === 1 ? 'common.floor' : 'nexus.floors')} · {indoor.length} {t('common.rooms')} · {o.devices.length}{' '}
          {t('common.devices')}
        </span>
        {live}
      </div>
      <div className="nx-stage">{twin}</div>
      {status}
    </section>
  );
}
