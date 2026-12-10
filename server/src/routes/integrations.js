/**
 * Integration routes: which ioBroker adapters the app can take devices from automatically, whether they are
 * installed and running, and how many configured devices they feed (shown in Settings → Help and in the
 * discovery dialog, see integrations/index.js).
 */
import { jsonRoute } from './respond.js';

/**
 * @param {import('express').Express} app
 * @param {import('./index.js').ApiDeps} deps
 */
export function registerIntegrationRoutes(app, { store, getSource, integrations }) {
  if (!integrations) {
    return;
  }
  app.get(
    '/api/integrations',
    jsonRoute(() => integrations.status({ source: getSource(), config: store.effective, demo: store.isDemo }), 500),
  );
}
