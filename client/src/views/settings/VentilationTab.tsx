/**
 * Settings tab "Lüftung": thresholds of the ventilation advice, outdoor datapoints and the rooms
 * (humidity / CO₂ / temperature / window per room). Without rooms of its own the server uses every
 * room with a humidity or CO₂ sensor.
 */
import { Plus, Wand2 } from 'lucide-react';
import { autoRooms } from '../../lib/ventilation';
import { useStore } from '../../lib/store';
import type { VentilationConfig, VentilationRoom } from '../../lib/types';
import { StatePicker } from '../../components/Pickers';
import { Toggle } from '../../components/ui';
import { Card, DeleteButton, Field, NumInput, Switch, dimUnless, patchById, uid, type TabProps } from './shared';
import { t } from '../../lib/i18n';

const DEFAULT_VENTILATION: VentilationConfig = {
  enabled: false,
  outdoor: { temperature: '', humidity: '' },
  rooms: [],
  humidityMax: 60,
  minDifference: 1,
  co2Max: 1000,
  co2Warn: 1400,
  cooling: false,
  coolAbove: 25,
  coolDifference: 3,
  closeHints: true,
  severity: 'info',
};

/** Datapoints of a ventilation room (labels are catalog keys). */
const POINTS: { key: keyof Pick<VentilationRoom, 'humidity' | 'co2' | 'temperature' | 'window'>; label: string }[] = [
  { key: 'humidity', label: 'settings.ventilation.humidityPercent' },
  { key: 'temperature', label: 'settings.ventilation.temperatureForAbsoluteHumidity' },
  { key: 'co2', label: 'settings.ventilation.coPpm' },
  { key: 'window', label: 'settings.ventilation.windowContactOptional' },
];

