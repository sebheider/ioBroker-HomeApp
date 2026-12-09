/**
 * Dialog that runs the automatic ioBroker discovery and merges (or replaces) the result into the draft. It
 * names the integrations (manufacturer and ioBroker adapter) the proposal comes from and reminds that a
 * device only appears once its adapter is installed and running.
 */
import { useEffect, useState } from 'react';
import { Download } from 'lucide-react';
import { api, type Discovery } from '../../lib/api';
import { useStore } from '../../lib/store';
import { DEVICE_TYPES } from '../../lib/deviceTypes';
import { INTEGRATION_AREAS } from '../../lib/integrations';
import type { AppConfig, DeviceType } from '../../lib/types';
import { Modal } from '../../components/ui';
import { Switch } from './shared';
import { t } from '../../lib/i18n';

/** Merges two lists by id; entries of `add` win over existing ones with the same id. */
const mergeById = <T extends { id: string }>(old: T[], add: T[]) => {
  const m = new Map(old.map((x) => [x.id, x]));
  for (const x of add) m.set(x.id, x);
  return [...m.values()];
};

/** Shows what the discovery found and applies it to the draft (not saved yet). */
export function DiscoveryDialog({ draft, setDraft, onClose }: { draft: AppConfig; setDraft: (c: AppConfig) => void; onClose: () => void }) {
  const toast = useStore((s) => s.toast);
  const [found, setFound] = useState<Discovery | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [replace, setReplace] = useState(false);

  // the discovery can take a while; ignore its result if the dialog was closed before it returned
  useEffect(() => {
    let alive = true;
    api
      .discover()
      .then((d) => alive && setFound(d))
      .catch((e: Error) => alive && setError(e.message));
    return () => {
      alive = false;
    };
  }, []);

  const apply = () => {
    if (!found) return;
    setDraft({
      ...draft,
      rooms: replace ? found.rooms : mergeById(draft.rooms, found.rooms),
      devices: replace ? found.devices : mergeById(draft.devices, found.devices),
      scenes: replace ? found.scenes : mergeById(draft.scenes, found.scenes),
      energy: found.energy ?? draft.energy,
      // weather datapoints mapped by hand win over discovered ones
      weather: found.weather ? { ...draft.weather, states: { ...found.weather.states, ...draft.weather.states } } : draft.weather,
    });
    toast(t('settings.devices.discoveredDevicesImportedSaveNow'), 'success');
    onClose();
  };

  // number of found devices per type
  const types = found
    ? Object.entries(found.devices.reduce<Record<string, number>>((a, d) => ({ ...a, [d.type]: (a[d.type] ?? 0) + 1 }), {}))
    : [];

  return (
    <Modal open onClose={onClose} title={t('settings.devices.automaticDiscovery')}>
      {error && <p className="text-rose-400 text-sm">{error}</p>}
      {!error && !found && <p className="text-muted text-sm">{t('settings.devices.searchingTheDataSourceThis')}</p>}
      {found && (
        <div className="flex flex-col gap-4">
          <p className="text-sm text-muted">
            {found.energy
              ? t('settings.devices.foundDevicesDevicesInRooms', {
                  devices: found.devices.length,
                  rooms: found.rooms.length,
                  scenes: found.scenes.length,
                })
              : t('settings.devices.foundDevicesDevicesInRoomsRooms', {
                  devices: found.devices.length,
                  rooms: found.rooms.length,
                  scenes: found.scenes.length,
                })}
          </p>
          <div className="flex flex-wrap gap-2">
            {types.map(([type, n]) => (
              <span key={type} className="chip">
                {DEVICE_TYPES[type as DeviceType] ? t(DEVICE_TYPES[type as DeviceType].label) : type}: {n}
              </span>
            ))}
          </div>
          {found.integrations && found.integrations.length > 0 && (
            <div className="text-sm">
              <p className="text-muted mb-1">{t('integrations.discoveryFrom')}</p>
              <ul className="space-y-1">
                {found.integrations.map((i) => (
                  <li key={i.id} className="flex flex-wrap gap-x-2">
                    <span className="font-medium">{i.areas.map((area) => t(INTEGRATION_AREAS[area] ?? area)).join(' · ')}</span>
                    <span className="text-muted">{t('integrations.vendorViaAdapter', { vendor: i.vendor, adapter: i.adapter })}</span>
                  </li>
                ))}
              </ul>
            </div>
          )}
          <p className="text-xs text-muted">{t('integrations.discoveryMissingHint')}</p>
          <Switch label={t('settings.devices.replaceExistingConfigurationOtherwiseEntries')} checked={replace} onChange={setReplace} />
          <p className="text-xs text-muted">{t('settings.devices.suggestionsTakeEffectAfterSaving')}</p>
          <div className="flex justify-end gap-2">
            <button className="btn" onClick={onClose}>
              {t('common.cancel')}
            </button>
            <button className="btn primary" onClick={apply}>
              <Download size={15} /> {t('settings.devices.apply')}
            </button>
          </div>
        </div>
      )}
    </Modal>
  );
}
