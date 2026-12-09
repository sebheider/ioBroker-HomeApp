/**
 * Settings tab "3D-Drucker": kind of printer (OctoPrint or Bambu Lab via the local developer API), its
 * connection, webcam, overview display and the webcam pop-ups.
 */
import { Eye } from 'lucide-react';
import { useStore } from '../../lib/store';
import type { BambuCamera, BambuConfig, PopupPosition, PopupSize, PrinterType } from '../../lib/types';
import { Toggle } from '../../components/ui';
import { PrinterWebcam } from '../../components/Printer';
import { Card, Field, LONG_MASK, NumInput, POPUP_SIZES, SecretInput, Switch, dimUnless, sectionSetter, type TabProps } from './shared';
import { t } from '../../lib/i18n';

const POSITIONS: { value: PopupPosition; label: string }[] = [
  { value: 'corner', label: 'common.smallInTheCorner' },
  { value: 'center', label: 'common.centeredOverTheApp' },
];
const TYPES: { value: PrinterType; label: string }[] = [
  { value: 'octoprint', label: 'settings.printer.octoprintPrusaCrealityVoron' },
  { value: 'bambu', label: 'settings.printer.bambuLabLocalDeveloperMode' },
];
const BAMBU_CAMERAS: { value: BambuCamera; label: string }[] = [
  { value: 'auto', label: 'settings.printer.automaticByModel' },
  { value: 'jpeg', label: 'settings.printer.stillImagesA1A1Mini' },
  { value: 'rtsp', label: 'settings.printer.rtspVideoViaFfmpegX1' },
  { value: 'url', label: 'settings.printer.customMjpegAddressEG' },
  { value: 'off', label: 'settings.printer.noCamera' },
];
const BAMBU_DEFAULTS: BambuConfig = { host: '', serial: '', camera: 'auto', streamUrl: '', controls: true };

