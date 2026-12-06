/**
 * MQTT weather station "WeatherMan" (adapter `mqtt`): outdoor sensors and the datapoint mapping for the
 * weather block of the dashboard.
 */
import { parentOf, slug } from './names.js';

/** WeatherMan-compatible MQTT topics, independent of instance and topic name. */
function stationBases(byId) {
  return [...new Set([...byId.keys()].filter((id) => /^mqtt\.\d+\..+\.temperatur$/.test(id) || /^mqtt\.\d+\.WeatherMan\.[^.]+$/.test(id)).map(parentOf))]
    .filter((base) => /\.WeatherMan$/.test(base) || ['wind_mittel', 'wind_spitze', 'barometer', 'regen_mm_heute'].some((key) => byId.has(`${base}.${key}`)))
    .sort();
}

/** Adds the sensors of the station. */
export function discoverWeatherStation({ byId, rooms, add }) {
  const weather = [
    ['temperatur', 'Außentemperatur', 'temperature'],
    ['feuchte_rel', 'Luftfeuchte außen', 'humidity'],
    ['wind_mittel', 'Wind', 'wind'],
    ['regen_mm_heute', 'Regen heute', 'rain'],
    ['barometer', 'Luftdruck', 'pressure'],
    ['lux', 'Helligkeit außen', 'lux'],
  ];
  for (const base of stationBases(byId)) {
    for (const [key, name, kind] of weather) {
      const state = byId.get(`${base}.${key}`);
      if (state) add({
        id: base === 'mqtt.0.WeatherMan' ? `weather_${key}` : `weather_${slug(base)}_${key}`,
        type: 'sensor', name, states: { value: state.id }, options: { kind },
      }, rooms.key('Wetter', null));
    }
  }
}

/** Datapoints of the station for the weather block of the dashboard (datapoint key -> id). */
export function weatherStationStates({ byId }) {
  const base = stationBases(byId)[0];
  const wm = (name) => base && byId.get(`${base}.${name}`);
  // the same station feeds the weather block of the dashboard (datapoint key -> WeatherMan name)
  const weatherStates = {};
  for (const [key, name] of Object.entries({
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
  })) {
    if (wm(name)) weatherStates[key] = wm(name).id;
  }
  return weatherStates;
}
