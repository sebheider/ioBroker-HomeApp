/**
 * Connection errors of the printer sources (OctoPrint and Bambu Lab) as user-facing texts.
 *
 * Both sources talk to a device in the local network, so they share the error codes meaning "host
 * unknown" or "host unreachable" and the fallback for everything else. The source-specific wording lives
 * in `connectionMessage` (octoprint/source.js) and `bambuMessage` (bambu/source.js); the resulting texts
 * are localized (see i18n/index.js) and end up in the `error` field of the printer state.
 */
import { errorText, tr } from '../i18n/index.js';

/** Node error codes of a failed name resolution. */
export const HOST_NOT_FOUND_CODES = new Set(['ENOTFOUND', 'EAI_AGAIN']);

/** Node error codes of a host that does not answer or dropped the connection. */
export const UNREACHABLE_CODES = new Set(['EHOSTUNREACH', 'ENETUNREACH', 'ETIMEDOUT', 'ECONNRESET']);

/**
 * Error code of a thrown value.
 *
 * @param {unknown} err
 * @returns {string} the code (`ECONNREFUSED`, `MQTT_CONNACK` …) or '' if there is none
 */
export const codeOf = (err) => String(err?.code || '');

/**
 * Text of an error that none of the known cases explains: the localized text of a LocalizedError, the
 * (technical) message of any other error, or "Unknown error" for an error without a message.
 *
 * @param {unknown} err
 * @returns {import('../i18n/index.js').I18nText}
 */
export const fallbackErrorText = (err) => (err?.message ? errorText(err) : tr('printer.unknownError'));
