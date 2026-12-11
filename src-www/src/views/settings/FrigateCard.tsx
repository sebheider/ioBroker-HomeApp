/**
 * Settings card "Frigate": address and optional login of a Frigate NVR, and the ioBroker.frigate instance whose
 * motion and person datapoints report the detections of its cameras (part of "Connections & access").
 */
import { useStore } from '../../lib/store';
import { t } from '../../lib/i18n';
import type { FrigateConfig } from '../../lib/types';
import { Toggle } from '../../components/ui';
import { Card, Field, NumInput, SecretInput, Switch, dimUnless, sectionSetter, type TabProps } from './shared';

/** Values of a server that does not know Frigate yet (the section is missing in its configuration). */
const FRIGATE_DEFAULTS: FrigateConfig = {
  enabled: false,
  host: '',
  port: 5000,
  https: false,
  verifySsl: false,
  username: '',
  instance: '',
  streamFps: 5,
};

/** Connection to Frigate; its cameras appear next to those of the Surveillance Station. */
export function FrigateCard({ draft, setDraft }: Pick<TabProps, 'draft' | 'setDraft'>) {
  const status = useStore((s) => s.status?.frigate);
  const fr = { ...FRIGATE_DEFAULTS, ...draft.frigate };
  const setFr = sectionSetter({ ...draft, frigate: fr }, setDraft, 'frigate');

  return (
    <Card title="Frigate" right={<Toggle checked={fr.enabled} onChange={(v) => setFr({ enabled: v })} label="Frigate" />}>
      {status?.error && fr.enabled && <p className="text-sm text-rose-400 mb-3">{status.error}</p>}
      {status?.connected && fr.enabled && (
        <p className="text-sm text-emerald-300 mb-3">{t('settings.connection.frigateConnected', { count: status.cameras })}</p>
      )}
      <div className={`grid sm:grid-cols-2 gap-4 ${dimUnless(fr.enabled)}`}>
        <Field label={t('settings.connection.frigateHostIp')}>
          <input className="field" value={fr.host} placeholder="192.168.1.50" onChange={(e) => setFr({ host: e.target.value })} />
        </Field>
        <Field label={t('common.port')} hint={t('settings.connection.frigatePortHint')}>
          <NumInput value={fr.port} onChange={(v) => setFr({ port: v ?? (fr.https ? 8971 : 5000) })} />
        </Field>
        <Field label={t('settings.connection.frigateInstance')} hint={t('settings.connection.frigateInstanceHint')}>
          <input
            className="field"
            value={fr.instance}
            placeholder="frigate.0"
            onChange={(e) => setFr({ instance: e.target.value.trim() })}
          />
        </Field>
        <Field label={t('settings.connection.frigateLiveFps')}>
          <NumInput value={fr.streamFps} onChange={(v) => setFr({ streamFps: v ?? 5 })} />
        </Field>
        <Field label={t('settings.connection.username')} hint={t('settings.connection.frigateLoginHint')}>
          <input className="field" autoComplete="off" value={fr.username} onChange={(e) => setFr({ username: e.target.value })} />
        </Field>
        <Field label={t('settings.connection.password')} hint={fr.passwordSet ? t('settings.connection.savedLeaveBlankToKeep') : undefined}>
          <SecretInput value={fr.password ?? ''} isSet={fr.passwordSet} onChange={(password) => setFr({ password })} />
        </Field>
      </div>
      <div className={`mt-2 grid sm:grid-cols-2 gap-x-8 ${dimUnless(fr.enabled)}`}>
        <Switch label={t('common.useHttps')} checked={fr.https} onChange={(v) => setFr({ https: v })} />
        <Switch label={t('settings.connection.verifyCertificate')} checked={fr.verifySsl} onChange={(v) => setFr({ verifySsl: v })} />
      </div>
    </Card>
  );
}
