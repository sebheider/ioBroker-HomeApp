/**
 * Internet weather for the dashboard.
 *
 * - Forecast: Open-Meteo (https://open-meteo.com, free, no API key): current conditions, hourly values,
 *   daily values incl. sunrise / sunset / UV index, and a 15-minute precipitation nowcast.
 * - Place search: Open-Meteo geocoding (place name or postcode -> coordinates), in the user's language.
 * - Rain radar: only the frame index of RainViewer is fetched here; the browser loads the tiles itself.
 *
 * routes/weather.js serves all three (or {@link demoForecast} in demo mode without a location), the
 * ventilation advice (ventilation.js, via app/context.js) uses the current outdoor values, and the
 * configuration cleans its `weather` section with {@link sanitizeWeather}.
 *
 * Results are cached (the dashboard polls often, the forecast only changes every few minutes). If the
 * internet is unreachable the last result is served with `stale: true` and the localized `error`.
 * Times are Unix seconds; `timezone` is the IANA name of the location so the browser can format them correctly.
 */
import { LocalizedError, errorText, getServerLocale } from './i18n/index.js';
import { finiteOrNull, round } from './util/number.js';

const FORECAST_URL = 'https://api.open-meteo.com/v1/forecast';
const GEOCODE_URL = 'https://geocoding-api.open-meteo.com/v1/search';
const RADAR_URL = 'https://api.rainviewer.com/public/weather-maps.json';

const FORECAST_TTL_MS = 10 * 60 * 1000;
const RADAR_TTL_MS = 2 * 60 * 1000;
const REQUEST_TIMEOUT_MS = 10000;
/** Place search: shortest query and number of results. */
const MIN_QUERY_LENGTH = 2;
const GEOCODE_RESULTS = 6;

/** Open-Meteo variables of the forecast request. */
const CURRENT_FIELDS = [
  'temperature_2m',
  'apparent_temperature',
  'relative_humidity_2m',
  'precipitation',
  'weather_code',
  'cloud_cover',
  'pressure_msl',
  'wind_speed_10m',
  'wind_direction_10m',
  'wind_gusts_10m',
  'is_day',
  'uv_index',
].join(',');
const HOURLY_FIELDS = ['temperature_2m', 'precipitation_probability', 'precipitation', 'weather_code', 'uv_index', 'is_day'].join(',');
const DAILY_FIELDS = [
  'weather_code',
  'temperature_2m_max',
  'temperature_2m_min',
  'sunrise',
  'sunset',
  'daylight_duration',
  'uv_index_max',
  'precipitation_sum',
  'precipitation_probability_max',
  'wind_speed_10m_max',
].join(',');

/**
 * Rounded number or null (missing values stay missing).
 *
 * @param {unknown} v value of the API
 * @param {number} [digits] decimal places (default: 1)
 */
const rnd = (v, digits = 1) => (finiteOrNull(v) === null ? null : round(v, digits));

/**
 * Converts the column-oriented Open-Meteo response into the row objects used by the app.
 *
 * @param {object} raw answer of the forecast API
 * @param {number} [now] time of the request (ms), sent as `fetchedAt`
 * @returns {object} `{ fetchedAt, timezone, elevation, current, hourly[], daily[], nowcast[] }`
 */
