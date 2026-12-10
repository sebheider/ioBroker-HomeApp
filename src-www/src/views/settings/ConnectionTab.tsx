/**
 * Settings tab "Verbindungen & Zugriff": the data source of the app (the states of this ioBroker or the simulated demo
 * installation) and the camera systems: the Synology Surveillance Station and Frigate (FrigateCard.tsx).
 *
 * HomeApp runs inside the ioBroker web adapter and reads the states directly – there is no ioBroker address
 * or login to configure. Writes use the rights of the user logged in at the web adapter; the write access
 * check below shows which controlled datapoints that user may not change.
 */
import { useStore } from '../../lib/store';
import { t } from '../../lib/i18n';
import { Toggle } from '../../components/ui';
import { Card, Field, NumInput, SecretInput, Switch, WebhookUrls, dimUnless, sectionSetter, type TabProps } from './shared';
import { FrigateCard } from './FrigateCard';
import { WriteAccessCard } from './WriteAccessCard';

/** Status chip of the data source: demo, connected or a problem. */
function SourceChip() {
  const status = useStore((s) => s.status);
  const connected = Boolean(status?.source.connected);
  const label = status?.demo ? t('settings.connection.demo') : connected ? t('settings.connection.connected') : t('common.disconnected');
  return (
    <span className={`chip ${connected ? 'on' : ''}`} style={{ ['--tone' as string]: connected ? '#10b981' : undefined }}>
      {label}
    </span>
  );
}

/**
 * Data source and camera system settings (Surveillance Station incl. the webhook URLs of the cameras, Frigate).
 * `only` shows one of the two parts (the setup assistant asks for them in different steps).
 */
