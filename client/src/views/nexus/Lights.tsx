/** Lights panel of the "Nexus" design. */
import { useStore } from '../../lib/store';
import { switchAllOff } from '../../lib/selectors';
import type { Overview } from '../../lib/overview';
import { NX } from '../../components/HomeTwin';
import { Panel } from './Panel';
import { t } from '../../lib/i18n';

/** One segment per lamp, the lamps that are on (not when `compact`) and "Alle aus". */
export function Lights({ o, compact }: { o: Overview; compact: boolean }) {
  const set = useStore((s) => s.set);
  if (!o.lights.length) return null;
  const on = new Set(o.lightsOn.map((d) => d.id));
  const names = o.lightsOn.map((d) => d.name);
  const lamps = (
    <div className={`nx-lamps ${compact ? '!mt-0 flex-1 min-w-0' : ''}`}>
      {o.lights.slice(0, 16).map((d) => (
        <i key={d.id} className={on.has(d.id) ? 'on' : ''} title={d.name} />
      ))}
    </div>
  );
  const off = (
    <button className="nx-btn" disabled={!names.length} onClick={() => switchAllOff(o.lightsOn, set)}>
      {t('common.allOff')}
    </button>
  );
  return (
    <Panel
      title={t('common.lights')}
      right={t('nexus.onCountOfTotal', { on: o.lightsOn.length, total: o.lights.length })}
      to="lights"
      color={o.lightsOn.length ? NX.amber : NX.cyan}
    >
      {compact ? (
        <div className="nx-lrow !mt-[11px]">
          {lamps}
          {off}
        </div>
      ) : (
        <>
          {lamps}
          <div className="nx-lrow">
            <span>
              {names.length
                ? `${names.slice(0, 3).join(' · ')}${names.length > 3 ? ` +${names.length - 3}` : ''}`
                : t('nexus.allLightsAreOff')}
            </span>
            {off}
          </div>
        </>
      )}
    </Panel>
  );
}