/** Tab "3D-Drucker": OctoPrint or Bambu Lab connection, webcam and what the app shows while printing. */
export function PrinterTab({ draft, setDraft }: TabProps) {
  const op = draft.octoprint;
  const set = sectionSetter(draft, setDraft, 'octoprint');
  const bb = draft.bambu ?? BAMBU_DEFAULTS;
  const setBambu = (p: Partial<BambuConfig>) => setDraft({ ...draft, bambu: { ...bb, ...p } });
  const type = op.type ?? 'octoprint';
  const bambu = type === 'bambu';
  const status = useStore((s) => s.status?.printer);
  const printer = useStore((s) => s.printer);
  const preview = useStore((s) => s.showPrinterPopup);
  // the status belongs to the saved settings: only shown while the saved kind is the one selected
  const live = status?.enabled && !status.demo && (printer?.kind ?? 'octoprint') === type;

  return (
    <>
      <Card
        title={t('common.n3dPrinter')}
        right={<Toggle checked={op.enabled} onChange={(v) => set({ enabled: v })} label={t('common.n3dPrinter')} />}
      >
        {live &&
          (status.connected ? (
            <p className="text-sm text-emerald-400 mb-3">
              {printer?.user ? t('common.connectedAsAccount', { account: printer.user }) : t('common.connected')}
              {printer?.version ? ` · ${printer.version}` : ''}
              {printer?.name ? ` · ${printer.name}` : ''}
            </p>
          ) : (
            <p className="text-sm text-rose-400 mb-3">{status.error ?? t('common.connecting')}</p>
          ))}
        {status?.demo && <p className="text-sm text-muted mb-3">{t('settings.printer.inDemoModeTheApp')}</p>}
        <div className={`grid sm:grid-cols-2 gap-4 mb-4 ${dimUnless(op.enabled)}`}>
          <Field
            label={t('settings.printer.printerType')}
            hint={bambu ? t('settings.printer.connectsDirectlyToThePrinter') : t('settings.printer.connectsToOctoprintOctopiThrough')}
          >
            <select className="field" value={type} onChange={(e) => set({ type: e.target.value as PrinterType })}>
              {TYPES.map((type) => (
                <option key={type.value} value={type.value}>
                  {t(type.label)}
                </option>
              ))}
            </select>
          </Field>
          <Field
            label={t('common.displayName')}
            hint={bambu ? t('settings.printer.blankPrinterModelEG') : t('settings.printer.blankNameFromOctoprintSettings')}
          >
            <input
              className="field"
              value={op.name}
              maxLength={80}
              placeholder={
                printer?.name && printer.name !== 'OctoPrint'
                  ? printer.name
                  : bambu
                    ? t('settings.printer.eGBambuLabP1s')
                    : t('settings.printer.eGPrusaMk4')
              }
              onChange={(e) => set({ name: e.target.value })}
            />
          </Field>
        </div>
        {bambu ? (
          <BambuFields bb={bb} set={setBambu} enabled={op.enabled} />
        ) : (
          <>
            <div className={`grid sm:grid-cols-2 gap-4 ${dimUnless(op.enabled)}`}>
              <Field label={t('settings.printer.octoprintHostIp')} hint={t('settings.printer.aPastedAddressSuchAs')}>
                <input className="field" value={op.host} placeholder="192.168.1.20" onChange={(e) => set({ host: e.target.value })} />
              </Field>
              <Field label={t('common.port')} hint={t('settings.printer.octopi80HttpOr443')}>
                <NumInput value={op.port} onChange={(v) => set({ port: v ?? 80 })} />
              </Field>
              {/* the stored key is never sent to the browser; an empty field keeps it */}
              <Field
                label={t('settings.printer.apiKeyApplicationKey')}
                hint={(op.apiKeySet ? t('common.savedLeaveBlankToKeep') + ' ' : '') + t('settings.printer.createThisForAUser')}
              >
                <SecretInput mono mask={LONG_MASK} value={op.apiKey} isSet={op.apiKeySet} onChange={(apiKey) => set({ apiKey })} />
              </Field>
              <Field label={t('common.pollingIntervalSeconds')} hint={t('settings.printer.howOftenToReadStatus')}>
                <NumInput value={op.pollSeconds} onChange={(v) => set({ pollSeconds: v ?? 5 })} />
              </Field>
            </div>
            <div className={`mt-2 grid sm:grid-cols-2 gap-x-8 ${dimUnless(op.enabled)}`}>
              <Switch label={t('common.useHttps')} checked={op.https} onChange={(v) => set({ https: v })} />
              <Switch
                label={t('settings.printer.verifyCertificateDisableForSelf')}
                checked={op.verifySsl}
                onChange={(v) => set({ verifySsl: v })}
              />
            </div>
          </>
        )}
      </Card>

      <Card title={t('common.webcam')}>
        <div className="grid sm:grid-cols-2 gap-4">
          <Switch
            label={t('settings.printer.showWebcamAsLiveVideo')}
            checked={op.webcamLive !== false}
            onChange={(v) => set({ webcamLive: v })}
          />
          <Field
            label={t('settings.printer.refreshWebcamImageInThe')}
            hint={op.webcamLive !== false ? t('common.onlyAppliesWhileLiveVideo') : undefined}
          >
            <NumInput value={op.webcamRefreshSeconds} onChange={(v) => set({ webcamRefreshSeconds: v ?? 2 })} />
          </Field>
          {bambu ? (
            <>
              <Field label={t('settings.printer.printerCamera')} hint={t(CAMERA_HINT[bb.camera])}>
                <select className="field" value={bb.camera} onChange={(e) => setBambu({ camera: e.target.value as BambuCamera })}>
                  {BAMBU_CAMERAS.map((c) => (
                    <option key={c.value} value={c.value}>
                      {t(c.label)}
                    </option>
                  ))}
                </select>
              </Field>
              {bb.camera === 'url' && (
                <Field label={t('settings.printer.cameraStreamUrl')} hint={t('settings.printer.mjpegStreamOrStillImage')}>
                  <input
                    className="field"
                    value={bb.streamUrl}
                    placeholder="http://…"
                    onChange={(e) => setBambu({ streamUrl: e.target.value })}
                  />
                </Field>
              )}
            </>
          ) : (
            <>
              <Field label={t('settings.printer.stillImageUrlOptional')} hint={t('settings.printer.blankAutomaticFromOctoprintWebcam')}>
                <input
                  className="field"
                  value={op.snapshotUrl}
                  placeholder={t('settings.printer.automatic')}
                  onChange={(e) => set({ snapshotUrl: e.target.value })}
                />
              </Field>
              <Field label={t('settings.printer.liveStreamUrlOptionalMjpeg')} hint={t('settings.printer.blankAutomaticOctopiWebcamAction')}>
                <input
                  className="field"
                  value={op.streamUrl}
                  placeholder={t('settings.printer.automatic')}
                  onChange={(e) => set({ streamUrl: e.target.value })}
                />
              </Field>
            </>
          )}
        </div>
        {status?.enabled && status.connected && printer?.webcam.available && (
          <div className="mt-4">
            <div className="lbl">{t('settings.printer.currentImageSavedSettings')}</div>
            <PrinterWebcam className="aspect-video w-full max-w-sm rounded-xl" />
          </div>
        )}
      </Card>

      <Card title={t('settings.printer.overviewPopUps')}>
        <p className="text-sm text-muted mb-3">{t('settings.printer.whilePrintingTheOverviewShows')}</p>
        <Switch label={t('settings.printer.showOnTheOverviewWhile')} checked={op.dashboard} onChange={(v) => set({ dashboard: v })} />
        <Switch label={t('settings.printer.showWebcamImageRegularlyWhile')} checked={op.popup} onChange={(v) => set({ popup: v })} />
        <div className={`grid sm:grid-cols-2 gap-4 mt-2 ${dimUnless(op.popup || op.popupOnFinish)}`}>
          <div className={dimUnless(op.popup)}>
            <Field label={t('settings.printer.showEveryMinutes')} hint={t('settings.printer.showTheFirstImageThis')}>
              <NumInput value={op.popupMinutes} onChange={(v) => set({ popupMinutes: v ?? 15 })} />
            </Field>
          </div>
          <Field label={t('common.displayDurationSeconds')}>
            <NumInput value={op.popupSeconds} onChange={(v) => set({ popupSeconds: v ?? 20 })} />
          </Field>
        </div>
        <div className="mt-2">
          <Switch
            label={t('settings.printer.showWhenAPrintFinishes')}
            checked={op.popupOnFinish}
            onChange={(v) => set({ popupOnFinish: v })}
          />
        </div>
        <div className={`grid sm:grid-cols-2 gap-4 mt-2 ${dimUnless(op.popup || op.popupOnFinish)}`}>
          <Field label={t('common.position')}>
            <select className="field" value={op.popupPosition} onChange={(e) => set({ popupPosition: e.target.value as PopupPosition })}>
              {POSITIONS.map((p) => (
                <option key={p.value} value={p.value}>
                  {t(p.label)}
                </option>
              ))}
            </select>
          </Field>
          <Field label={t('common.size')}>
            <select className="field" value={op.popupSize} onChange={(e) => set({ popupSize: e.target.value as PopupSize })}>
              {POPUP_SIZES.map((s) => (
                <option key={s.value} value={s.value}>
                  {t(s.label)}
                </option>
              ))}
            </select>
          </Field>
        </div>
        <button
          className="btn mt-4"
          disabled={!status?.enabled}
          title={status?.enabled ? undefined : t('settings.printer.availableAfterSavingAPrinter')}
          onClick={() =>
            preview(
              { id: `preview-${Date.now()}`, ts: Date.now(), reason: 'preview', jobId: null },
              { position: op.popupPosition, size: op.popupSize },
            )
          }
        >
          <Eye size={15} /> {t('common.showPreview')}
        </button>
      </Card>
    </>
  );
}

