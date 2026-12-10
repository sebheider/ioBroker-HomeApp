/**
 * Weather routes: internet forecast for the configured location, place search and rain radar index
 * (see weather.js). In demo mode without a location the synthetic demo forecast is served.
 *
 *   GET /api/weather          `{ configured: false }` without a location, otherwise `{ configured: true, ...forecast }`
 *   GET /api/weather/geocode  ?q=<place or postcode> -> matching places, named in the language of the request
 *   GET /api/weather/radar    frame index of the rain radar
 *
 * A failing upstream service answers 502 with a localized error naming the service.
 */
import { LocalizedError, errorText } from '../i18n/index.js';
import { jsonRoute } from './respond.js';

/** HTTP status of a failed upstream service. */
const BAD_GATEWAY = 502;

/**
 * Runs an upstream request; a failure is reported with the name of the service that failed.
 *
 * @template T
 * @param {() => Promise<T>} request
 * @param {string} key catalog key of the error text, with an `{error}` placeholder
 * @returns {Promise<T>}
 * @throws {LocalizedError} with status 502 when the request fails
 */
async function upstream(request, key) {
  try {
    return await request();
  } catch (err) {
    throw new LocalizedError(key, { error: errorText(err) }, { cause: err, status: BAD_GATEWAY });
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
      if (!pos) {
        return store.isDemo ? { configured: true, ...demoForecast() } : { configured: false };
      }
      const forecast = await upstream(() => weather.forecast(pos.lat, pos.lon), 'weather.forecastUnreachable');
      return { configured: true, ...forecast };
    }),
  );

  app.get(
    '/api/weather/geocode',
    jsonRoute((req) => upstream(() => weather.geocode(req.query.q, req.locale), 'weather.placeSearchUnreachable')),
  );

  app.get(
    '/api/weather/radar',
    jsonRoute(() => upstream(() => weather.radar(), 'weather.rainRadarUnreachable')),
  );
}