export function normalizeForecast(raw, now = Date.now()) {
  const c = raw.current ?? {};
  const rows = (block, map) => (block?.time ?? []).map((t, i) => map(t, i, block));
  return {
    fetchedAt: now,
    timezone: raw.timezone,
    elevation: finiteOrNull(raw.elevation),
    current: {
      time: c.time,
      temp: rnd(c.temperature_2m),
      feelsLike: rnd(c.apparent_temperature),
      humidity: finiteOrNull(c.relative_humidity_2m),
      pressure: rnd(c.pressure_msl),
      wind: rnd(c.wind_speed_10m),
      gust: rnd(c.wind_gusts_10m),
      windDir: finiteOrNull(c.wind_direction_10m),
      precip: rnd(c.precipitation),
      cloud: finiteOrNull(c.cloud_cover),
      code: finiteOrNull(c.weather_code),
      isDay: c.is_day === 1,
      uv: rnd(c.uv_index),
    },
    hourly: rows(raw.hourly, (t, i, h) => ({
      t,
      temp: rnd(h.temperature_2m?.[i]),
      pop: finiteOrNull(h.precipitation_probability?.[i]),
      precip: rnd(h.precipitation?.[i]),
      code: finiteOrNull(h.weather_code?.[i]),
      uv: rnd(h.uv_index?.[i]),
      isDay: h.is_day?.[i] === 1,
    })),
    daily: rows(raw.daily, (t, i, d) => ({
      t,
      code: finiteOrNull(d.weather_code?.[i]),
      tMax: rnd(d.temperature_2m_max?.[i]),
      tMin: rnd(d.temperature_2m_min?.[i]),
      sunrise: finiteOrNull(d.sunrise?.[i]),
      sunset: finiteOrNull(d.sunset?.[i]),
      daylight: finiteOrNull(d.daylight_duration?.[i]),
      uvMax: rnd(d.uv_index_max?.[i]),
      precip: rnd(d.precipitation_sum?.[i]),
      pop: finiteOrNull(d.precipitation_probability_max?.[i]),
      wind: rnd(d.wind_speed_10m_max?.[i]),
    })),
    // precipitation per 15 minutes (mm); empty outside of regions with a nowcast model
    nowcast: rows(raw.minutely_15, (t, i, m) => ({ t, precip: rnd(m.precipitation?.[i], 2) })).filter((x) => x.precip !== null),
  };
}

/* ------------------------------------------------------------------ demo forecast */

const HOUR_S = 3600;
const DAY_S = 24 * HOUR_S;
const QUARTER_HOUR_S = 15 * 60;
/** Demo: hourly values from 6 hours ago, 4 days, 12 quarter hours of nowcast (like the real request). */
const DEMO_PAST_HOURS = 6;
const DEMO_HOURS = 96;
const DEMO_NOWCAST_STEPS = 12;
/** Demo: daily values of the four days (sunrise 07:25, sunset 17:05). */
const DEMO_DAYS = [
  { code: 2, tMax: 12, tMin: 5, uvMax: 3.6, precip: 0, pop: 10, wind: 18 },
  { code: 3, tMax: 11, tMin: 4, uvMax: 2.8, precip: 0.4, pop: 30, wind: 22 },
  { code: 61, tMax: 9, tMin: 4, uvMax: 1.4, precip: 5.2, pop: 85, wind: 31 },
  { code: 1, tMax: 13, tMin: 3, uvMax: 3.9, precip: 0, pop: 5, wind: 14 },
];
const DEMO_SUNRISE_S = 7 * HOUR_S + 25 * 60;
const DEMO_SUNSET_S = 17 * HOUR_S + 5 * 60;
const DEMO_DAYLIGHT_S = 9.7 * HOUR_S;
/** Demo: current conditions apart from time, day / night and UV. */
const DEMO_CURRENT = {
  temp: 9.8,
  feelsLike: 7.9,
  humidity: 71,
  pressure: 1016,
  wind: 14,
  gust: 26,
  windDir: 230,
  precip: 0,
  cloud: 55,
  code: 2,
};

/**
 * One hour of the demo forecast: a daily temperature curve, the sun between about 7:00 and 18:00 (CET) and a
 * shower every 23 hours.
 *
 * @param {number} t start of the hour (Unix seconds)
 * @param {number} i index of the hour (varies the values)
 */
function demoHour(t, i) {
  const hour = ((t % DAY_S) / HOUR_S + 1) % 24; // local hour in CET
  const sun = Math.max(0, Math.sin(((hour - 7) / 11) * Math.PI));
  const raining = i % 23 > 19;
  return {
    t,
    temp: rnd(7 + 6 * Math.sin(((hour - 9) / 24) * 2 * Math.PI) + Math.sin(i / 9)),
    pop: Math.round(Math.max(0, 40 * Math.sin(i / 7) + 20)),
    precip: raining ? 0.6 : 0,
    code: raining ? 61 : sun > 0.4 ? 1 : 3,
    uv: rnd(4.2 * sun ** 1.5),
    isDay: sun > 0,
  };
}

