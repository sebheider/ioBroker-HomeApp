/**
 * 3D printer routes (OctoPrint or Bambu Lab): state, temperature curves, webcam picture and stream, and the
 * control commands of a Bambu Lab printer.
 *
 *   GET  /api/printer           printer state (the same object the WebSocket pushes)
 *   GET  /api/printer/temps     temperature curves of the last ~30 minutes
 *   GET  /api/printer/snapshot  current webcam picture (proxied, never cached by the browser)
 *   GET  /api/printer/stream    MJPEG stream of the webcam, shared between browsers by the MjpegHub
 *   POST /api/printer/command   `{ action, on?, level? }`, answers with the new printer state
 *
 * Everything goes through the PrinterService (octoprint/service.js). Errors are answered as `{ error }` with
 * a text in the language of the request (routes/respond.js).
 */
import { fail, jsonRoute, sendError } from './respond.js';

/** Commands a printer accepts through POST /api/printer/command. */
const PRINTER_COMMANDS = ['pause', 'resume', 'stop', 'light', 'speed'];

/**
 * Registers the printer routes.
 *
 * @param {import('express').Express} app
 * @param {import('./index.js').ApiDeps} deps uses `printer` and `streams`
 */
export function registerPrinterRoutes(app, { printer, streams }) {
  /**
   * Routes below that need a configured printer answer 404 without one.
   *
   * @param {import('express').Request} _req the request (unused)
   * @param {import('express').Response} res the response
   * @param {import('express').NextFunction} next continues with the route
   */
  const requirePrinter = (_req, res, next) => (printer.status().enabled ? next() : fail(res, 404, 'printer.notConfigured'));

  app.get('/api/printer', (_req, res) => res.json(printer.data));

  app.get(
    '/api/printer/temps',
    requirePrinter,
    jsonRoute(() => printer.temps()),
  );

  app.get('/api/printer/snapshot', requirePrinter, async (_req, res) => {
    res.set('Cache-Control', 'no-store');
    try {
      const snap = await printer.snapshot();
      res.type(snap.type).send(snap.body);
    } catch (err) {
      sendError(res, err);
    }
  });

  app.get('/api/printer/stream', requirePrinter, async (req, res) => {
    try {
      await streams.attach('printer', () => printer.openStream(), req, res);
    } catch (err) {
      sendError(res, err);
    }
  });

  app.post('/api/printer/command', async (req, res) => {
    const { action, on, level } = req.body ?? {};
    if (!PRINTER_COMMANDS.includes(action)) {
      return fail(res, 400, 'printer.unknownCommand');
    }
    try {
      await printer.command(action, { on: Boolean(on), level: Number(level) });
      res.json(printer.data);
    } catch (err) {
      // a command the printer cannot carry out right now (not connected, no print running …) is a conflict
      sendError(res, err, 409);
    }
  });
}
