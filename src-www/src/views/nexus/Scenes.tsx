/** Scene buttons of the "Nexus" design. */
import { useState } from 'react';
import { useStore } from '../../lib/store';
import { Icon } from '../../lib/icons';
import { NX } from '../../components/HomeTwin';
import { tc, Panel, upper } from './Panel';
import { useTimeouts } from '../hooks';
import type { Scene } from '../../lib/types';
import { t } from '../../lib/i18n';

/** Colours the scene buttons cycle through. */
const SCENE_COLORS = [NX.violet, '#3b82f6', NX.magenta, NX.amber, NX.green, NX.cyan];

/** Stable fallback, so the selector does not return a new array on every call. */
const NO_SCENES: Scene[] = [];

/** Scene buttons in neon colours; the pressed one shows "active" for a moment. */
export function Scenes() {
  const scenes = useStore((s) => s.config?.scenes) ?? NO_SCENES;
  const run = useStore((s) => s.runScene);
  const [active, setActive] = useState<string | null>(null);
  // the "active" marker is reset by a timer that must not fire after the panel is gone
  const later = useTimeouts();
  if (!scenes.length) return null;
  const start = (id: string, name: string) => {
    void run(id, name);
    setActive(id);
    later(() => setActive((a) => (a === id ? null : a)), 2500);
  };
  return (
    <Panel title={t('common.scenes')} right={`${scenes.length}`} color={NX.violet}>
      <div className="nx-scenes">
        {scenes.map((s, i) => (
          <button
            key={s.id}
            className={`nx-scene ${active === s.id ? 'on' : ''}`}
            style={tc(SCENE_COLORS[i % SCENE_COLORS.length])}
            onClick={() => start(s.id, s.name)}
          >
            <Icon name={s.icon} size={18} />
            <span>{s.name}</span>
            {active === s.id && <em>{upper(t('common.active'))}</em>}
          </button>
        ))}
      </div>
    </Panel>
  );
}
