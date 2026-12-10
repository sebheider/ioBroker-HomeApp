/** Device card of blinds / shutters. */
import { motion } from 'motion/react';
import { Square, ChevronUp, ChevronDown } from 'lucide-react';
import type { Device } from '../../lib/types';
import { positionScale, toNum } from '../../lib/format';
import { Slider, useStaticVisuals } from '../ui';
import { useVals, useSet, Head } from './shared';
import { t } from '../../lib/i18n';

/** Blind card. Convention: 100 % = open, 0 % = closed (option `invert` flips this for other hardware). */
export function BlindCard({ d }: { d: Device }) {
  const still = useStaticVisuals();
  const v = useVals(d);
  const set = useSet();
  const invert = Boolean(d.options.invert);
  const min = toNum(d.options.positionMin, 0);
  const max = toNum(d.options.positionMax, 100);
  const scale = positionScale(min, max, invert);
  const open = scale.percent(v.position);
  const write = (openPct: number) => set(d.states.position, scale.value(openPct));
  const closedH = 100 - open;
  return (
    <div className="glass tile tone-cool p-4 flex flex-col gap-3">
      <Head
        d={d}
        icon="blinds"
        on={open < 100}
        sub={open === 100 ? t('devices.open') : open === 0 ? t('devices.closed') : t('devices.valueOpen', { value: Math.round(open) })}
      />
      <div className="flex gap-4 items-center">
        {/* small window with an animated slat curtain */}
        <div
          className="relative w-16 h-20 rounded-lg overflow-hidden border border-line flex-none"
          style={{ background: 'linear-gradient(180deg,#7dd3fc55,#38bdf822)' }}
        >
          <motion.div
            className="absolute inset-x-0 top-0"
            animate={{ height: `${closedH}%` }}
            initial={false}
            transition={still ? { duration: 0 } : { type: 'spring', stiffness: 120, damping: 20 }}
            style={{ background: 'repeating-linear-gradient(180deg,#8b97b8 0 5px,#6b7798 5px 7px)' }}
          />
        </div>
        <div className="flex-1 flex flex-col gap-2">
          <Slider value={Math.round(open)} label={t('devices.opening')} onCommit={write} throttleMs={400} />
          <div className="flex gap-2">
            <button type="button" className="btn flex-1 !p-2" onClick={() => write(100)} aria-label={t('devices.open2')}>
              <ChevronUp size={18} />
            </button>
            {/* "stop" re-sends the current position, which halts most actuators */}
            <button type="button" className="btn flex-1 !p-2" onClick={() => write(Math.round(open))} aria-label={t('devices.stop')}>
              <Square size={14} />
            </button>
            <button type="button" className="btn flex-1 !p-2" onClick={() => write(0)} aria-label={t('common.close')}>
              <ChevronDown size={18} />
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
