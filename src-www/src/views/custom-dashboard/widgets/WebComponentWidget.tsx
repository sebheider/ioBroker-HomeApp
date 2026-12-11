/** Widget that shows a web component of an ioBroker adapter (see components/WebComponentHost.tsx). */
import { useContext, useMemo } from 'react';
import { Blocks } from 'lucide-react';
import { WIDGETS, type Widget } from '../../../lib/widgets';
import { parseSettings } from '../../../lib/webComponents/settings';
import { HudPanel } from '../../../components/Hud';
import { WebComponentHost } from '../../../components/WebComponentHost';
import { C } from '../../dashboard/colors';
import { DashboardEditing, str } from '../shared';
import { t } from '../../../lib/i18n';

/** Web component of an adapter, in the frame of the start page (title bar) or without it (option `frame`). */
export function WebComponentWidget({ w }: { w: Widget }) {
  const editing = useContext(DashboardEditing);
  const tag = str(w.options.component);
  const settingsJson = str(w.options.settings);
  const settings = useMemo(() => parseSettings(settingsJson), [settingsJson]);
  const body = tag ? (
    <WebComponentHost tag={tag} settings={settings} editMode={editing} />
  ) : (
    <div className="absolute inset-0 flex items-center justify-center gap-2 p-3 text-sm text-muted text-center">
      <Blocks size={16} className="shrink-0" /> {t('webComponents.noneChosen')}
    </div>
  );
  if (w.options.frame === false) return <div className="relative min-h-0 h-full">{body}</div>;
  return (
    <HudPanel
      title={str(w.options.title) || str(w.options.name) || t(WIDGETS.webComponent.label)}
      color={C.violet}
      bodyClassName="flex flex-col"
    >
      <div className="relative flex-1 min-h-0">{body}</div>
    </HudPanel>
  );
}
