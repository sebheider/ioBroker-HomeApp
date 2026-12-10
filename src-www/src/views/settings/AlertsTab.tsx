/** Settings tab "Benachrichtigungen": user-defined alarms and hints based on datapoint values. */
import { BellPlus, Droplets, DoorOpen, Plus, Thermometer } from 'lucide-react';
import { ALERT_OPS, NUMERIC_OPS, SEVERITY, TARGET_VIEWS } from '../../lib/alerts';
import { DEVICE_TYPES } from '../../lib/deviceTypes';
import type { AlertOp, AlertRule, Device, Severity } from '../../lib/types';
import { StatePicker } from '../../components/Pickers';
import { Card, DeleteButton, EmptyHint, Field, NumInput, Switch, patchById, uid, type TabProps, useInventory } from './shared';
import { t } from '../../lib/i18n';

/**
 * Templates for the most common notifications (the user picks the sensor afterwards). `name` and `message` are catalog
 * keys; the rule stores their text in the current language (it is part of the user's configuration).
 */
const PRESETS: { label: string; icon: typeof Plus; rule: Partial<AlertRule> }[] = [
  {
    label: 'settings.alerts.highHumidity',
    icon: Droplets,
    rule: {
      name: 'settings.alerts.humidityTooHigh',
      op: '>',
      value: 65,
      hysteresis: 3,
      delaySeconds: 300,
      severity: 'warning',
      message: 'settings.alerts.humidityAtValuePleaseVentilate',
      view: 'climate',
    },
  },
  {
    label: 'settings.alerts.lowTemperature',
    icon: Thermometer,
    rule: {
      name: 'settings.alerts.temperatureTooLow',
      op: '<',
      value: 16,
      hysteresis: 0.5,
      delaySeconds: 300,
      severity: 'warning',
      message: 'settings.alerts.onlyValueC',
      view: 'climate',
    },
  },
  {
    label: 'settings.alerts.doorWindowOpen',
    icon: DoorOpen,
    rule: {
      name: 'settings.alerts.windowOpen',
      op: 'on',
      value: '',
      delaySeconds: 600,
      severity: 'info',
      message: 'settings.alerts.theWindowHasBeenOpen',
      view: 'rooms',
    },
  },
];

/** Datapoints of the configured devices as quick choices: "Bad · Luftfeuchte (value)". */
function deviceChoices(devices: Device[], roomName: Map<string, string>) {
  return devices.flatMap((d) =>
    Object.entries(d.states)
      .filter(([, id]) => id)
      .map(([key, id]) => {
        const field = DEVICE_TYPES[d.type]?.fields.find((f) => f.key === key)?.label;
        return { id, device: d, label: `${roomName.get(d.room) ?? t('common.noRoom')} · ${d.name} – ${field ? t(field) : key}` };
      }),
  );
}

