/**
 * MQTT weather station "WeatherMan" (adapter `mqtt`): outdoor sensors and the datapoint mapping for the
 * weather block of the dashboard. The topic names of the station are German (temperatur, feuchte_rel, …);
 * the sensor names are worded in the language of the discovery run.
 */
import { parentOf, slug } from './names.js';

/** Sensors of a station: topic, catalog key of the sensor name, sensor kind. */
const STATION_SENSORS = [
  ['temperatur', 'names.outdoorTemperature', 'temperature'],
  ['feuchte_rel', 'discovery.outdoorHumidity', 'humidity'],
  ['wind_mittel', 'names.wind', 'wind'],
  ['regen_mm_heute', 'discovery.rainToday', 'rain'],
  ['barometer', 'discovery.airPressure', 'pressure'],
  ['lux', 'discovery.outdoorBrightness', 'lux'],
];

/** Datapoint keys of the weather block -> topic of the station. */
const WEATHER_TOPICS = {
  temperature: 'temperatur',
  feelsLike: 'windchill',
  dewPoint: 'taupunkt',
  humidity: 'feuchte_rel',
  pressure: 'barometer',
  windSpeed: 'wind_mittel',
  windGust: 'wind_spitze',
  rainToday: 'regen_mm_heute',
  rainLastHour: 'regen_letzte_h',
  lux: 'lux',
};

/** WeatherMan-compatible MQTT topics, independent of instance and topic name. */
function stationBases(byId) {
  const candidates = [...byId.keys()].filter((id) => /^mqtt\.\d+\..+\.temperatur$/.test(id) || /^mqtt\.\d+\.WeatherMan\.[^.]+$/.test(id)).map(parentOf);
  return [...new Set(candidates)]
    .filter((base) => /\.WeatherMan$/.test(base) || ['wind_mittel', 'wind_spitze', 'barometer', 'regen_mm_heute'].some((key) => byId.has(`${base}.${key}`)))
    .sort();
}

/**
 * Adds the sensors of every station (room "Weather").
 * @param {import('../discovery.js').DiscoveryContext} ctx
 */
export function discoverWeatherStation({ byId, rooms, add, t }) {
  for (const base of stationBases(byId)) {
    for (const [key, name, kind] of STATION_SENSORS) {
      const state = byId.get(`${base}.${key}`);
      if (!state) continue;
      // the default topic keeps the short ids of earlier versions
      const id = base === 'mqtt.0.WeatherMan' ? `weather_${key}` : `weather_${slug(base)}_${key}`;
      add({ id, type: 'sensor', name: t(name), states: { value: state.id }, options: { kind } }, rooms.named('discovery.roomWeather'));
    }
  }
}

/**
 * Datapoints of the first station for the weather block of the dashboard.
 * @param {{byId: Map<string, object>}} ctx
 * @returns {Record<string, string>} datapoint key -> id
 */
export function weatherStationStates({ byId }) {
  const base = stationBases(byId)[0];
  const states = {};
  if (!base) return states;
  for (const [key, topic] of Object.entries(WEATHER_TOPICS)) {
    const state = byId.get(`${base}.${topic}`);
    if (state) states[key] = state.id;
  }
  return states;
}
