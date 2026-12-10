/**
 * Login to DSM (SYNO.API.Auth): the request parameters and the meaning of its error codes.
 *
 * 2-factor accounts: the first login needs the current one-time code (`otp_code`) together with
 * `enable_device_token=yes`. DSM answers with a device id (`did`), which the client reports (event
 * `deviceId`) and the configuration stores. Every later login sends that `device_id` instead of a code,
 * so the user enters a code only once.
 */
import { LocalizedError } from '../i18n/index.js';

/** Name under which DSM lists the app among the trusted devices of the account. */
const DEVICE_NAME = 'HomeApp';
/** Highest SYNO.API.Auth version requested (6 knows `format=sid` and device tokens). */
const MAX_AUTH_VERSION = 6;

/**
 * Error codes of SYNO.API.Auth with a user-facing explanation. All of them are credential or policy
 * problems that do not fix themselves, so the client stops retrying (DSM would block the IP otherwise).
 */
const AUTH_ERRORS = Object.freeze({
  400: 'synology.wrongCredentials',
  401: 'synology.accountDisabled',
  402: 'synology.permissionDenied',
  403: 'synology.otpRequired',
  404: 'synology.otpInvalid',
  405: 'synology.ipNotAllowed',
  406: 'synology.otpNotSetUp',
  407: 'synology.ipBlocked',
  408: 'synology.passwordExpired',
  409: 'synology.passwordExpired',
  410: 'synology.passwordMustChange',
});

/**
 * Form parameters of a login request.
 *
 * @param {{account: string, password: string, deviceId?: string}} credentials
 * @param {{version: number, otp?: string|null}} options `version`: highest version the station offers,
 *   `otp`: one-time 2-factor code (replaces a stored device id: DSM issues a new one)
 * @returns {Record<string, string|number>}
 */
export function loginParams({ account, password, deviceId }, { version, otp = null }) {
  const params = {
    api: 'SYNO.API.Auth',
    version: Math.min(version, MAX_AUTH_VERSION),
    method: 'login',
    account,
    passwd: password,
    session: 'SurveillanceStation',
    format: 'sid',
  };
  if (otp) {
    return { ...params, otp_code: otp, enable_device_token: 'yes', device_name: DEVICE_NAME };
  }
  if (deviceId) {
    return { ...params, device_id: deviceId, device_name: DEVICE_NAME };
  }
  return params;
}

/**
 * The error of a rejected login.
 *
 * @param {unknown} code error code of the answer
 * @returns {LocalizedError & {fatal: boolean}} `fatal` is set for credential and policy problems: retrying
 *   them is pointless and would trigger the auto-block of DSM
 */
export function loginError(code) {
  const known = typeof code === 'number' && Object.hasOwn(AUTH_ERRORS, code);
  const err = known ? new LocalizedError(AUTH_ERRORS[code]) : new LocalizedError('synology.loginFailed', { code });
  return Object.assign(err, { fatal: known });
}
