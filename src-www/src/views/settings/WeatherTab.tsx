/** Settings tab "Wetter": location (search by name / postcode or coordinates), radar, and the local weather station. */
import { useState } from 'react';
import { MapPin, ScanSearch, Search } from 'lucide-react';
import { api, type GeoHit } from '../../lib/api';
import { useStore } from '../../lib/store';
import { WEATHER_FIELDS } from '../../lib/weatherFields';
import { StatePicker } from '../../components/Pickers';
import { DataSourceNote } from '../../components/DataSource';
import { Toggle } from '../../components/ui';
import { Card, Field, NumInput, Switch, dimUnless, sectionSetter, type TabProps, useBusyAction } from './shared';
import { t } from '../../lib/i18n';

/** Location search, coordinates, radar switch and the datapoint mapping of a local weather station. */
export function WeatherTab({ draft, setDraft }: TabProps) {
  const w = draft.weather;
  const toast = useStore((s) => s.toast);
  const set = sectionSetter(draft, setDraft, 'weather');
  const [query, setQuery] = useState('');
  const [hits, setHits] = useState<GeoHit[] | null>(null);
  const [searching, runSearch] = useBusyAction();
  const [detecting, runDetect] = useBusyAction();

  const search = async () => {
    if (query.trim().length < 2) return;
    await runSearch(async () => setHits(await api.geocode(query)));
  };

  /** Runs the discovery and takes over only the weather station datapoints. */
  const detect = () =>
    runDetect(async () => {
      const found = await api.discover();
      if (!found.weather) toast(t('settings.weather.noWeatherStationDetectedIn'), 'error');
      else {
        set({ states: { ...w.states, ...found.weather.states } });
        toast(t('settings.weather.assignedCountWeatherStationDatapoints', { count: Object.keys(found.weather.states).length }), 'success');
      }
    });

  const pickLocation = (h: GeoHit) => {
    set({ name: h.name, latitude: h.latitude, longitude: h.longitude });
    setHits(null);
    setQuery('');
  };

  const located = w.latitude != null && w.longitude != null;
  return (
    <>
      <Card
        title={t('settings.weather.weatherOnTheOverview')}
        right={<Toggle checked={w.enabled} onChange={(v) => set({ enabled: v })} label={t('settings.weather.showWeather')} />}
      >
        <div className={dimUnless(w.enabled)}>
          <Field label={t('settings.weather.searchForALocation')} hint={t('settings.weather.placeNameOrPostalCode')}>
            <div className="flex gap-2">
              <input
                className="field flex-1"
                value={query}
                placeholder={t('settings.weather.eGHamburgOr20095')}
                onChange={(e) => setQuery(e.target.value)}
                onKeyDown={(e) => e.key === 'Enter' && search()}
              />
              <button className="btn" disabled={searching || query.trim().length < 2} onClick={search}>
                <Search size={15} /> {t('settings.weather.search')}
              </button>
            </div>
          </Field>
          {hits && (
            <div className="mt-2 flex flex-col gap-1.5">
              {hits.length === 0 && <p className="text-sm text-muted">{t('common.noResultsFound')}</p>}
              {hits.map((h) => (
                <button
                  key={`${h.latitude},${h.longitude}`}
                  className="text-left rounded-xl border border-line bg-white/5 hover:bg-white/10 px-3 py-2 flex items-center gap-3 transition-colors"
                  onClick={() => pickLocation(h)}
                >
                  <MapPin size={15} className="text-violet-300 shrink-0" />
                  <span className="font-medium">{h.name}</span>
                  <span className="text-xs text-muted truncate">{h.region}</span>
                  <span className="ml-auto text-xs text-muted tabular-nums">
                    {h.latitude.toFixed(2)}, {h.longitude.toFixed(2)}
                  </span>
                </button>
              ))}
            </div>
          )}
          <div className="grid sm:grid-cols-3 gap-4 mt-4">
            <Field label={t('settings.weather.locationDisplayName')}>
              <input className="field" value={w.name} onChange={(e) => set({ name: e.target.value })} />
            </Field>
            <Field label={t('settings.weather.latitude')} hint={t('settings.weather.eG535507')}>
              <NumInput value={w.latitude ?? undefined} onChange={(v) => set({ latitude: v ?? null })} />
            </Field>
            <Field label={t('settings.weather.longitude')} hint={t('settings.weather.eG99930')}>
              <NumInput value={w.longitude ?? undefined} onChange={(v) => set({ longitude: v ?? null })} />
            </Field>
          </div>
          {!located && <p className="text-xs text-amber-300 mt-2">{t('settings.weather.withoutALocationOnlyLocal')}</p>}
          <div className="mt-3">
            <Switch label={t('settings.weather.showRainRadarMapTiles')} checked={w.radar} onChange={(v) => set({ radar: v })} />
          </div>
        </div>
      </Card>

      <Card
        title={t('common.localWeatherStation')}
        right={
          <button className="btn !py-1.5 !text-xs" disabled={detecting} onClick={detect}>
            <ScanSearch size={14} /> {detecting ? t('settings.weather.searching') : t('settings.weather.discoverFromIobroker')}
          </button>
        }
      >
        <p className="text-xs text-muted mb-2">{t('settings.weather.measuredValuesTakePrecedenceOver')}</p>
        <DataSourceNote ids={Object.values(w.states)} className="mb-4" />
        <div className="grid sm:grid-cols-2 gap-4">
          {WEATHER_FIELDS.map((f) => (
            <Field key={f.key} label={`${t(f.label)}${f.unit ? ` (${f.unit})` : ''}`}>
              <StatePicker value={w.states[f.key] ?? ''} onChange={(id) => set({ states: { ...w.states, [f.key]: id } })} />
            </Field>
          ))}
          <Field label={t('settings.weather.windSensorUnits')}>
            <select className="field" value={w.windUnit} onChange={(e) => set({ windUnit: e.target.value as 'kmh' | 'ms' })}>
              <option value="kmh">{t('common.kmH')}</option>
              <option value="ms">{t('settings.weather.mSConvertedToKm')}</option>
            </select>
          </Field>
        </div>
      </Card>
    </>
  );
}
