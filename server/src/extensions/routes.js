/**
 * HTTP endpoints of the external modules: administration (settings page → Modules) and the files of the
 * modules, always delivered inside a sandbox. Registered by app/http.js behind the login of the web
 * adapter; error texts are worded in the language of the request.
 */
import express from 'express';
import { fail, sendError } from '../routes/respond.js';
import { translate } from '../i18n/index.js';
import { isObj } from '../util/object.js';
import { MANIFEST_VERSION } from './manifest.js';
import { MAX_PACKAGE_BYTES } from './package.js';

/**
 * Module pages run with an opaque origin: they can neither read the app's storage nor call its API
 * with the user's session. The same sandbox applies when a module file is opened directly.
 */
export const SANDBOX_CSP = "sandbox allow-scripts allow-forms; frame-ancestors 'self'";

/**
 * The uploaded package as bytes: a module.json sent as application/json was already parsed by the JSON parser.
 *
 * @param {unknown} body request body (raw bytes or parsed JSON)
 * @returns {Buffer} the package bytes (empty for anything else)
 */
const packageBytes = (body) => (Buffer.isBuffer(body) ? body : isObj(body) ? Buffer.from(JSON.stringify(body)) : Buffer.alloc(0));

/**
 * Registers the admin endpoints and the files of the modules. Must be registered behind the access protection.
 *   GET    /api/extensions          installed modules (also broken ones with their error)
 *   POST   /api/extensions          install / update (body: ZIP package or module.json, max. 5 MB)
 *   DELETE /api/extensions/:id      remove with all files
 *   GET    /extensions/:id/<file>   files of a module, always inside the sandbox
 *
 * @param {import('express').Express} app
 * @param {{registry: import('./registry.js').ExtensionRegistry, onChange: () => void}} deps
 *   `onChange` is called after a module was installed or removed
 */
export function registerExtensionRoutes(app, { registry, onChange }) {
  app.get('/api/extensions', (_req, res) => res.json({ extensions: registry.list(), manifestVersion: MANIFEST_VERSION }));

  app.post(
    '/api/extensions',
    express.raw({ type: () => true, limit: MAX_PACKAGE_BYTES }),
    (req, res) => {
      try {
        const result = registry.install(packageBytes(req.body));
        onChange();
        res.json({ ok: true, ...result });
      } catch (err) {
        // ExtensionErrors carry status 400, anything else (file system) is a server error
        sendError(res, err, 500);
      }
    },
    // errors of the body parser (package too large, aborted upload)
    (err, _req, res, _next) => {
      if (err.type === 'entity.too.large') {
        return fail(res, err.status || 413, 'extensions.packageTooLarge', { max: MAX_PACKAGE_BYTES / 1024 / 1024 });
      }
      sendError(res, err, 400);
    },
  );

  app.delete('/api/extensions/:id', (req, res) => {
    if (!registry.remove(req.params.id)) {
      return fail(res, 404, 'extensions.notInstalled');
    }
    onChange();
    res.json({ ok: true });
  });

  app.get('/extensions/:id/*', (req, res) => {
    const asset = registry.asset(req.params.id, req.params[0]);
    if (!asset) {
      return res.status(404).type('text/plain').send(translate(req.locale, 'api.notFound'));
    }
    res.set({
      'Content-Type': asset.type,
      'Content-Security-Policy': SANDBOX_CSP,
      'X-Content-Type-Options': 'nosniff',
      'Referrer-Policy': 'no-referrer',
      'Cache-Control': 'no-cache',
    });
    // the path was checked above; a dot folder in the data folder (e.g. ~/.homeapp) must not block it
    res.sendFile(asset.file, { dotfiles: 'allow' });
  });
}
