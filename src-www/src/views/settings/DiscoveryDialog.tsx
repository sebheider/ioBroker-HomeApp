/**
 * Dialog that runs the automatic ioBroker discovery and merges (or replaces) the result into the draft. Before
 * the run the discovery can be limited to object folders, ioBroker rooms and functions, so that a large
 * installation is set up step by step instead of all at once. The result names the integrations
 * (manufacturer and ioBroker adapter) the proposal comes from and reminds that a device only appears once its
 * adapter is installed and running.
 */
import { useEffect, useMemo, useState } from 'react';
import { ArrowLeft, Download, ScanSearch } from 'lucide-react';
import { api, type Discovery, type DiscoveryScope, type DiscoveryScopes, type ScopeOption } from '../../lib/api';
import { useStore } from '../../lib/store';
import { DEVICE_TYPES } from '../../lib/deviceTypes';
import { INTEGRATION_AREAS } from '../../lib/integrations';
import { devicesBelow, mergeById, mergeDevices, mergeScenes } from '../../lib/discovery';
import type { AppConfig, Device, DeviceType } from '../../lib/types';
import { Modal } from '../../components/ui';
import { Switch, toggleItem } from './shared';
import { useMounted } from '../hooks';
import { t } from '../../lib/i18n';

/** Folders shown before the list is narrowed down with the search field. */
const FOLDER_LIMIT = 200;

/** Selection of the filter step (lists of ids per kind). */
type Selection = Required<DiscoveryScope>;
const NO_SELECTION: Selection = { folders: [], rooms: [], functions: [] };

/** Filter step: object folders (searchable list), rooms and functions (chips). */
function ScopePicker({
  scopes,
  selection,
  setSelection,
  devices,
}: {
  scopes: DiscoveryScopes;
  selection: Selection;
  setSelection: (s: Selection) => void;
  devices: Device[];
}) {
  const [q, setQ] = useState('');
  const folders = useMemo(() => {
    const needle = q.trim().toLowerCase();
    const hits = needle ? scopes.folders.filter((f) => `${f.id} ${f.name}`.toLowerCase().includes(needle)) : scopes.folders;
    return hits.slice(0, FOLDER_LIMIT);
  }, [q, scopes.folders]);
  const toggle = (kind: keyof Selection, id: string) => setSelection({ ...selection, [kind]: toggleItem(selection[kind], id) });

  const chips = (kind: 'rooms' | 'functions', list: ScopeOption[], title: string) =>
    list.length > 0 && (
      <div>
        <p className="text-sm font-medium mb-1.5">{title}</p>
        <div className="flex flex-wrap gap-2">
          {list.map((o) => (
            <button key={o.id} className={`chip ${selection[kind].includes(o.id) ? 'on' : ''}`} onClick={() => toggle(kind, o.id)}>
              {o.name} <span className="text-muted">({o.count})</span>
            </button>
          ))}
        </div>
      </div>
    );

  return (
    <div className="flex flex-col gap-4">
      <p className="text-sm text-muted">{t('settings.devices.discoveryScopeHint')}</p>
      {scopes.folders.length > 0 && (
        <div>
          <p className="text-sm font-medium mb-1.5">{t('settings.devices.discoveryScopeFolders')}</p>
          <input
            className="field mb-2"
            placeholder={t('settings.devices.discoveryScopeSearchFolders')}
            value={q}
            onChange={(e) => setQ(e.target.value)}
          />
          <div className="glass max-h-56 overflow-auto divide-y divide-[var(--line)]">
            {folders.map((f) => {
              const configured = devicesBelow(devices, f.id);
              return (
                <label
                  key={f.id}
                  className={`flex items-center gap-2 px-3 py-1.5 text-sm cursor-pointer ${f.id.split('.').length > 2 ? 'pl-8' : ''}`}
                >
                  <input type="checkbox" checked={selection.folders.includes(f.id)} onChange={() => toggle('folders', f.id)} />
                  <span className="font-mono truncate">{f.id}</span>
                  {f.name && <span className="text-muted truncate">{f.name}</span>}
                  <span className="ml-auto flex-none text-xs text-muted">
                    {configured > 0 && (
                      <span className="text-emerald-400 mr-2">{t('settings.devices.discoveryScopeConfigured', { count: configured })}</span>
                    )}
                    {t('settings.devices.discoveryScopeDatapoints', { count: f.count })}
                  </span>
                </label>
              );
            })}
            {folders.length === 0 && <p className="px-3 py-2 text-sm text-muted">{t('settings.devices.discoveryScopeNoFolders')}</p>}
          </div>
        </div>
      )}
      {chips('rooms', scopes.rooms, t('settings.devices.discoveryScopeRooms'))}
      {chips('functions', scopes.functions, t('settings.devices.discoveryScopeFunctions'))}
    </div>
  );
}

