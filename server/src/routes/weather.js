/**
 * Weather routes: internet forecast for the configured location, place search and rain radar index.
 */
import { LocalizedError, errorText } from '../i18n/index.js';
import { jsonRoute } from './respond.js';

/**
 * Runs an upstream request; a failure is reported with the name of the service that failed.
 * @param {() => Promise<unknown>} request
 * @param {string} key German source text with an `{error}` placeholder
 */
async function upstream(request, key) {
  try {
    return await request();
  } catch (err) {
    throw new LocalizedError(key, { error: errorText(err) }, { cause: err, status: 502 });
  }
}

/**
 * @param {import('express').Express} app
 * @param {import('./index.js').ApiDeps} deps
 */
export function registerWeatherRoutes(app, { store, weather, validCoords, demoForecast }) {
  app.get(
    '/api/weather',
    jsonRoute(async () => {
      const w = store.effective.weather;
      const pos = validCoords(w?.latitude, w?.longitude);
      if (!pos) return store.isDemo ? { configured: true, ...demoForecast() } : { configured: false };
      return { configured: true, ...(await upstream(() => weather.forecast(pos.lat, pos.lon), 'weather.forecastUnreachable')) };
    }),
  );

  app.get('/api/weather/geocode', jsonRoute((req) => upstream(() => weather.geocode(req.query.q), 'weather.placeSearchUnreachable')));

  app.get('/api/weather/radar', jsonRoute(() => upstream(() => weather.radar(), 'weather.rainRadarUnreachable')));
}