/**
 * Synthetic forecast for the demo mode (no internet needed), shaped like {@link normalizeForecast}.
 *
 * @param {number} [now] current time in ms
 * @returns {object} the forecast with `demo: true`
 */
export function demoForecast(now = Date.now()) {
  const nowS = Math.floor(now / 1000);
  const hourStart = Math.floor(nowS / HOUR_S) * HOUR_S;
  const midnight = Math.floor(nowS / DAY_S) * DAY_S - HOUR_S; // roughly local midnight (CET)
  const quarterStart = Math.floor(nowS / QUARTER_HOUR_S) * QUARTER_HOUR_S;
  const hourly = Array.from({ length: DEMO_HOURS }, (_, i) => demoHour(hourStart + (i - DEMO_PAST_HOURS) * HOUR_S, i));
  const daily = DEMO_DAYS.map((day, i) => {
    const t = midnight + i * DAY_S;
    const { code, tMax, tMin, uvMax, precip, pop, wind } = day;
    return {
      t,
      code,
      tMax,
      tMin,
      sunrise: t + DEMO_SUNRISE_S,
      sunset: t + DEMO_SUNSET_S,
      daylight: DEMO_DAYLIGHT_S,
      uvMax,
      precip,
      pop,
      wind,
    };
  });
  const thisHour = hourly.find((h) => h.t === hourStart);
  // a short shower between 75 and 120 minutes from now
  const nowcast = Array.from({ length: DEMO_NOWCAST_STEPS }, (_, i) => ({
    t: quarterStart + i * QUARTER_HOUR_S,
    precip: i >= 5 && i <= 8 ? rnd(0.15 * (i - 4), 2) : 0,
  }));
  return {
    fetchedAt: now,
    demo: true,
    timezone: 'Europe/Berlin',
    elevation: 0,
    current: { time: quarterStart, ...DEMO_CURRENT, isDay: thisHour?.isDay ?? true, uv: thisHour?.uv ?? 0 },
    hourly,
    daily,
    nowcast,
  };
}

/* ------------------------------------------------------------------ configuration */

/**
 * Sanitizes coordinates from the configuration.
 *
 * @param {unknown} lat
 * @param {unknown} lon
 * @returns {{lat: number, lon: number}|null} null when they are not usable
 */
export function validCoords(lat, lon) {
  if (lat === null || lon === null || lat === '' || lon === '') {
    return null;
  }
  const a = Number(lat);
  const o = Number(lon);
  if (!Number.isFinite(a) || !Number.isFinite(o) || Math.abs(a) > 90 || Math.abs(o) > 180) {
    return null;
  }
  return { lat: a, lon: o };
}

/** Local weather station datapoints that can be mapped (key -> label is in the client). */
export const WEATHER_STATE_KEYS = [
  'temperature',
  'feelsLike',
  'dewPoint',
  'humidity',
  'pressure',
  'windSpeed',
  'windGust',
  'windDir',
  'rainToday',
  'rainLastHour',
  'lux',
];
const MAX_NAME_LENGTH = 80;

/**
 * Cleans the weather section of the configuration (coordinates, units, only known datapoint keys).
 *
 * @param {object} [w]
 * @returns {object}
 */
export function sanitizeWeather(w = {}) {
  const c = validCoords(w.latitude, w.longitude);
  const states = {};
  for (const key of WEATHER_STATE_KEYS) {
    if (typeof w.states?.[key] === 'string' && w.states[key].trim()) {
      states[key] = w.states[key].trim();
    }
  }
  return {
    enabled: w.enabled !== false,
    name: String(w.name ?? '').slice(0, MAX_NAME_LENGTH),
    latitude: c ? c.lat : null,
    longitude: c ? c.lon : null,
    radar: w.radar !== false,
    windUnit: w.windUnit === 'ms' ? 'ms' : 'kmh',
    states,
  };
}

/* ------------------------------------------------------------------ service */

