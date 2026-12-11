/**
 * Shows one web component of an ioBroker adapter: imports its module, creates the element and hands it the
 * socket of the app, its settings, the theme and the edit mode (see lib/webComponents).
 *
 * The element fills the box of the host (`position: absolute; inset: 0`): components lay out with
 * `container-type: size` and would otherwise have no height. In edit mode the element writes nothing and
 * reacts to no clicks.
 */
import { useEffect, useMemo, useRef, useState } from 'react';
import { Blocks } from 'lucide-react';
import { componentName, defineComponent, useWebComponentCatalog } from '../lib/webComponents/catalog';
import { elementSettings } from '../lib/webComponents/settings';
import { hostSocket } from '../lib/webComponents/socket';
import { useHostTheme } from '../lib/webComponents/theme';
import { t } from '../lib/i18n';

/** The properties the host sets on the element. */
type HostedElement = HTMLElement & { socket?: unknown; settings?: unknown; theme?: unknown; editMode?: boolean };

/** A note in place of the component (loading, missing, failed). */
function Note({ text }: { text: string }) {
  return (
    <div className="absolute inset-0 flex items-center justify-center gap-2 p-3 text-sm text-muted text-center">
      <Blocks size={16} className="shrink-0" /> {text}
    </div>
  );
}

/**
 * The web component with the tag `tag`, filling its parent (which must be positioned and have a size).
 *
 * @param tag tag of the component, e.g. `iob-ping-device`
 * @param settings the stored values of its settings
 * @param editMode true while the page is edited
 */
export function WebComponentHost({
  tag,
  settings,
  editMode = false,
}: {
  tag: string;
  settings: Record<string, unknown>;
  editMode?: boolean;
}) {
  const { catalog, error: catalogError } = useWebComponentCatalog();
  const component = catalog?.components.find((c) => c.manifest.tag === tag);
  const box = useRef<HTMLDivElement>(null);
  const [element, setElement] = useState<HostedElement | null>(null);
  const [error, setError] = useState('');
  const theme = useHostTheme();
  // a new object makes the element diff its subscriptions again: only when the values change
  const settingsJson = JSON.stringify(settings);
  const typed = useMemo(
    () => (component ? elementSettings(component.manifest, JSON.parse(settingsJson) as Record<string, unknown>) : null),
    [component, settingsJson],
  );
  // what the element gets when it is created (the effects below keep it up to date afterwards)
  const latest = useRef({ typed, theme, editMode });
  latest.current = { typed, theme, editMode };

  // create the element once its module is defined; remove it when the component changes or the widget goes
  useEffect(() => {
    if (!component) return;
    let active = true;
    let created: HostedElement | null = null;
    setError('');
    defineComponent(component).then(
      () => {
        if (!active || !box.current) return;
        created = document.createElement(component.manifest.tag) as HostedElement;
        created.style.cssText = 'display:block;position:absolute;inset:0;width:100%;height:100%;';
        // properties before the element is connected (a component without the base class may need them at once)
        created.socket = hostSocket();
        created.settings = latest.current.typed ?? {};
        created.theme = latest.current.theme;
        created.editMode = latest.current.editMode;
        box.current.append(created);
        setElement(created);
      },
      (err: unknown) => active && setError(err instanceof Error ? err.message : String(err)),
    );
    return () => {
      active = false;
      created?.remove();
      setElement(null);
    };
  }, [component]);

  useEffect(() => {
    if (element && typed) element.settings = typed;
  }, [element, typed]);
  useEffect(() => {
    if (element) element.theme = theme;
  }, [element, theme]);
  useEffect(() => {
    if (!element) return;
    element.editMode = editMode;
    element.inert = editMode;
    element.style.pointerEvents = editMode ? 'none' : '';
  }, [element, editMode]);

  let note = '';
  if (catalogError) note = t('webComponents.catalogFailed', { error: catalogError });
  else if (!catalog) note = t('webComponents.loading');
  else if (!component) note = t('webComponents.notInstalled', { tag });
  else if (error) note = t('webComponents.loadFailed', { name: componentName(component), error });
  return (
    <div ref={box} className="absolute inset-0" data-web-component={tag}>
      {note && <Note text={note} />}
    </div>
  );
}
