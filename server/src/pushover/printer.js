/**
 * Push notification texts of the 3D printer (OctoPrint or Bambu Lab, see octoprint.js) and the timing of the
 * regular status updates while printing.
 *
 * app/events.js turns the `job` events of the PrinterService into notifications with {@link printerMessage}
 * and sends a status update with {@link printerProgressMessage} whenever the {@link PrintProgressTimer} says
 * one is due. The texts are localized texts: the service renders them in the server language when sending
 * (a phone has no browser language). Times of day are the local time of the server.
 */
import { computedText, intlTag, renderValue, tr, translate } from '../i18n/index.js';

const MS_PER_MINUTE = 60 * 1000;
const MS_PER_DAY = 24 * 60 * MS_PER_MINUTE;
/** Separator of the detail line of a status update ("Layer 112 of 250 · 1 h 20 min left …"). */
const DETAIL_SEPARATOR = ' · ';

/** Push event per phase of a print job; phases without an entry are not pushed. */
const JOB_EVENTS = Object.freeze({ done: 'printerDone', error: 'printerError', cancelled: 'printerCancelled', paused: 'printerPaused' });

/**
 * Duration of a print: "1 h 25 min" / "12 min".
 *
 * @param {number} ms
 * @returns {import('../i18n/index.js').I18nText}
 */
export function formatDuration(ms) {
  const total = Math.max(0, Math.round(ms / MS_PER_MINUTE));
  const hours = Math.floor(total / 60);
  const minutes = total % 60;
  return hours ? tr('pushover.durationHoursMinutes', { hours, minutes }) : tr('pushover.durationMinutes', { minutes });
}

/**
 * Subject of a sentence about a print: the quoted file name, or "the print".
 *
 * @param {string|null|undefined} file name of the printed file
 * @returns {import('../i18n/index.js').I18nText} localized subject
 */
const printSubject = (file) => (file ? tr('pushover.printFile', { file }) : tr('pushover.thePrint'));

/**
 * Name of the printer for a title.
 *
 * @param {import('./service.js').Text|null|undefined} name configured or reported printer name
 * @returns {import('./service.js').Text} the name, "3D printer" without one
 */
const printerTitle = (name) => name || tr('pushover.printerTitle');

/**
 * "… is paused", optionally with the reason and the progress.
 *
 * @param {import('../i18n/index.js').I18nText} file subject of the sentence (see {@link printSubject})
 * @param {unknown} reason reason of the pause (text or localized text), null if unknown
 * @param {number|null} percent rounded completion, null if unknown
 * @returns {import('../i18n/index.js').I18nText} localized message
 */
function pausedText(file, reason, percent) {
  if (reason && percent !== null) {
    return tr('pushover.printPausedReasonAt', { file, reason, percent });
  }
  if (reason) {
    return tr('pushover.printPausedReason', { file, reason });
  }
  if (percent !== null) {
    return tr('pushover.printPausedAt', { file, percent });
  }
  return tr('pushover.printPaused', { file });
}

/**
 * Message about the end or the pause of a print job.
 *
 * @param {{phase: string, file?: string|null, ts: number, startedAt?: number|null, error?: unknown,
 *   completion?: number|null}} job `job` event of the PrinterService
 * @returns {import('../i18n/index.js').I18nText} localized message
 */
function jobText(job) {
  const file = printSubject(job.file);
  const duration = job.startedAt != null ? formatDuration(job.ts - job.startedAt) : null;
  const reason = job.error || null;
  switch (job.phase) {
    case 'done':
      return duration ? tr('pushover.printDoneAfter', { file, duration }) : tr('pushover.printDone', { file });
    case 'error':
      return reason ? tr('pushover.printFailedReason', { file, reason }) : tr('pushover.printFailed', { file });
    case 'cancelled':
      return duration ? tr('pushover.printCancelledAfter', { file, duration }) : tr('pushover.printCancelled', { file });
    default: // 'paused'
      return pausedText(file, reason, job.completion != null ? Math.round(job.completion) : null);
  }
}

/**
 * Push event, title and text of a print job event (`job` event of the PrinterService).
 *
 * @param {{phase: string, file?: string|null, ts: number, startedAt?: number|null, error?: unknown,
 *   completion?: number|null}} job `error`: reason of an error or a pause (text or localized text)
 * @param {string} [printerName] name of the printer (default: "3D printer")
 * @returns {{event: string, title: import('./service.js').Text, message: import('../i18n/index.js').I18nText}|null}
 *   null for phases that are not pushed
 */