/** Client for the internet weather services with caching (see the file comment). */
export class WeatherService {
  /** @param {typeof fetch} [fetchImpl] injectable for tests */
  constructor(fetchImpl = (...args) => fetch(...args)) {
    this.fetch = fetchImpl;
    /** Key -> { at, value } of the last successful request. */
    this.cache = new Map();
    /** Key -> request in flight (shared by concurrent callers). */
    this.pending = new Map();
  }

  /**
   * Cached request with in-flight de-duplication and stale fallback.
   *
   * @param {string} key cache key
   * @param {number} ttl lifetime of a result in ms
   * @param {() => Promise<object>} load performs the request
   * @returns {Promise<object>} the fresh result, or the last one with `stale: true` and `error` when the
   *   request failed
   * @throws {Error} when the request failed and nothing is cached
   */
  async cached(key, ttl, load) {
    const hit = this.cache.get(key);
    if (hit && Date.now() - hit.at < ttl) {
      return hit.value;
    }
    if (this.pending.has(key)) {
      return this.pending.get(key);
    }
    const request = load()
      .then((value) => {
        this.cache.set(key, { at: Date.now(), value });
        return value;
      })
      .catch((err) => {
        if (hit) {
          return { ...hit.value, stale: true, error: errorText(err) };
        }
        throw err;
      })
      .finally(() => this.pending.delete(key));
    this.pending.set(key, request);
    return request;
  }

  /**
   * GET request that expects JSON.
   *
   * @param {string} url address of the service including the query
   * @throws {LocalizedError} when the service answers with an error status
   */
  async json(url) {
    const res = await this.fetch(url, {
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      headers: { Accept: 'application/json', 'User-Agent': 'HomeApp' },
    });
    if (!res.ok) {
      throw new LocalizedError('weather.serviceError', { status: res.status });
    }
    return res.json();
  }

  /**
   * Forecast for a location (cached per ~1 km grid cell).
   *
   * @param {number} lat
   * @param {number} lon
   * @returns {Promise<object>} see {@link normalizeForecast}
   */
  forecast(lat, lon) {
    const key = `f:${lat.toFixed(2)},${lon.toFixed(2)}`;
    return this.cached(key, FORECAST_TTL_MS, async () => {
      const query = new URLSearchParams({
        latitude: lat.toFixed(4),
        longitude: lon.toFixed(4),
        current: CURRENT_FIELDS,
        hourly: HOURLY_FIELDS,
        daily: DAILY_FIELDS,
        minutely_15: 'precipitation',
        forecast_minutely_15: '16',
        past_minutely_15: '2',
        timezone: 'auto',
        timeformat: 'unixtime',
        forecast_days: '4',
        past_hours: '6',
      });
      return normalizeForecast(await this.json(`${FORECAST_URL}?${query}`));
    });
  }

  /**
   * Place search by name or postcode.
   *
   * @param {unknown} query search text; shorter than two characters gives no results
   * @param {string} [language] language of the place and country names (default: the server language)
   * @returns {Promise<{name: string, region: string, latitude: number, longitude: number, elevation: number|null}[]>}
   */
  async geocode(query, language = getServerLocale()) {
    const name = String(query ?? '').trim();
    if (name.length < MIN_QUERY_LENGTH) {
      return [];
    }
    const params = new URLSearchParams({ name, count: String(GEOCODE_RESULTS), language, format: 'json' });
    const data = await this.json(`${GEOCODE_URL}?${params}`);
    return (data.results ?? []).map((r) => ({
      name: r.name,
      region: [r.admin1, r.country].filter(Boolean).join(', '),
      latitude: rnd(r.latitude, 4),
      longitude: rnd(r.longitude, 4),
      elevation: finiteOrNull(r.elevation),
    }));
  }

  /**
   * Radar frame index: past frames (and nowcast frames if the provider has them), oldest first.
   *
   * @returns {Promise<{host: string, frames: {time: number, path: string}[], fetchedAt: number}>}
   */
  radar() {
    return this.cached('radar', RADAR_TTL_MS, async () => {
      const d = await this.json(RADAR_URL);
      const frames = [...(d.radar?.past ?? []), ...(d.radar?.nowcast ?? [])].map((f) => ({ time: f.time, path: f.path }));
      return { host: d.host, frames, fetchedAt: Date.now() };
    });
  }
}
