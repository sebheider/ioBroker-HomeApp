/** Helpers shared by the widgets and the editor of the own start page. */
import { createContext, useMemo } from 'react';
import {
  Activity,
  AirVent,
  Blocks,
  Camera,
  Clock3,
  CloudSun,
  DoorOpen,
  Gauge,
  House,
  LayoutDashboard,
  Lightbulb,
  Music,
  Printer3d,
  Puzzle,
  Recycle,
  Shield,
  Sparkles,
  ToggleRight,
  Type,
  Umbrella,
  Wind,
  Zap,
  type LucideIcon,
} from 'lucide-react';
import { useStore } from '../../lib/store';
import { activeExtensions } from '../../lib/extensions';
import { WIDGETS, widgetPart, type Widget, type WidgetType } from '../../lib/widgets';
import { t } from '../../lib/i18n';

/** Catalogue / editor icon of every widget type. */
export const ICONS: Record<WidgetType, LucideIcon> = {
  clock: Clock3,
  status: House,
  weather: CloudSun,
  weatherPart: Umbrella,
  gauge: Gauge,
  energy: Zap,
  energyPart: Activity,
  security: Shield,
  camera: Camera,
  rooms: LayoutDashboard,
  room: DoorOpen,
  scenes: Sparkles,
  lights: Lightbulb,
  devices: ToggleRight,
  text: Type,
  printer: Printer3d,
  spotify: Music,
  waste: Recycle,
  ventilation: AirVent,
  kiosk: Wind,
  extension: Puzzle,
  webComponent: Blocks,
};

/** True while the start page is being edited (web components then write nothing and take no clicks). */
export const DashboardEditing = createContext(false);

/** Widget option as string ('' for anything else, options come from stored JSON). */
export const str = (v: unknown) => (typeof v === 'string' ? v : '');
/** Widget option as list of ids; non-string entries are dropped. */
export const ids = (v: unknown) => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : []);

/**
 * Title of a text widget as shown: its own title, else the default title "note" in the current language.
 * Older versions stored that default as German text ("Notiz"); `t()` still recognises it.
 */
export function textWidgetTitle(w: Widget) {
  const title = str(w.options.title);
  const note = t('customDashboard.note');
  return !title || t(title) === note ? note : title;
}

/** Name of a widget in the editor: the chosen part (gauge, weather or energy detail), the own title or the module name, otherwise the name of the widget type. */
export const widgetLabel = (w: Widget) => {
  const part = widgetPart(w);
  if (w.type === 'text') return textWidgetTitle(w);
  return (
    (part && t(part.label)) ||
    (w.type === 'devices' && str(w.options.title)) ||
    (w.type === 'extension' && useStore.getState().extensions.find((m) => m.id === str(w.options.extension))?.name) ||
    (w.type === 'webComponent' && (str(w.options.title) || str(w.options.name))) ||
    t(WIDGETS[w.type].label)
  );
};

/** Enabled external modules that bring a widget for the start page. */
export function useWidgetModules() {
  const extensions = useStore((s) => s.extensions);
  const all = useStore((s) => s.config?.extensions);
  return useMemo(() => activeExtensions(extensions, all).filter((m) => m.widget), [extensions, all]);
}
