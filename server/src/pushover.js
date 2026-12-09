/**
 * Push notifications to phones via Pushover (https://pushover.net) – public entry point.
 *
 * The implementation lives in pushover/:
 *   settings.js       configuration section `pushover`: sanitizing, event kinds, quiet hours, app links
 *   service.js        PushoverService: sends the notifications (switches, priorities, pictures, rate limit)
 *   alert-tracker.js  which of the app's notifications are new or over (pushed / all-clear)
 *   printer.js        texts of the 3D printer notifications and the timer of the status updates
 *
 * Used by app/context.js and app/apply-config.js (service), app/events.js and app/notifications.js (what
 * is pushed), routes/household.js (status and test message) and the configuration (sanitizePushover).
 */
export { AlertTracker, alertEvent } from './pushover/alert-tracker.js';
export { PrintProgressTimer, formatDuration, printerMessage, printerProgressMessage } from './pushover/printer.js';
export { PUSHOVER_API, PushoverService } from './pushover/service.js';
export {
  PRINTER_PROGRESS_MINUTES,
  PRIORITIES,
  PUSH_EVENTS,
  appLink,
  effectivePriority,
  inQuietHours,
  sanitizePushover,
} from './pushover/settings.js';
