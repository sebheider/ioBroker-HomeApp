/**
 * Presentation helpers for notifications: severity styles, operator labels, jump targets and the
 * system hints that the app derives from the connection status.
 */
import type { ActiveAlert, AlertOp, Severity, Status } from './types';
import type { View } from './store';
import { t } from './i18n.ts';

/** Label, colour and CSS tone per severity. */
export const SEVERITY: Record<Severity, { label: string; color: string; tone: string }> = {
  alarm: { label: 'common.alarm', color: '#f43f5e', tone: 'tone-alert' },
  warning: { label: 'common.warning', color: '#fb923c', tone: 'tone-warm' },
  info: { label: 'common.notice', color: '#38bdf8', tone: 'tone-cool' },
};

/** Operators of the rule editor. */
export const ALERT_OPS: { value: AlertOp; label: string }[] = [
  { value: '>', label: 'notifications.greaterThan' },
  { value: '>=', label: 'notifications.greaterThanOrEqualTo' },
  { value: '<', label: 'notifications.lessThan' },
  { value: '<=', label: 'notifications.lessThanOrEqualTo' },
  { value: '==', label: 'notifications.equalTo' },
  { value: '!=', label: 'notifications.notEqualTo' },
  { value: 'on', label: 'notifications.isOnOpenTrue' },
  { value: 'off', label: 'notifications.isOffClosedFalse' },
];

/** Operators that compare against a number (they support a hysteresis). */
export const NUMERIC_OPS: AlertOp[] = ['>', '>=', '<', '<='];

/** Pages a notification can jump to. */
export const TARGET_VIEWS: { value: View | ''; label: string }[] = [
  { value: '', label: 'notifications.noTarget' },
  { value: 'home', label: 'common.overview' },
  { value: 'weather', label: 'common.weather' },
  { value: 'rooms', label: 'common.rooms' },
  { value: 'lights', label: 'common.lights' },
  { value: 'climate', label: 'common.climate' },
  { value: 'energy', label: 'common.energy' },
  { value: 'cameras', label: 'common.cameras' },
  { value: 'mower', label: 'common.lawnMower' },
  { value: 'settings', label: 'common.settings' },
];

/** Severity order for sorting (alarm first). */
export const severityRank = (s: Severity) => (['alarm', 'warning', 'info'] as Severity[]).indexOf(s);

/**
 * Notifications the app creates itself from the connection status (lost server connection,
 * ioBroker / Surveillance Station errors). They use the same shape as the server's alerts.
 */
export function systemAlerts(status: Status | null, wsConnected: boolean): ActiveAlert[] {
  const out: ActiveAlert[] = [];
  const hint = (id: string, severity: Severity, name: string, message: string): ActiveAlert => ({
    id: `system:${id}`,
    name,
    severity,
    message,
    value: null,
    since: 0,
    view: 'settings',
    room: null,
  });
  if (!wsConnected) out.push(hint('server', 'alarm', 'Server', t('notifications.noLiveConnectionToTheServer')));
  if (status && !status.demo && status.source.error) out.push(hint('iobroker', 'warning', 'ioBroker', status.source.error));
  if (status?.surveillance.enabled && status.surveillance.error && !status.demo)
    out.push(hint('surveillance', 'warning', t('common.surveillanceStation'), status.surveillance.error));
  if (status?.frigate?.enabled && status.frigate.error && !status.demo)
    out.push(hint('frigate', 'warning', 'Frigate', status.frigate.error));
  return out;
}
