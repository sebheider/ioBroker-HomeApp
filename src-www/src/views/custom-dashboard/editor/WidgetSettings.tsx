/** Settings dialog of one widget in the editor of the own start page. */
import { useStore } from '../../../lib/store';
import type { Overview } from '../../../lib/overview';
import {
  GRID_COLS,
  MAX_HEIGHT,
  WIDGETS,
  WIDGET_PARTS,
  scalesContent,
  type GridRect,
  type Widget,
  type WidgetOptions,
} from '../../../lib/widgets';
import { Modal } from '../../../components/ui';
import { Field, NumInput, Switch } from '../../settings/shared';
import { str, ids, useWidgetModules } from '../shared';
import { componentName, useWebComponentCatalog } from '../../../lib/webComponents/catalog';
import { MAX_SETTINGS_JSON, formValues, parseSettings } from '../../../lib/webComponents/settings';
import { WebComponentSettingsForm } from './WebComponentSettings';
import { t } from '../../../lib/i18n';

/** Settings of one widget: its own options plus exact position and size. */
export function WidgetSettings({
  w,
  o,
  onChange,
  onPlace,
  onClose,
}: {
  w: Widget;
  o: Overview;
  onChange: (options: WidgetOptions) => void;
  onPlace: (r: GridRect) => void;
  onClose: () => void;
}) {
  const cameras = useStore((s) => s.cameras);
  const modules = useWidgetModules();
  const setOpt = (p: WidgetOptions) => onChange({ ...w.options, ...p });
  const [minW, minH] = WIDGETS[w.type].min;
  const parts = WIDGET_PARTS[w.type];
  const roomName = new Map(o.rooms.map((r) => [r.room.id, r.room.name]));
  const chosen = ids(w.options.devices);
  return (
    <Modal open onClose={onClose} title={t(WIDGETS[w.type].label)}>
      <div className="grid gap-4">
        {w.type === 'clock' && (
          <Switch
            label={t('customDashboard.showStatusMessages')}
            checked={w.options.chips !== false}
            onChange={(v) => setOpt({ chips: v })}
          />
        )}
        {w.type === 'energy' && (
          <Switch
            label={t('customDashboard.showTheLast24Hours')}
            checked={Boolean(w.options.chart)}
            onChange={(v) => setOpt({ chart: v })}
          />
        )}
        {w.type === 'printer' && (
          <Switch
            label={t('customDashboard.showWebcamImage')}
            checked={w.options.webcam !== false}
            onChange={(v) => setOpt({ webcam: v })}
          />
        )}
        {w.type === 'waste' && (
          <Field label={t('customDashboard.numberOfCollectionDays')}>
            <NumInput
              value={typeof w.options.count === 'number' ? w.options.count : 4}
              onChange={(v) => setOpt({ count: Math.min(12, Math.max(1, Math.round(v ?? 4))) })}
            />
          </Field>
        )}
        {parts && (
          <Field label={t(parts.label)}>
            <select className="field" value={str(w.options[parts.option])} onChange={(e) => setOpt({ [parts.option]: e.target.value })}>
              {parts.parts.map((k) => (
                <option key={k.id} value={k.id}>
                  {t(k.label)}
                </option>
              ))}
            </select>
          </Field>
        )}
        {w.type === 'camera' && (
          <Field label={t('common.camera')}>
            <select
              className="field"
              value={str(w.options.camera) || cameras[0]?.id || ''}
              onChange={(e) => setOpt({ camera: e.target.value })}
            >
              {cameras.length === 0 && <option value="">{t('customDashboard.noCamerasAvailable')}</option>}
              {cameras.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name}
                </option>
              ))}
            </select>
          </Field>
        )}
        {w.type === 'room' && (
          <Field label={t('common.room')}>
            <select
              className="field"
              value={str(w.options.room) || o.rooms[0]?.room.id || ''}
              onChange={(e) => setOpt({ room: e.target.value })}
            >
              {o.rooms.length === 0 && <option value="">{t('common.noRoomsFound')}</option>}
              {o.rooms.map((r) => (
                <option key={r.room.id} value={r.room.id}>
                  {r.room.name}
                </option>
              ))}
            </select>
          </Field>
        )}
        {w.type === 'extension' && (
          <Field label={t('customDashboard.externalModule')} hint={t('customDashboard.onlyEnabledModulesWithA')}>
            <select className="field" value={str(w.options.extension)} onChange={(e) => setOpt({ extension: e.target.value })}>
              <option value="">{t('customDashboard.pleaseSelect')}</option>
              {str(w.options.extension) && !modules.some((m) => m.id === str(w.options.extension)) && (
                <option value={str(w.options.extension)}>{t('customDashboard.nameUnavailable', { name: str(w.options.extension) })}</option>
              )}
              {modules.map((m) => (
                <option key={m.id} value={m.id}>
                  {m.name}
                </option>
              ))}
            </select>
          </Field>
        )}
        {w.type === 'webComponent' && <WebComponentOptions w={w} setOpt={setOpt} />}
        {(w.type === 'devices' || w.type === 'text') && (
          <Field label={t('customDashboard.heading')}>
            {/* empty = the default title (devices: "devices", text: "note"), shown as placeholder */}
            <input
              className="field"
              value={str(w.options.title)}
              maxLength={80}
              placeholder={t(w.type === 'devices' ? 'common.devices' : 'customDashboard.note')}
              onChange={(e) => setOpt({ title: e.target.value })}
            />
          </Field>
        )}
        {w.type === 'text' && (
          <Field label={t('common.text')}>
            <textarea
              className="field min-h-28"
              value={str(w.options.text)}
              maxLength={2000}
              onChange={(e) => setOpt({ text: e.target.value })}
            />
          </Field>
        )}
        {(w.type === 'lights' || w.type === 'devices') && (
          <Switch
            label={t('customDashboard.compactControlsLightsAndSwitches')}
            checked={Boolean(w.options.compact)}
            onChange={(v) => setOpt({ compact: v })}
          />
        )}
        {scalesContent({ ...w, options: { ...w.options, scale: true } }) && (
          <Switch
            label={t('customDashboard.scaleContentToFitThe')}
            checked={w.options.scale !== false}
            onChange={(v) => setOpt({ scale: v })}
          />
        )}
        {w.type === 'devices' && (
          <Field label={t('customDashboard.devicesCountSelectedInSelection', { count: chosen.length })}>
            <div className="max-h-64 overflow-y-auto rounded-xl border border-line divide-y divide-[var(--line)]">
              {o.devices.length === 0 && <p className="p-3 text-sm text-muted">{t('customDashboard.noDevicesConfiguredYet')}</p>}
              {o.devices.map((d) => (
                <label key={d.id} className="flex items-center gap-2 px-3 py-2 text-sm cursor-pointer">
                  <input
                    type="checkbox"
                    checked={chosen.includes(d.id)}
                    onChange={(e) => setOpt({ devices: e.target.checked ? [...chosen, d.id] : chosen.filter((x) => x !== d.id) })}
                  />
                  <span className="flex-1 truncate">{d.name}</span>
                  <span className="text-[0.7rem] text-muted truncate">{roomName.get(d.room) ?? ''}</span>
                </label>
              ))}
            </div>
          </Field>
        )}
        <div>
          <div className="lbl">{t('customDashboard.positionAndSizeInGrid')}</div>
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
            <Field label={t('customDashboard.column112')}>
              <NumInput value={w.x + 1} onChange={(v) => v != null && onPlace({ ...w, x: v - 1 })} />
            </Field>
            <Field label={t('customDashboard.row')}>
              <NumInput value={w.y + 1} onChange={(v) => v != null && onPlace({ ...w, y: v - 1 })} />
            </Field>
            <Field label={t('customDashboard.widthMinMax', { min: minW, max: GRID_COLS })}>
              <NumInput value={w.w} onChange={(v) => v != null && onPlace({ ...w, w: Math.min(v, GRID_COLS - w.x) })} />
            </Field>
            <Field label={t('customDashboard.heightMinMax', { min: minH, max: MAX_HEIGHT })}>
              <NumInput value={w.h} onChange={(v) => v != null && onPlace({ ...w, h: v })} />
            </Field>
          </div>
          <p className="text-[0.7rem] text-muted mt-2">{t('customDashboard.widgetsInTheWayMove')}</p>
        </div>
        <div className="flex justify-end">
          <button className="btn primary" onClick={onClose}>
            {t('customDashboard.done')}
          </button>
        </div>
      </div>
    </Modal>
  );
}