/** Explanation (catalog key) of each camera source of a Bambu Lab printer. */
const CAMERA_HINT: Record<BambuCamera, string> = {
  auto: 'settings.printer.x1H2AndP2sDeliver',
  jpeg: 'settings.printer.aboutOneImagePerSecond',
  rtsp: 'settings.printer.rtspsVideoViaPort322',
  url: 'settings.printer.theServerReadsTheGiven',
  off: 'settings.printer.noWebcamImageIsShown',
};

/** Connection of a Bambu Lab printer: IP, serial number, access code and whether it may be controlled. */
function BambuFields({ bb, set, enabled }: { bb: BambuConfig; set: (p: Partial<BambuConfig>) => void; enabled: boolean }) {
  return (
    <div className={dimUnless(enabled)}>
      <p className="text-sm text-muted mb-3">
        {t('settings.printer.onThePrinterGoTo')} <b>{t('settings.printer.lanMode')}</b> {t('settings.printer.andThe')}{' '}
        <b>{t('settings.printer.developerMode')}</b> {t('settings.printer.onTheIpAddressAnd')}
      </p>
      <div className="grid sm:grid-cols-2 gap-4">
        <Field label={t('settings.printer.printerIpAddress')} hint={t('settings.printer.itIsBestToAssign')}>
          <input className="field" value={bb.host} placeholder="192.168.1.50" onChange={(e) => set({ host: e.target.value })} />
        </Field>
        <Field label={t('common.serialNumber')} hint={t('settings.printer.eG01p00a123456789RequiredFor')}>
          <input
            className="field font-mono uppercase"
            value={bb.serial}
            placeholder="01P00A…"
            maxLength={40}
            onChange={(e) => set({ serial: e.target.value })}
          />
        </Field>
        {/* the stored code is never sent to the browser; an empty field keeps it */}
        <Field
          label={t('settings.printer.lanAccessCode')}
          hint={(bb.accessCodeSet ? t('common.savedLeaveBlankToKeep') + ' ' : '') + t('settings.printer.n8DigitCodeFromThe')}
        >
          <SecretInput mono value={bb.accessCode} isSet={bb.accessCodeSet} onChange={(accessCode) => set({ accessCode })} />
        </Field>
      </div>
      <div className="mt-2">
        <Switch label={t('settings.printer.allowControlInTheApp')} checked={bb.controls} onChange={(v) => set({ controls: v })} />
      </div>
    </div>
  );
}
