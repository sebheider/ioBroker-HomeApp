/** Free-text widget of the own start page. */
import type { Widget } from '../../../lib/widgets';
import { HudPanel } from '../../../components/Hud';
import { C } from '../../dashboard/colors';
import { str, textWidgetTitle } from '../shared';

/** Free text with its title (default: "note"). */
export function TextWidget({ w }: { w: Widget }) {
  return (
    <HudPanel title={textWidgetTitle(w)} color={C.violet}>
      <p className="text-sm whitespace-pre-wrap break-words">{str(w.options.text)}</p>
    </HudPanel>
  );
}
