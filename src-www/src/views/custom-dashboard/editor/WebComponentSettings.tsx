/**
 * Settings form of a web component: the settings its manifest describes (a JSON-Config panel or tabs), with the
 * field types of `@iobroker/web-components`. Values the instance answers (`selectSendTo`, `autocompleteSendTo`)
 * are asked through the socket of the app, with the rights of the user.
 */
import { useEffect, useState } from 'react';
import {
  getSendToRequest,
  getSettingsGroups,
  getText,
  toSendToOptions,
  type WebComponentSetting,
  type WebComponentSettingOption,
} from '@iobroker/web-components';
import type { LoadedWebComponent } from '../../../lib/webComponents/catalog';
import { condition } from '../../../lib/webComponents/settings';
import { hostLanguage, hostSocket } from '../../../lib/webComponents/socket';
import { StatePicker } from '../../../components/Pickers';
import { Field, Switch } from '../../settings/shared';
import { t } from '../../../lib/i18n';

type Values = Record<string, unknown>;

/** A text of the manifest in the app language. */
const text = (value: WebComponentSetting['label']) => (value ? getText(value, hostLanguage() as never) : '');
/** A value as the text of an input field. */
const asText = (value: unknown) => (value === undefined || value === null ? '' : String(value));

/** The options a `selectSendTo` / `autocompleteSendTo` gets from the instance. */
function useSendToOptions(setting: WebComponentSetting, values: Values, adapter: string) {
  const request = getSendToRequest(setting, values, adapter);
  const [state, setState] = useState<{ key: string; options: WebComponentSettingOption[]; error: string }>({
    key: '',
    options: [],
    error: '',
  });
  const key = request?.key ?? '';
  useEffect(() => {
    if (!request) return;
    let active = true;
    hostSocket()
      .sendTo(request.instance, request.command, request.data)
      .then(
        (answer) => active && setState({ key, options: toSendToOptions(answer), error: '' }),
        (err: unknown) => active && setState({ key, options: [], error: err instanceof Error ? err.message : String(err) }),
      );
    return () => {
      active = false;
    };
    // the key changes whenever the request does
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);
  return state.key === key ? state : { key, options: [], error: '' };
}

/** A field asking the instance for its options. */
function SendToField({
  name,
  setting,
  values,
  adapter,
  disabled,
  onChange,
}: {
  name: string;
  setting: WebComponentSetting;
  values: Values;
  adapter: string;
  disabled: boolean;
  onChange: (value: unknown) => void;
}) {
  const { options, error } = useSendToOptions(setting, values, adapter);
  const all = setting.type === 'autocompleteSendTo' ? [...(setting.options ?? []), ...options] : options;
  const value = asText(values[name]);
  const listId = `wc-${name}-options`;
  return (
    <Field label={text(setting.label) || name} hint={error ? t('webComponents.optionsFailed', { error }) : text(setting.help)}>
      {setting.type === 'autocompleteSendTo' ? (
        <>
          <input
            className="field"
            list={listId}
            value={value}
            disabled={disabled}
            maxLength={setting.maxLength}
            onChange={(e) => onChange(e.target.value)}
          />
          <datalist id={listId}>
            {all.map((o) => (
              <option key={String(o.value)} value={String(o.value)}>
                {text(o.label)}
              </option>
            ))}
          </datalist>
        </>
      ) : (
        <select className="field" value={value} disabled={disabled} onChange={(e) => onChange(e.target.value)}>
          <option value="">{t('customDashboard.pleaseSelect')}</option>
          {value && !all.some((o) => String(o.value) === value) && <option value={value}>{value}</option>}
          {all.map((o) => (
            <option key={String(o.value)} value={String(o.value)}>
              {text(o.label) || String(o.value)}
            </option>
          ))}
        </select>
      )}
    </Field>
  );
}

/** One setting of the manifest. */
function SettingField({
  name,
  setting,
  values,
  component,
  allInstances,
  onChange,
}: {
  name: string;
  setting: WebComponentSetting;
  values: Values;
  component: LoadedWebComponent;
  allInstances: string[];
  onChange: (value: unknown) => void;
}) {
  if (condition(setting.hidden, values)) return null;
  const disabled = condition(setting.disabled, values);
  const label = text(setting.label) || name;
  const help = text(setting.help);
  const value = values[name];
  switch (setting.type) {
    case 'header':
      return <div className="lbl !mb-0 mt-2">{text(setting.text) || label}</div>;
    case 'staticText':
      return <p className="text-xs text-muted">{text(setting.text) || label}</p>;
    case 'divider':
      return <hr className="border-line" />;
    case 'checkbox':
      return <Switch label={label} checked={value === true || value === 'true'} onChange={(v) => !disabled && onChange(v)} />;
    case 'number':
    case 'slider': {
      const n = value === undefined || value === '' ? '' : Number(value);
      return (
        <Field label={setting.type === 'slider' ? `${label}: ${asText(n)}` : label} hint={help}>
          <input
            className={setting.type === 'slider' ? 'w-full' : 'field'}
            type={setting.type === 'slider' ? 'range' : 'number'}
            min={setting.min}
            max={setting.max}
            step={setting.step}
            value={asText(n)}
            disabled={disabled}
            onChange={(e) => onChange(e.target.value === '' ? undefined : Number(e.target.value))}
          />
        </Field>
      );
    }
    case 'color':
      return (
        <Field label={label} hint={help}>
          <div className="flex gap-2">
            <input
              type="color"
              className="h-10 w-12 rounded-lg border border-line bg-transparent"
              value={/^#[0-9a-f]{6}$/i.test(asText(value)) ? asText(value) : '#000000'}
              disabled={disabled}
              onChange={(e) => onChange(e.target.value)}
            />
            <input className="field flex-1" value={asText(value)} disabled={disabled} onChange={(e) => onChange(e.target.value)} />
          </div>
        </Field>
      );
    case 'select':
      return (
        <Field label={label} hint={help}>
          <select className="field" value={asText(value)} disabled={disabled} onChange={(e) => onChange(e.target.value)}>
            {!(setting.options ?? []).some((o) => String(o.value) === asText(value)) && (
              <option value={asText(value)}>{asText(value)}</option>
            )}
            {(setting.options ?? []).map((o) => (
              <option key={String(o.value)} value={String(o.value)}>
                {text(o.label) || String(o.value)}
              </option>
            ))}
          </select>
        </Field>
      );
    case 'objectId':
      return (
        <Field label={label} hint={help}>
          <StatePicker value={asText(value)} onChange={(v) => !disabled && onChange(v)} />
        </Field>
      );
    case 'instance': {
      const instances = setting.adapter ? allInstances.filter((id) => id.startsWith(`${setting.adapter}.`)) : allInstances;
      return (
        <Field label={label} hint={help}>
          <select className="field" value={asText(value)} disabled={disabled} onChange={(e) => onChange(e.target.value)}>
            <option value="">{t('customDashboard.pleaseSelect')}</option>
            {asText(value) && !instances.includes(asText(value)) && <option value={asText(value)}>{asText(value)}</option>}
            {instances.map((id) => (
              <option key={id} value={id}>
                {id}
              </option>
            ))}
          </select>
        </Field>
      );
    }
    case 'selectSendTo':
    case 'autocompleteSendTo':
      return (
        <SendToField name={name} setting={setting} values={values} adapter={component.adapter} disabled={disabled} onChange={onChange} />
      );
    case 'password':
    case 'text':
    default:
      return (
        <Field label={label} hint={help}>
          {setting.type === 'text' && (setting.minRows ?? 1) > 1 ? (
            <textarea
              className="field"
              rows={setting.minRows}
              value={asText(value)}
              disabled={disabled}
              onChange={(e) => onChange(e.target.value)}
            />
          ) : (
            <input
              className="field"
              type={setting.type === 'password' ? 'password' : 'text'}
              autoComplete={setting.type === 'password' ? 'new-password' : undefined}
              value={asText(value)}
              disabled={disabled}
              onChange={(e) => onChange(e.target.value)}
            />
          )}
        </Field>
      );
  }
}

/**
 * The settings of a component; `values` are the defaults overlaid by the stored values (see formValues).
 *
 * @param component the component
 * @param values the values of all settings
 * @param allInstances ids of all instances (for settings of the type `instance`)
 * @param onChange gets all values after a change
 */
export function WebComponentSettingsForm({
  component,
  values,
  allInstances,
  onChange,
}: {
  component: LoadedWebComponent;
  values: Values;
  allInstances: string[];
  onChange: (values: Values) => void;
}) {
  const groups = getSettingsGroups(component.manifest);
  return (
    <>
      {groups.map((group) => (
        <div key={group.name} className="grid gap-4">
          {groups.length > 1 && <div className="lbl !mb-0 mt-2">{text(group.label) || group.name}</div>}
          {Object.entries(group.panel.items).map(([name, setting]) => (
            <SettingField
              key={name}
              name={name}
              setting={setting}
              values={values}
              component={component}
              allInstances={allInstances}
              onChange={(value) => onChange({ ...values, [name]: value })}
            />
          ))}
        </div>
      ))}
    </>
  );
}