/** Lets the user limit the discovery, shows what it found and applies it to the draft (not saved yet). */
export function DiscoveryDialog({ draft, setDraft, onClose }: { draft: AppConfig; setDraft: (c: AppConfig) => void; onClose: () => void }) {
  const toast = useStore((s) => s.toast);
  const [scopes, setScopes] = useState<DiscoveryScopes | null>(null);
  const [scopeError, setScopeError] = useState<string | null>(null);
  const [selection, setSelection] = useState<Selection>(NO_SELECTION);
  const [running, setRunning] = useState(false);
  const [found, setFound] = useState<Discovery | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [replace, setReplace] = useState(false);
  const mounted = useMounted();
  const scoped = selection.folders.length + selection.rooms.length + selection.functions.length > 0;

  // loading the object list can take a while; ignore answers that arrive after the dialog was closed
  useEffect(() => {
    api
      .discoveryScopes()
      .then((s) => mounted() && setScopes(s))
      .catch((e: Error) => mounted() && setScopeError(e.message));
  }, [mounted]);

  const run = () => {
    setRunning(true);
    setError(null);
    setReplace(false);
    api
      .discover(scoped ? selection : undefined)
      .then((d) => mounted() && setFound(d))
      .catch((e: Error) => mounted() && setError(e.message))
      .finally(() => mounted() && setRunning(false));
  };

  const apply = () => {
    if (!found) return;
    // devices set up before keep their settings; the discovery only adds what is new
    const merged = replace ? { devices: found.devices, skipped: 0 } : mergeDevices(draft.devices, found.devices);
    setDraft({
      ...draft,
      rooms: replace ? found.rooms : mergeById(draft.rooms, found.rooms),
      devices: merged.devices,
      scenes: replace ? found.scenes : mergeScenes(draft.scenes, found.scenes),
      energy: found.energy ?? draft.energy,
      // weather datapoints mapped by hand win over discovered ones
      weather: found.weather ? { ...draft.weather, states: { ...found.weather.states, ...draft.weather.states } } : draft.weather,
    });
    toast(
      merged.skipped
        ? t('settings.devices.discoveredDevicesImportedSkipped', { count: merged.skipped })
        : t('settings.devices.discoveredDevicesImportedSaveNow'),
      'success',
    );
    onClose();
  };

  // number of found devices per type
  const types = found
    ? Object.entries(found.devices.reduce<Record<string, number>>((a, d) => ({ ...a, [d.type]: (a[d.type] ?? 0) + 1 }), {}))
    : [];

  return (
    <Modal open onClose={onClose} title={t('settings.devices.automaticDiscovery')}>
      {error && <p className="text-rose-400 text-sm mb-3">{error}</p>}
      {running && <p className="text-muted text-sm">{t('settings.devices.searchingTheDataSourceThis')}</p>}
      {!running && !found && (
        <div className="flex flex-col gap-4">
          {scopeError && <p className="text-rose-400 text-sm">{scopeError}</p>}
          {!scopes && !scopeError && <p className="text-muted text-sm">{t('settings.devices.discoveryScopeLoading')}</p>}
          {scopes && <ScopePicker scopes={scopes} selection={selection} setSelection={setSelection} devices={draft.devices} />}
          <div className="flex justify-end gap-2">
            <button className="btn" onClick={onClose}>
              {t('common.cancel')}
            </button>
            <button className="btn primary" onClick={run}>
              <ScanSearch size={15} />{' '}
              {scoped ? t('settings.devices.discoveryScopeRunSelected') : t('settings.devices.discoveryScopeRunAll')}
            </button>
          </div>
        </div>
      )}
      {!running && found && (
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
          {/* a partial discovery only adds – replacing would drop everything outside the selection */}
          {!scoped && (
            <Switch label={t('settings.devices.replaceExistingConfigurationOtherwiseEntries')} checked={replace} onChange={setReplace} />
          )}
          <p className="text-xs text-muted">{t('settings.devices.suggestionsTakeEffectAfterSaving')}</p>
          <div className="flex justify-end gap-2">
            <button className="btn mr-auto" onClick={() => setFound(null)}>
              <ArrowLeft size={15} /> {t('settings.devices.discoveryScopeBack')}
            </button>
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