/** List of notification rules with an editor per rule. */
export function AlertsTab({ draft, setDraft }: TabProps) {
  // demo mode: the sample devices are only in the live config
  const { demo, devices, rooms } = useInventory(draft);
  const roomName = new Map(rooms.map((r) => [r.id, r.name]));
  const choices = deviceChoices(devices, roomName);
  const rules = draft.alerts ?? [];
  const pushover = Boolean(draft.pushover?.enabled);

  const setRules = (alerts: AlertRule[]) => setDraft({ ...draft, alerts });
  const update = (id: string, p: Partial<AlertRule>) => setRules(patchById(rules, id, p));
  const add = (preset: Partial<AlertRule> = {}) => {
    const name = preset.name ?? t('settings.alerts.newNotification');
    const rule: AlertRule = {
      id: uid(
        name,
        rules.map((r) => r.id),
      ),
      name,
      enabled: true,
      state: '',
      op: '>',
      value: 0,
      hysteresis: 0,
      delaySeconds: 0,
      severity: 'warning',
      message: '',
      view: '',
      room: '',
      requireAck: false,
      ...preset,
    };
    setRules([...rules, rule]);
  };
  /** Takes the datapoint of a device; the room of the device becomes the jump target if none is set. */
  const pickDevice = (r: AlertRule, stateId: string) => {
    const c = choices.find((x) => x.id === stateId);
    if (!c) return;
    update(r.id, { state: stateId, ...(r.view ? {} : { view: 'rooms' }), ...(r.room ? {} : { room: c.device.room }) });
  };

  return (
    <>
      <p className="text-sm text-muted mb-4">
        {t('settings.alerts.notificationsAppearAtTheTop')} <code>{t('settings.alerts.value')}</code>{' '}
        {t('settings.alerts.isReplacedByItsCurrent')}
      </p>
      <div className="flex flex-wrap gap-2 mb-4">
        <button className="btn primary" onClick={() => add()}>
          <Plus size={16} /> {t('settings.alerts.notification')}
        </button>
        {PRESETS.map((p) => (
          <button
            key={p.label}
            className="btn"
            onClick={() =>
              add({
                ...p.rule,
                ...(p.rule.name ? { name: t(p.rule.name) } : {}),
                ...(p.rule.message ? { message: t(p.rule.message) } : {}),
              })
            }
          >
            <p.icon size={15} /> {t(p.label)}
          </button>
        ))}
      </div>
      {demo && !draft.alerts?.length && <p className="text-xs text-muted mb-3">{t('settings.alerts.inDemoModeSampleNotifications')}</p>}
      {rules.length === 0 && (
        <EmptyHint>
          <BellPlus size={22} className="mx-auto mb-2" />
          {t('settings.alerts.noNotificationsConfiguredYet')}
        </EmptyHint>
      )}
      {rules.map((r) => {
        const numeric = NUMERIC_OPS.includes(r.op);
        const noValue = r.op === 'on' || r.op === 'off';
        return (
          <Card
            key={r.id}
            title={r.name || t('settings.alerts.notification')}
            right={
              <div className="flex items-center gap-2">
                <span className="w-2.5 h-2.5 rounded-full" style={{ background: SEVERITY[r.severity].color }} />
                <DeleteButton onClick={() => setRules(rules.filter((x) => x.id !== r.id))} />
              </div>
            }
          >
            <div className="grid sm:grid-cols-2 gap-4">
              <Field label={t('common.name')}>
                <input className="field" value={r.name} onChange={(e) => update(r.id, { name: e.target.value })} />
              </Field>
              <Field label={t('common.type')}>
                {/* alarms require acknowledgement by default; changing the type applies that default */}
                <select
                  className="field"
                  value={r.severity}
                  onChange={(e) => update(r.id, { severity: e.target.value as Severity, requireAck: e.target.value === 'alarm' })}
                >
                  {(Object.keys(SEVERITY) as Severity[]).map((s) => (
                    <option key={s} value={s}>
                      {t(SEVERITY[s].label)}
                    </option>
                  ))}
                </select>
              </Field>
              {choices.length > 0 && (
                <Field label={t('settings.alerts.useADeviceDatapoint')} className="sm:col-span-2">
                  <select
                    className="field"
                    value={choices.some((c) => c.id === r.state) ? r.state : ''}
                    onChange={(e) => pickDevice(r, e.target.value)}
                  >
                    <option value="">{t('settings.alerts.selectADevice')}</option>
                    {choices.map((c) => (
                      <option key={c.id} value={c.id}>
                        {c.label}
                      </option>
                    ))}
                  </select>
                </Field>
              )}
              <Field label={t('settings.alerts.iobrokerDatapoint')} className="sm:col-span-2">
                <StatePicker value={r.state} onChange={(v) => update(r.id, { state: v })} />
              </Field>
              <Field label={t('settings.alerts.condition')}>
                <select className="field" value={r.op} onChange={(e) => update(r.id, { op: e.target.value as AlertOp })}>
                  {ALERT_OPS.map((o) => (
                    <option key={o.value} value={o.value}>
                      {t(o.label)}
                    </option>
                  ))}
                </select>
              </Field>
              {!noValue && (
                <Field label={t('settings.alerts.thresholdComparisonValue')}>
                  {numeric ? (
                    <NumInput
                      value={typeof r.value === 'number' ? r.value : Number(r.value) || 0}
                      onChange={(v) => update(r.id, { value: v ?? 0 })}
                    />
                  ) : (
                    <input className="field" value={String(r.value ?? '')} onChange={(e) => update(r.id, { value: e.target.value })} />
                  )}
                </Field>
              )}
              {numeric && (
                <Field label={t('settings.alerts.hysteresis')} hint={t('settings.alerts.theNotificationEndsOnlyAfter')}>
                  <NumInput value={r.hysteresis} onChange={(v) => update(r.id, { hysteresis: v ?? 0 })} />
                </Field>
              )}
              <Field label={t('settings.alerts.delaySeconds')} hint={t('settings.alerts.theConditionMustRemainTrue')}>
                <NumInput value={r.delaySeconds} onChange={(v) => update(r.id, { delaySeconds: v ?? 0 })} />
              </Field>
              <Field label={t('common.text')} className="sm:col-span-2" hint={t('settings.alerts.blankNameAndCurrentValue')}>
                <input
                  className="field"
                  value={r.message}
                  placeholder={t('settings.alerts.eGBathroomHumidityAt')}
                  onChange={(e) => update(r.id, { message: e.target.value })}
                />
              </Field>
              <Field label={t('settings.alerts.openWhenTapped')}>
                <select className="field" value={r.view} onChange={(e) => update(r.id, { view: e.target.value })}>
                  {TARGET_VIEWS.map((v) => (
                    <option key={v.value} value={v.value}>
                      {t(v.label)}
                    </option>
                  ))}
                </select>
              </Field>
              {r.view === 'rooms' && (
                <Field label={t('common.room')}>
                  <select className="field" value={r.room} onChange={(e) => update(r.id, { room: e.target.value })}>
                    <option value="">{t('settings.alerts.allRooms')}</option>
                    {rooms.map((room) => (
                      <option key={room.id} value={room.id}>
                        {room.name}
                      </option>
                    ))}
                  </select>
                </Field>
              )}
            </div>
            <div className="mt-2 grid sm:grid-cols-2 gap-x-8">
              <Switch label={t('settings.alerts.enabled')} checked={r.enabled} onChange={(v) => update(r.id, { enabled: v })} />
              <Switch
                label={t('settings.alerts.showUntilAcknowledged')}
                checked={r.requireAck ?? r.severity === 'alarm'}
                onChange={(v) => update(r.id, { requireAck: v })}
              />
              {pushover && (
                <Switch
                  label={t('settings.alerts.sendToPhoneViaPushover')}
                  checked={r.push !== false}
                  onChange={(v) => update(r.id, { push: v })}
                />
              )}
            </div>
            {(r.requireAck ?? r.severity === 'alarm') && (
              <p className="text-[0.7rem] text-muted mt-1">{t('settings.alerts.remainsVisibleRedBarOn')}</p>
            )}
          </Card>
        );
      })}
    </>
  );
}
