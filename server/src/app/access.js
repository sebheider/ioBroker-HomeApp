/**
 * Who may change the app itself.
 *
 * Operating the home – switching devices, running scenes, playing music, acknowledging notifications – is
 * open to every user logged in at the web adapter; ioBroker checks the rights of that user on every write
 * (see iobroker.js). Changing the app – settings, start page, modules, device discovery, the datapoint search
 * over all objects, linked accounts – needs an ioBroker administrator: the user `admin` or a member of the
 * group `administrator`. With web's authentication switched off, web's default user is the user of every
 * request. Without ioBroker (development server) everybody is an administrator.
 */
import { fail } from '../routes/respond.js';

/** Requests that change the app rather than operate the home: method and path below the app. */
export const ADMIN_ROUTES = Object.freeze([
  ['PUT', /^\/api\/config$/],
  ['PUT', /^\/api\/dashboard$/],
  ['POST', /^\/api\/extensions$/],
  ['DELETE', /^\/api\/extensions\/[^/]+$/],
  ['POST', /^\/api\/discovery$/],
  ['GET', /^\/api\/iobroker\/search$/],
  ['POST', /^\/api\/pushover\/test$/],
  ['POST', /^\/api\/waste\/preview$/],
  ['POST', /^\/api\/waste\/import$/],
  ['GET', /^\/api\/spotify\/(login|callback)$/],
  ['POST', /^\/api\/spotify\/logout$/],
]);

/**
 * Method and path of a request the way the router of the app matches them: Express routes paths
 * case-insensitively, ignores a trailing slash and answers HEAD with the GET handler. The check must see
 * `HEAD /API/config/` as `GET /api/config`, or such a spelling would reach an administrator's route unchecked.
 *
 * @param {import('express').Request} req the request (method and path below the app)
 * @returns {{method: string, path: string}}
 */
function routed(req) {
  const method = String(req.method).toUpperCase();
  return {
    method: method === 'HEAD' ? 'GET' : method,
    path: String(req.path).toLowerCase().replace(/\/+$/, '') || '/',
  };
}

/**
 * True if a request changes the app (see {@link ADMIN_ROUTES}).
 *
 * @param {import('express').Request} req the request (method and path below the app)
 * @returns {boolean}
 */
export const isAdminRoute = (req) => {
  const { method, path } = routed(req);
  return ADMIN_ROUTES.some(([routeMethod, pattern]) => method === routeMethod && pattern.test(path));
};

/**
 * Middleware that answers the requests of {@link ADMIN_ROUTES} with 403 unless the user is an administrator.
 * A failed check (ioBroker not answering) refuses as well.
 *
 * @param {(req: import('express').Request) => Promise<boolean>} isAdmin
 * @returns {import('express').RequestHandler}
 */
export function requireAdmin(isAdmin) {
  return async (req, res, next) => {
    if (!isAdminRoute(req)) {
      return next();
    }
    const admin = await isAdmin(req).catch(() => false);
    return admin ? next() : fail(res, 403, 'api.adminOnly');
  };
}