/** Options of a web component widget: the component, title and frame, and the settings of the component. */
function WebComponentOptions({ w, setOpt }: { w: Widget; setOpt: (p: WidgetOptions) => void }) {
  const { catalog, error } = useWebComponentCatalog();
  const tag = str(w.options.component);
  const component = catalog?.components.find((c) => c.manifest.tag === tag);
  const values = component ? formValues(component.manifest, parseSettings(w.options.settings)) : {};
  const json = JSON.stringify(values);
  return (
    <>
      <Field label={t('webComponents.component')} hint={error ? t('webComponents.catalogFailed', { error }) : undefined}>
        <select
          className="field"
          value={tag}
          onChange={(e) => {
            const next = catalog?.components.find((c) => c.manifest.tag === e.target.value);
            setOpt({ component: e.target.value, name: next ? componentName(next) : '', settings: '' });
          }}
        >
          <option value="">{t('customDashboard.pleaseSelect')}</option>
          {tag && !component && <option value={tag}>{t('customDashboard.nameUnavailable', { name: str(w.options.name) || tag })}</option>}
          {(catalog?.components ?? []).map((c) => (
            <option key={c.manifest.tag} value={c.manifest.tag}>
              {componentName(c)} ({c.adapter})
            </option>
          ))}
        </select>
      </Field>
      <Field label={t('customDashboard.heading')}>
        <input
          className="field"
          value={str(w.options.title)}
          maxLength={80}
          placeholder={str(w.options.name) || t(WIDGETS.webComponent.label)}
          onChange={(e) => setOpt({ title: e.target.value })}
        />
      </Field>
      <Switch label={t('webComponents.frame')} checked={w.options.frame !== false} onChange={(v) => setOpt({ frame: v })} />
      {component && (
        <WebComponentSettingsForm
          component={component}
          values={values}
          allInstances={catalog?.allInstances ?? []}
          onChange={(next) => {
            const text = JSON.stringify(next);
            if (text.length <= MAX_SETTINGS_JSON && text !== json) setOpt({ settings: text });
          }}
        />
      )}
    </>
  );
}