/** Tab "Lüftung": airing recommendation from humidity, CO₂ and outside air – thresholds and rooms. */
export function VentilationTab({ draft, setDraft }: TabProps) {
  const v = { ...DEFAULT_VENTILATION, ...draft.ventilation };
  const set = (p: Partial<VentilationConfig>) => setDraft({ ...draft, ventilation: { ...v, ...p } });
  const toast = useStore((s) => s.toast);
  const auto = autoRooms(draft.rooms, draft.devices);
  const roomName = new Map(draft.rooms.map((r) => [r.id, r.name]));
  const weatherStation = Boolean(draft.weather.states?.temperature && draft.weather.states?.humidity);

  const adopt = () => {
    if (!auto.length) return toast(t('settings.ventilation.noRoomsWithAHumidity'), 'error');
    set({ rooms: auto });
    toast(t('settings.ventilation.importedCountRoomsAdjustAnd', { count: auto.length }), 'success');
  };
  const add = () =>
    set({
      rooms: [
        ...v.rooms,
        {
          id: uid(
            'raum',
            v.rooms.map((r) => r.id),
          ),
          room: '',
          name: '',
          temperature: '',
          humidity: '',
          co2: '',
          window: '',
        },
      ],
    });
  const patch = (id: string, p: Partial<VentilationRoom>) => set({ rooms: patchById(v.rooms, id, p) });

  return (
    <>
      <Card
        title={t('settings.ventilation.ventilationAdvice')}
        right={<Toggle checked={v.enabled} onChange={(x) => set({ enabled: x })} label={t('settings.ventilation.ventilationAdvice')} />}
      >
        <p className="text-sm text-muted mb-4">{t('settings.ventilation.recommendsVentilatingARoomWhen')}</p>
        <div className={`grid sm:grid-cols-2 gap-x-6 gap-y-3 ${dimUnless(v.enabled)}`}>
          <Field label={t('settings.ventilation.humidityFrom')} hint={t('settings.ventilation.recommendAiringWhenIndoorRelative')}>
            <NumInput value={v.humidityMax} onChange={(x) => set({ humidityMax: x ?? 60 })} />
          </Field>
          <Field label={t('settings.ventilation.outdoorAirAtLeastThisMuch')} hint={t('settings.ventilation.outdoorAirMustContainAt')}>
            <NumInput value={v.minDifference} onChange={(x) => set({ minDifference: x ?? 1 })} />
          </Field>
          <Field label={t('settings.ventilation.coFromPpm')} hint={t('settings.ventilation.recommendAiringGuideline1000Ppm')}>
            <NumInput value={v.co2Max} onChange={(x) => set({ co2Max: x ?? 1000 })} />
          </Field>
          <Field label={t('settings.ventilation.urgentAiringFromPpmCo')} hint={t('settings.ventilation.thenShowAProminentAlert')}>
            <NumInput value={v.co2Warn} onChange={(x) => set({ co2Warn: x ?? 1400 })} />
          </Field>
          <Field label={t('common.display')}>
            <select
              className="field"
              value={v.severity}
              onChange={(e) => set({ severity: e.target.value as VentilationConfig['severity'] })}
            >
              <option value="info">{t('common.onlyInNotifications')}</option>
              <option value="warning">{t('common.bannerNotificationProminent')}</option>
            </select>
          </Field>
          <div className="self-end">
            <Switch
              label={t('settings.ventilation.closeWindowsWhenOutdoorAir')}
              checked={v.closeHints}
              onChange={(x) => set({ closeHints: x })}
            />
          </div>
          <div className="sm:col-span-2">
            <Switch label={t('settings.ventilation.airOutTheRoomTo')} checked={v.cooling} onChange={(x) => set({ cooling: x })} />
          </div>
          <div className={`contents ${v.cooling ? '' : '[&>*]:opacity-50'}`}>
            <Field label={t('settings.ventilation.roomWarmerThanC')}>
              <NumInput value={v.coolAbove} onChange={(x) => set({ coolAbove: x ?? 25 })} />
            </Field>
            <Field label={t('settings.ventilation.outdoorAirAtLeastThis')}>
              <NumInput value={v.coolDifference} onChange={(x) => set({ coolDifference: x ?? 3 })} />
            </Field>
          </div>
        </div>
      </Card>

      <Card title={t('settings.ventilation.outdoorAir')}>
        <div className={`grid sm:grid-cols-2 gap-4 ${dimUnless(v.enabled)}`}>
          <p className="text-xs text-muted sm:col-span-2">
            {t('settings.ventilation.leaveBlank')}{' '}
            {weatherStation
              ? t('settings.ventilation.readingsFromTheConfiguredWeather')
              : t('settings.ventilation.weatherStationReadingsIfConfigured')}
            .
          </p>
          <Field label={t('common.outdoorTemperature')}>
            <StatePicker value={v.outdoor.temperature} onChange={(x) => set({ outdoor: { ...v.outdoor, temperature: x } })} />
          </Field>
          <Field label={t('settings.ventilation.outdoorHumidity')}>
            <StatePicker value={v.outdoor.humidity} onChange={(x) => set({ outdoor: { ...v.outdoor, humidity: x } })} />
          </Field>
        </div>
      </Card>

      <Card
        title={t('common.rooms')}
        right={
          <div className="flex gap-2">
            <button className="btn !py-1 !text-xs" onClick={adopt}>
              <Wand2 size={13} /> {t('settings.ventilation.importFromDevices')}
            </button>
            <button className="btn !py-1 !text-xs" onClick={add}>
              <Plus size={13} /> {t('common.room')}
            </button>
          </div>
        }
      >
        <div className={dimUnless(v.enabled)}>
          <p className="text-xs text-muted mb-3">{t('settings.ventilation.wallDisplaysWithACo')}</p>
          {v.rooms.length === 0 ? (
            <div className="text-sm">
              <p className="text-muted mb-2">{t('settings.ventilation.automaticAllRoomsWithA')}</p>
              {auto.length === 0 ? (
                <p className="text-amber-400 text-xs">{t('settings.ventilation.noMatchingSensorsConfigured')}</p>
              ) : (
                <ul className="text-xs grid gap-1">
                  {auto.map((r) => (
                    <li key={r.id}>
                      <b>{roomName.get(r.room) ?? r.room}</b>{' '}
                      <span className="text-muted">
                        –{' '}
                        {[
                          r.humidity && t('settings.ventilation.humidity'),
                          r.temperature && t('common.temperature'),
                          r.co2 && t('common.co'),
                          r.window && t('common.window'),
                        ]
                          .filter(Boolean)
                          .join(', ')}
                      </span>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          ) : (
            <ul className="grid gap-4">
              {v.rooms.map((r) => (
                <li key={r.id} className="rounded-xl border border-line p-3">
                  <div className="grid sm:grid-cols-[1fr_1fr_auto] gap-3 items-end mb-3">
                    <Field label={t('common.room')}>
                      <select className="field" value={r.room} onChange={(e) => patch(r.id, { room: e.target.value })}>
                        <option value="">{t('settings.ventilation.noRoom')}</option>
                        {draft.rooms.map((x) => (
                          <option key={x.id} value={x.id}>
                            {x.name}
                          </option>
                        ))}
                      </select>
                    </Field>
                    <Field label={t('settings.ventilation.displayNameOptional')}>
                      <input
                        className="field"
                        value={r.name}
                        maxLength={60}
                        placeholder={roomName.get(r.room) ?? ''}
                        onChange={(e) => patch(r.id, { name: e.target.value })}
                      />
                    </Field>
                    <DeleteButton onClick={() => set({ rooms: v.rooms.filter((x) => x.id !== r.id) })} />
                  </div>
                  <div className="grid sm:grid-cols-2 gap-3">
                    {POINTS.map((p) => (
                      <Field key={p.key} label={p.label}>
                        <StatePicker value={r[p.key]} onChange={(x) => patch(r.id, { [p.key]: x })} />
                      </Field>
                    ))}
                  </div>
                  {!r.humidity && !r.co2 && (
                    <p className="text-xs text-amber-400 mt-2">{t('settings.ventilation.roomsWithoutAHumidityOr')}</p>
                  )}
                </li>
              ))}
            </ul>
          )}
        </div>
      </Card>
    </>
  );
}
