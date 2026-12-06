/** Free-text widget of the own start page. */
import type { Widget } from '../../../lib/widgets';
import { HudPanel } from '../../../components/Hud';
import { C } from '../../dashboard/colors';
import { str } from '../shared';
import { t } from '../../../lib/i18n';

/** Free text with an optional title. */
export function TextWidget({ w }: { w: Widget }) {
  const rawTitle = str(w.options.title);
  const title = rawTitle === 'Notiz' ? t(rawTitle) : rawTitle;
  return (
    <HudPanel title={title || undefined} color={C.violet}>
      <p className="text-sm whitespace-pre-wrap break-words">{str(w.options.text)}</p>
    </HudPanel>
  );
}