export function printerMessage(job, printerName) {
  const event = Object.hasOwn(JOB_EVENTS, job.phase) ? JOB_EVENTS[job.phase] : null;
  if (!event) {
    return null;
  }
  return { event, title: printerTitle(printerName), message: jobText(job) };
}

/**
 * Calendar days from `from` to `to` in local time (0 = same day, 1 = tomorrow).
 *
 * @param {Date} from start date
 * @param {Date} to end date
 * @returns {number} number of midnights in between
 */
function calendarDaysBetween(from, to) {
  const midnight = (d) => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
  return Math.round((midnight(to) - midnight(from)) / MS_PER_DAY);
}

/**
 * Remaining time: "1 h 20 min left, done at about 15:40" ("tomorrow" or a date for another day).
 *
 * @param {number} seconds remaining print time in seconds
 * @param {number} now current time in ms
 * @returns {import('../i18n/index.js').I18nText} localized text
 */
function remainingText(seconds, now) {
  const end = new Date(now + seconds * 1000);
  const days = calendarDaysBetween(new Date(now), end);
  const duration = formatDuration(seconds * 1000);
  return computedText((locale) => {
    const time = end.toLocaleTimeString(intlTag(locale), { hour: '2-digit', minute: '2-digit' });
    if (days === 0) {
      return translate(locale, 'pushover.printRemaining', { duration, time });
    }
    if (days === 1) {
      return translate(locale, 'pushover.printRemainingTomorrow', { duration, time });
    }
    const date = end.toLocaleDateString(intlTag(locale), { day: '2-digit', month: '2-digit' });
    return translate(locale, 'pushover.printRemainingOnDate', { duration, time, date });
  });
}

/**
 * A first line and an optional detail line of separated parts.
 *
 * @param {import('../i18n/index.js').I18nText} head first line
 * @param {import('../i18n/index.js').I18nText[]} details parts of the detail line (may be empty)
 * @returns {import('../i18n/index.js').I18nText} the combined text
 */
function withDetails(head, details) {
  if (!details.length) {
    return head;
  }
  return computedText((locale) => `${renderValue(head, locale)}\n${details.map((d) => renderValue(d, locale)).join(DETAIL_SEPARATOR)}`);
}

/**
 * Title and text of a regular status update while printing.
 *
 * @param {object} data `data` of the PrinterService (`name`, `job.file`, `progress`, `bambu.layer`)
 * @param {number} [now] current time in ms
 * @returns {{title: import('./service.js').Text, message: import('../i18n/index.js').I18nText}}
 */
export function printerProgressMessage(data, now = Date.now()) {
  const { completion, printTime, printTimeLeft } = data.progress ?? {};
  const layer = data.bambu?.layer;
  const name = printerTitle(data.name);
  const file = printSubject(data.job?.file);
  const head =
    printTime > 0
      ? tr('pushover.printRunningSince', { file, duration: formatDuration(printTime * 1000) })
      : tr('pushover.printRunning', { file });
  const details = [
    layer?.total ? tr('pushover.printLayer', { current: layer.current, total: layer.total }) : null,
    printTimeLeft > 0 ? remainingText(printTimeLeft, now) : null,
  ].filter(Boolean);
  return {
    title: completion != null ? tr('pushover.printProgressTitle', { name, percent: Math.round(completion) }) : name,
    message: withDetails(head, details),
  };
}

/**
 * Tells when the next regular status update of a print is due: every `minutes` while the printer is
 * printing (not while paused or disconnected), the first one `minutes` after the start of the print.
 */
export class PrintProgressTimer {
  /** Starts without a job to follow. */
  constructor() {
    /** Job the timer follows. */
    this.jobId = null;
    /** Start of the job or time of the last update (ms). */
    this.last = 0;
  }

  /**
   * @param {{jobId?: string|null, connected?: boolean, state?: string}} data `data` of the PrinterService
   * @param {number} minutes interval of the updates
   * @param {number} [now] current time in ms
   * @returns {boolean} true if an update is due now (the next one is then `minutes` away)
   */
  due(data, minutes, now = Date.now()) {
    if (!data.jobId) {
      this.jobId = null;
      return false;
    }
    if (data.jobId !== this.jobId) {
      this.jobId = data.jobId;
      this.last = now;
      return false;
    }
    if (!data.connected || data.state !== 'printing' || now - this.last < minutes * MS_PER_MINUTE) {
      return false;
    }
    this.last = now;
    return true;
  }
}
