/**
 * Settings tab "Kameras & Einblendungen": per-camera overrides (name, detector datapoints, pop-ups, hiding) and webhook
 * URLs. A Frigate camera shows the datapoints of ioBroker.frigate it brings along as placeholders.
 */
import { useState } from 'react';
import { Camera, Plus } from 'lucide-react';
import { useStore } from '../../lib/store';
import type { CameraConfig } from '../../lib/types';
import { StatePicker } from '../../components/Pickers';
import { Card, EmptyHint, Field, Switch, WebhookUrls, type TabProps } from './shared';
import { CameraPopupSettings } from './CameraPopupSettings';

/** Prefix of the camera ids of Frigate cameras (server/src/frigate/client.js). */
const FRIGATE_ID_PREFIX = 'frigate-';
import { t } from '../../lib/i18n';

/** Lists all known cameras (server list + manually added ids) with their editable overrides. */
export function CamerasTab({ draft, setDraft, webhookToken }: TabProps) {
  const cameras = useStore((s) => s.cameras);
  const [newId, setNewId] = useState('');
  // stored overrides of a camera (ids are compared as strings in case the config holds numeric ids)
  const override = (id: string): CameraConfig => draft.cameras.find((c) => String(c.id) === id) ?? { id };
  const patch = (id: string, p: Partial<CameraConfig>) => {
    const next = { ...override(id), ...p, id };
    const rest = draft.cameras.filter((c) => String(c.id) !== id);
    setDraft({ ...draft, cameras: [...rest, next] });
  };
  // cameras reported by the server plus manually added ones that the server does not know (yet)
  const known = new Map(cameras.map((c) => [c.id, c.name]));
  /**
   * Datapoint a Frigate camera uses while its field is empty: the one of the ioBroker.frigate instance (as the
   * server derives it, see server/src/frigate/client.js), null for other cameras or without an instance.
   */
  const frigateDefault = (id: string, kind: 'motion' | 'person') =>
    id.startsWith(FRIGATE_ID_PREFIX) && draft.frigate?.instance
      ? `${draft.frigate.instance}.${id.slice(FRIGATE_ID_PREFIX.length)}.${kind}`
      : null;
  const ids = [...new Set([...cameras.map((c) => c.id), ...draft.cameras.map((c) => String(c.id))])];
  return (
    <>
      <p className="text-sm text-muted mb-4">{t('settings.cameras.camerasAreReadDirectlyFrom')}</p>
      <CameraPopupSettings draft={draft} setDraft={setDraft} />
      <h3 className="font-semibold mb-3">{t('settings.cameras.individualCameras')}</h3>
      <div className="glass p-4 mb-4 flex flex-wrap items-end gap-3">
        <Field label={t('settings.cameras.addCameraManuallyCameraId')} className="flex-1 min-w-48">
          <input
            className="field"
            inputMode="numeric"
            placeholder={t('settings.cameras.eG3')}
            value={newId}
            onChange={(e) => setNewId(e.target.value.replace(/\D/g, ''))}
          />
        </Field>
        <button
          className="btn"
          disabled={!newId || ids.includes(newId)}
          onClick={() => {
            patch(newId, { name: t('settings.cameras.cameraId', { id: newId }) });
            setNewId('');
          }}
        >
          <Plus size={15} /> {t('settings.cameras.add')}
        </button>
      </div>
      {ids.length === 0 && <EmptyHint>{t('settings.cameras.noCamerasFoundCheckThe')}</EmptyHint>}
      {ids.map((id) => {
        const o = override(id);
        const name = known.get(id) ?? t('settings.cameras.cameraId', { id });
        return (
          <Card key={id} title={t('settings.cameras.cameraId', { id })} right={<Camera size={16} className="text-muted" />}>
            <div className="grid sm:grid-cols-2 gap-4">
              <Field label={t('common.displayName')}>
                <input className="field" value={o.name ?? name} onChange={(e) => patch(id, { name: e.target.value })} />
              </Field>
              <div />
              <Field
                label={t('settings.cameras.iobrokerDatapointNormalMotionOptional')}
                hint={
                  !o.motionState && frigateDefault(id, 'motion')
                    ? t('settings.cameras.fromFrigate', { id: frigateDefault(id, 'motion')! })
                    : undefined
                }
              >
                <StatePicker value={o.motionState ?? ''} onChange={(v) => patch(id, { motionState: v || null })} />
              </Field>
              <Field
                label={t('settings.cameras.iobrokerDatapointPersonAdvancedDetection')}
                hint={
                  !o.peopleState && frigateDefault(id, 'person')
                    ? t('settings.cameras.fromFrigate', { id: frigateDefault(id, 'person')! })
                    : undefined
                }
              >
                <StatePicker value={o.peopleState ?? ''} onChange={(v) => patch(id, { peopleState: v || null })} />
              </Field>
            </div>
            {/* `popup` is the camera's master switch; changing one of the kind switches turns it back on */}
            <div className="grid sm:grid-cols-3 gap-x-8 mt-2">
              <Switch
                label={t('settings.cameras.popUpOnMotion')}
                checked={o.popup !== false && o.popupMotion !== false}
                onChange={(v) => patch(id, { popup: true, popupMotion: v })}
              />
              <Switch
                label={t('settings.cameras.popUpOnPersonDetection')}
                checked={o.popup !== false && o.popupPeople !== false}
                onChange={(v) => patch(id, { popup: true, popupPeople: v })}
              />
              <Switch label={t('settings.cameras.hideCamera')} checked={Boolean(o.hidden)} onChange={(v) => patch(id, { hidden: v })} />
            </div>
            <div className="mt-3 rounded-2xl border border-line p-3 text-xs text-muted">
              {t('settings.cameras.webhookUrlsForThisCameras')}
              <WebhookUrls camera={id} token={webhookToken} />
            </div>
          </Card>
        );
      })}
    </>
  );
}
