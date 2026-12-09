/**
 * Camera routes: the camera list, single pictures (snapshots) and the MJPEG live streams of the Synology
 * Surveillance Station (simulated pictures in demo mode).
 */
import { fail, sendError } from './respond.js';

/**
 * @param {import('express').Express} app
 * @param {import('./index.js').ApiDeps} deps
 */
export function registerCameraRoutes(app, { store, demo, surveillance, streams, cameraList }) {
  app.get('/api/cameras', (_req, res) => res.json(cameraList()));

  app.get('/api/cameras/:id/snapshot', async (req, res) => {
    const { id } = req.params;
    res.set('Cache-Control', 'no-store');
    try {
      if (store.isDemo) {
        const svg = demo.cameraSvg(id);
        if (!svg) return res.status(404).end();
        return res.type('image/svg+xml').send(svg);
      }
      const snap = await surveillance.snapshot(id, String(req.query.q || 'balanced'));
      res.type(snap.type).send(snap.body);
    } catch (err) {
      sendError(res, err);
    }
  });

  app.get('/api/cameras/:id/stream', async (req, res) => {
    if (store.isDemo) return fail(res, 404, 'cameras.noLiveStreamInDemo');
    try {
      const id = String(req.params.id);
      await streams.attach(`camera:${id}`, () => surveillance.openStream(id), req, res);
    } catch (err) {
      sendError(res, err);
    }
  });
}
