/** "Add widget" catalogue of the editor of the own start page. */
import { Plus } from 'lucide-react';
import {
  MAX_WIDGETS,
  WIDGETS,
  WIDGET_PARTS,
  WIDGET_TYPES,
  webComponentCells,
  type WidgetOptions,
  type WidgetPart,
  type WidgetType,
} from '../../../lib/widgets';
import { componentDescription, componentIcon, componentName, useWebComponentCatalog } from '../../../lib/webComponents/catalog';
import { Modal } from '../../../components/ui';
import type { LoadedWebComponent } from '../../../lib/webComponents/catalog';
import { ICONS, useWidgetModules } from '../shared';
import { t } from '../../../lib/i18n';

/**
 * Catalogue of the widgets; a click adds one at the first free place. Widgets with parts (gauges,
 * weather and energy details) also list their parts, so a single part can be added directly; the
 * entry "Externes Modul" lists the enabled external modules that bring a widget, the entry "Web component" the
 * web components of the installed adapters (loaded again whenever the dialog opens).
 */
export function AddDialog({
  open,
  onClose,
  onAdd,
  full,
}: {
  open: boolean;
  onClose: () => void;
  onAdd: (type: WidgetType, options?: WidgetOptions, size?: [number, number]) => void;
  full: boolean;
}) {
  const modules = useWidgetModules();
  const { catalog, error } = useWebComponentCatalog(open);
  const components = catalog?.components ?? [];
  return (
    <Modal open={open} onClose={onClose} title={t('customDashboard.addWidget')} wide>
      {full && <p className="text-sm text-rose-400 mb-3">{t('customDashboard.theDashboardAlreadyHasCount', { count: MAX_WIDGETS })}</p>}
      <div className="grid sm:grid-cols-2 lg:grid-cols-3 gap-3">
        {WIDGET_TYPES.filter((type) => type !== 'extension' || modules.length > 0).map((type) => {
          if (type === 'webComponent') {
            return (
              <WebComponentEntry
                key={type}
                full={full}
                components={components}
                note={
                  error
                    ? t('webComponents.catalogFailed', { error })
                    : !catalog
                      ? t('webComponents.loading')
                      : components.length
                        ? ''
                        : t('webComponents.noneInstalled')
                }
                onAdd={onAdd}
              />
            );
          }
          const I = ICONS[type];
          const parts: { option: string; label: string; parts: readonly WidgetPart[] } | undefined =
            type === 'extension'
              ? {
                  option: 'extension',
                  label: WIDGETS.extension.label,
                  parts: modules.map((m) => ({ id: m.id, label: m.name, size: m.widget?.size ?? WIDGETS.extension.size })),
                }
              : WIDGET_PARTS[type];
          return (
            <div
              key={type}
              className={`rounded-2xl border border-line hover:border-violet-400/50 transition ${parts ? 'sm:col-span-2 lg:col-span-3' : ''}`}
            >
              <button className="w-full text-left p-3 flex gap-3 disabled:opacity-50" disabled={full} onClick={() => onAdd(type)}>
                <div className="icon-bubble on tone-violet !w-9 !h-9 shrink-0">
                  <I size={17} />
                </div>
                <div className="min-w-0">
                  <div className="font-semibold text-sm">{t(WIDGETS[type].label)}</div>
                  <p className="text-xs text-muted mt-0.5">{t(WIDGETS[type].text)}</p>
                </div>
              </button>
              {parts && (
                <div
                  className="flex flex-wrap gap-1.5 px-3 pb-3 -mt-1"
                  role="group"
                  aria-label={t('customDashboard.addLabelDirectly', { label: t(WIDGETS[type].label) })}
                >
                  {parts.parts.map((p) => (
                    <button
                      key={p.id}
                      className="chip !text-xs disabled:opacity-50"
                      disabled={full}
                      onClick={() => onAdd(type, { [parts.option]: p.id }, type === 'extension' ? p.size : undefined)}
                    >
                      <Plus size={12} /> {type === 'extension' ? p.label : t(p.label)}
                    </button>
                  ))}
                </div>
              )}
            </div>
          );
        })}
      </div>
    </Modal>
  );
}

/** Entry of the web components: one chip per component of the installed adapters, with its picture. */
function WebComponentEntry({
  full,
  components,
  note,
  onAdd,
}: {
  full: boolean;
  components: LoadedWebComponent[];
  note: string;
  onAdd: (type: WidgetType, options?: WidgetOptions, size?: [number, number]) => void;
}) {
  const I = ICONS.webComponent;
  return (
    <div className="rounded-2xl border border-line hover:border-violet-400/50 transition sm:col-span-2 lg:col-span-3">
      <div className="w-full text-left p-3 flex gap-3">
        <div className="icon-bubble on tone-violet !w-9 !h-9 shrink-0">
          <I size={17} />
        </div>
        <div className="min-w-0">
          <div className="font-semibold text-sm">{t(WIDGETS.webComponent.label)}</div>
          <p className="text-xs text-muted mt-0.5">{t(WIDGETS.webComponent.text)}</p>
          {note && <p className="text-xs text-muted mt-1">{note}</p>}
        </div>
      </div>
      {components.length > 0 && (
        <div
          className="flex flex-wrap gap-1.5 px-3 pb-3 -mt-1"
          role="group"
          aria-label={t('customDashboard.addLabelDirectly', { label: t(WIDGETS.webComponent.label) })}
        >
          {components.map((c) => {
            const icon = componentIcon(c);
            const name = componentName(c);
            return (
              <button
                key={c.manifest.tag}
                className="chip !text-xs disabled:opacity-50"
                disabled={full}
                title={[componentDescription(c), `${c.adapter} · ${c.manifest.tag}`].filter(Boolean).join('\n')}
                onClick={() => onAdd('webComponent', { component: c.manifest.tag, name }, webComponentCells(c.manifest.size, true))}
              >
                {icon ? <img src={icon} alt="" className="w-3.5 h-3.5 object-contain" /> : <Plus size={12} />} {name}
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
}