export function ConnectionTab({ draft, setDraft, webhookToken, only }: TabProps & { only?: 'source' | 'surveillance' }) {
  const status = useStore((s) => s.status);
  const ss = draft.surveillance;
  const setSs = sectionSetter(draft, setDraft, 'surveillance');
  const reasonStats = status?.surveillance.reasonStats ?? {};
  // the saved mode decides what the status shows; the write check only makes sense for live data
  const live = Boolean(status && !status.demo);

  return (
    <>
      {only !== 'surveillance' && (
        <Card title="settings.connection.dataSource" right={<SourceChip />}>
          {live && status?.source.error && <p className="text-sm text-rose-400 mb-3">{status.source.error}</p>}
          <div className="grid sm:grid-cols-2 gap-4">
            <Field label="common.connectionMode" hint="settings.connection.liveTheDatapointsOfThis">
              <select
                className="field"
                value={draft.demo ? 'demo' : 'live'}
                onChange={(e) => setDraft({ ...draft, demo: e.target.value === 'demo' })}
              >
                <option value="live">{t('settings.connection.liveIobroker')}</option>
                <option value="demo">{t('settings.connection.demoSampleData')}</option>
              </select>
            </Field>
          </div>
          <p className="text-xs text-muted mt-3">{t('settings.connection.homeappRunsInsideTheIobroker')}</p>
          {live && status?.source.connected && <WriteAccessCard />}
        </Card>
      )}

      {only !== 'source' && (
        <Card
          title={t('settings.connection.synologySurveillanceStation')}
          right={<Toggle checked={ss.enabled} onChange={(v) => setSs({ enabled: v })} label={t('common.surveillanceStation')} />}
        >
          {status?.surveillance.error && ss.enabled && <p className="text-sm text-rose-400 mb-3">{status.surveillance.error}</p>}
          <div className={`grid sm:grid-cols-2 gap-4 ${dimUnless(ss.enabled)}`}>
            <Field label={t('settings.connection.synologyHostIp')}>
              <input className="field" value={ss.host} placeholder="192.168.1.5" onChange={(e) => setSs({ host: e.target.value })} />
            </Field>
            <Field label={t('common.port')} hint={t('settings.connection.dsm5000HttpOr5001')}>
              <NumInput value={ss.port} onChange={(v) => setSs({ port: v ?? 5000 })} />
            </Field>
            <Field label={t('settings.connection.username')} hint={t('settings.connection.accountsWithTwoFactorAuthentication')}>
              <input className="field" autoComplete="off" value={ss.account} onChange={(e) => setSs({ account: e.target.value })} />
            </Field>
            <Field
              label={t('settings.connection.password')}
              hint={ss.passwordSet ? t('settings.connection.savedLeaveBlankToKeep') : undefined}
            >
              <SecretInput value={ss.password} isSet={ss.passwordSet} onChange={(password) => setSs({ password })} />
            </Field>
            <Field label={t('settings.connection.eventPollingIntervalSeconds')}>
              <NumInput value={ss.pollSeconds} onChange={(v) => setSs({ pollSeconds: v ?? 5 })} />
            </Field>
            <Field label={t('settings.connection.twoFactorCodeRequiredOnce')} hint={t('settings.connection.forAccountsWithTwoFactor')}>
              <input
                className="field tabular-nums tracking-widest"
                inputMode="numeric"
                autoComplete="one-time-code"
                maxLength={8}
                placeholder="123456"
                value={ss.otp ?? ''}
                onChange={(e) => setSs({ otp: e.target.value.replace(/\D/g, '') })}
              />
            </Field>
            {ss.deviceIdSet && (
              <div className="sm:col-span-2 flex flex-wrap items-center gap-3 rounded-2xl border border-emerald-400/30 bg-emerald-500/10 px-3 py-2 text-sm">
                <span className="text-emerald-300">{t('settings.connection.appRegisteredAsADevice')}</span>
                <button
                  className={`btn !py-1 !text-xs ml-auto ${ss.resetDeviceId ? 'primary' : ''}`}
                  onClick={() => setSs({ resetDeviceId: !ss.resetDeviceId })}
                >
                  {ss.resetDeviceId ? t('settings.connection.resetWhenSaved') : t('settings.connection.resetRegistration')}
                </button>
              </div>
            )}
            <Field label={t('settings.connection.perCameraCooldownSeconds')} hint={t('settings.connection.preventsRepeatedPopUps')}>
              <NumInput value={ss.motionCooldownSeconds} onChange={(v) => setSs({ motionCooldownSeconds: v ?? 60 })} />
            </Field>
            <Field label={t('settings.connection.recordingTypeNormalMotion')} hint={t('settings.connection.n2Motion3Alarm9')}>
              <input className="field" value={ss.eventReasons} onChange={(e) => setSs({ eventReasons: e.target.value })} />
            </Field>
            <Field
              label={t('settings.connection.recordingTypeAdvancedDetectionPerson')}
              hint={t('settings.connection.defaultIs7AnalyticsChange')}
            >
              <input className="field" value={ss.peopleReasons ?? ''} onChange={(e) => setSs({ peopleReasons: e.target.value })} />
            </Field>
            {/* diagnostics: which reason codes the station actually delivered */}
            <div className="sm:col-span-2 text-xs text-muted">
              <span className="font-semibold text-fg">{t('settings.connection.recentlySeenEventTypes')} </span>
              {Object.keys(reasonStats).length === 0
                ? t('settings.connection.noneYetCamerasWithContinuous')
                : Object.entries(reasonStats).map(([r, s]) => (
                    <span key={r} className="chip !cursor-default ml-1">
                      {t('common.type')} {r || '–'}: {s.count}×
                    </span>
                  ))}
            </div>
          </div>
          <div className={`mt-2 grid sm:grid-cols-2 gap-x-8 ${dimUnless(ss.enabled)}`}>
            <Switch label={t('common.useHttps')} checked={ss.https} onChange={(v) => setSs({ https: v })} />
            <Switch label={t('settings.connection.verifyCertificate')} checked={ss.verifySsl} onChange={(v) => setSs({ verifySsl: v })} />
          </div>
          <div className="mt-4 rounded-2xl border border-line p-3 text-xs text-muted">
            <div className="font-semibold text-fg mb-1">{t('settings.connection.motionNotificationsViaWebhookRecommended')}</div>
            {t('settings.connection.inSurveillanceStationCreate')} <b>{t('settings.connection.perCameraAndType')}</b>{' '}
            {t('settings.connection.anActionRuleTriggerMotion')} <i>{t('common.cameras')}</i>.
            <WebhookUrls camera={t('settings.connection.cameraPlaceholder')} token={webhookToken} />
          </div>
        </Card>
      )}

      {only !== 'source' && <FrigateCard draft={draft} setDraft={setDraft} />}
    </>
  );
}
