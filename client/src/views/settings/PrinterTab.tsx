import { t } from '../../lib/i18n';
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

const POSITIONS: { value: PopupPosition; label: string }[] = [
  { value: 'corner', label: 'Klein in der Ecke' },
  { value: 'center', label: 'Mittig (über der App)' },
];
const TYPES: { value: PrinterType; label: string }[] = [
  { value: 'octoprint', label: 'OctoPrint (Prusa, Creality, Voron …)' },
  { value: 'bambu', label: 'Bambu Lab (lokal, Entwicklermodus)' },
];
const BAMBU_CAMERAS: { value: BambuCamera; label: string }[] = [
  { value: 'auto', label: 'Automatisch (nach Modell)' },
  { value: 'jpeg', label: 'Einzelbilder – A1, A1 mini, P1P, P1S' },
  { value: 'rtsp', label: 'RTSP-Video über ffmpeg – X1, H2, P2S' },
  { value: 'url', label: 'Eigene MJPEG-Adresse (z. B. go2rtc)' },
  { value: 'off', label: 'Keine Kamera' },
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
      <Card title={t("3D-Drucker")} right={<Toggle checked={op.enabled} onChange={(v) => set({ enabled: v })} label={t("3D-Drucker")} />}>
        {live && (
          status.connected ? (
            <p className="text-sm text-emerald-400 mb-3">{printer?.user ? t('✓ Verbunden als {account}', { account: printer.user }) : t('✓ Verbunden')}{printer?.version ? ` · ${printer.version}` : ''}{printer?.name ? ` · ${printer.name}` : ''}
            </p>
          ) : (
            <p className="text-sm text-rose-400 mb-3">{status.error ?? t('Verbindet …')}</p>
          )
        )}
        {status?.demo && <p className="text-sm text-muted mb-3">{t("Im Demo-Modus zeigt die App einen simulierten Drucker, solange keiner eingerichtet ist.")}</p>}
        <div className={`grid sm:grid-cols-2 gap-4 mb-4 ${dimUnless(op.enabled)}`}>
          <Field label={t("Druckertyp")} hint={bambu ? t('Verbindet sich direkt mit dem Drucker im lokalen Netz – ohne Bambu-Cloud.') : t('Verbindet sich mit OctoPrint (OctoPi) über dessen REST-API.')}>
            <select className="field" value={type} onChange={(e) => set({ type: e.target.value as PrinterType })}>
              {TYPES.map((type) => <option key={type.value} value={type.value}>{t(type.label)}</option>)}
            </select>
          </Field>
          <Field label={t("Anzeigename")} hint={bambu ? t('Leer = Modell des Druckers (z. B. Bambu Lab P1S).') : t('Leer = Name aus OctoPrint (Einstellungen → Darstellung).')}>
            <input className="field" value={op.name} maxLength={80} placeholder={printer?.name && printer.name !== 'OctoPrint' ? printer.name : bambu ? t('z. B. Bambu Lab P1S') : t('z. B. Prusa MK4')} onChange={(e) => set({ name: e.target.value })} />
          </Field>
        </div>
        {bambu ? <BambuFields bb={bb} set={setBambu} enabled={op.enabled} /> : (
        <>
        <div className={`grid sm:grid-cols-2 gap-4 ${dimUnless(op.enabled)}`}>
          <Field label={t("Host / IP von OctoPrint")} hint={t("Eine kopierte Adresse wie http://octopi.local:5000 wird automatisch zerlegt.")}>
            <input className="field" value={op.host} placeholder="192.168.1.20" onChange={(e) => set({ host: e.target.value })} />
          </Field>
          <Field label={t("Port")} hint={t("OctoPi: 80 (HTTP) oder 443 (HTTPS); OctoPrint ohne Proxy: 5000")}>
            <NumInput value={op.port} onChange={(v) => set({ port: v ?? 80 })} />
          </Field>
          {/* the stored key is never sent to the browser; an empty field keeps it */}
          <Field
            label={t("API-Key (Application Key)")}
            hint={`${op.apiKeySet ? `${t('Gespeichert – leer lassen, um ihn zu behalten.')} ` : ''}${t('In OctoPrint unter Einstellungen → Application Keys für einen Benutzer erzeugen. Benötigt mindestens die Rechte „Status“ und „Webcam“, für Name und Webcam-Adresse zusätzlich „Einstellungen lesen“.')}`}
          >
            <SecretInput mono mask={LONG_MASK} value={op.apiKey} isSet={op.apiKeySet} onChange={(apiKey) => set({ apiKey })} />
          </Field>
          <Field label={t("Abfrage-Intervall (Sekunden)")} hint={t("Wie oft Zustand, Fortschritt und Temperaturen gelesen werden (2–60).")}>
            <NumInput value={op.pollSeconds} onChange={(v) => set({ pollSeconds: v ?? 5 })} />
          </Field>
        </div>
        <div className={`mt-2 grid sm:grid-cols-2 gap-x-8 ${dimUnless(op.enabled)}`}>
          <Switch label={t("HTTPS verwenden")} checked={op.https} onChange={(v) => set({ https: v })} />
          <Switch label={t("Zertifikat prüfen (aus bei selbstsigniert)")} checked={op.verifySsl} onChange={(v) => set({ verifySsl: v })} />
        </div>
        </>
        )}
      </Card>

      <Card title={t("Webcam")}>
        <div className="grid sm:grid-cols-2 gap-4">
          <Switch label={t("Webcam als Live-Video anzeigen (flüssig, MJPEG)")} checked={op.webcamLive !== false} onChange={(v) => set({ webcamLive: v })} />
          <Field label={t("Webcam-Bild in der App aktualisieren (Sekunden)")} hint={op.webcamLive !== false ? t('Gilt nur, solange das Live-Video nicht verfügbar ist.') : undefined}>
            <NumInput value={op.webcamRefreshSeconds} onChange={(v) => set({ webcamRefreshSeconds: v ?? 2 })} />
          </Field>
          {bambu ? (
            <>
              <Field label={t("Kamera des Druckers")} hint={t(CAMERA_HINT[bb.camera])}>
                <select className="field" value={bb.camera} onChange={(e) => setBambu({ camera: e.target.value as BambuCamera })}>
                  {BAMBU_CAMERAS.map((c) => <option key={c.value} value={c.value}>{t(c.label)}</option>)}
                </select>
              </Field>
              {bb.camera === 'url' && (
                <Field label={t("Adresse des Kamera-Streams")} hint={t("MJPEG-Stream oder Standbild, z. B. von go2rtc: http://192.168.1.10:1984/api/stream.mjpeg?src=bambu")}>
                  <input className="field" value={bb.streamUrl} placeholder="http://…" onChange={(e) => setBambu({ streamUrl: e.target.value })} />
                </Field>
              )}
            </>
          ) : (
            <>
              <Field label={t("Adresse des Standbilds (optional)")} hint={t("Leer = automatisch aus den Webcam-Einstellungen von OctoPrint (OctoPi: /webcam/?action=snapshot). Relative Adressen beziehen sich auf OctoPrint.")}>
                <input className="field" value={op.snapshotUrl} placeholder={t("automatisch")} onChange={(e) => set({ snapshotUrl: e.target.value })} />
              </Field>
              <Field label={t("Adresse des Live-Streams (optional, MJPEG)")} hint={t("Leer = automatisch (OctoPi: /webcam/?action=stream).")}>
                <input className="field" value={op.streamUrl} placeholder={t("automatisch")} onChange={(e) => set({ streamUrl: e.target.value })} />
              </Field>
            </>
          )}
        </div>
        {status?.enabled && status.connected && printer?.webcam.available && (
          <div className="mt-4">
            <div className="lbl">{t("Aktuelles Bild (gespeicherte Einstellungen)")}</div>
            <PrinterWebcam className="aspect-video w-full max-w-sm rounded-xl" />
          </div>
        )}
      </Card>

      <Card title={t("Übersicht & Einblendungen")}>
        <p className="text-sm text-muted mb-3">{t("Solange gedruckt wird, zeigt die Übersicht den Fortschritt, und das Webcam-Bild wird auf allen Geräten regelmäßig eingeblendet. Je Browser lässt sich die Einblendung bis zum Ende des aktuellen Drucks ausblenden; Kamera-Einblendungen bei Bewegung haben immer Vorrang.")}</p>
        <Switch label={t("Auf der Übersicht anzeigen, solange gedruckt wird")} checked={op.dashboard} onChange={(v) => set({ dashboard: v })} />
        <Switch label={t("Webcam-Bild regelmäßig einblenden, solange gedruckt wird")} checked={op.popup} onChange={(v) => set({ popup: v })} />
        <div className={`grid sm:grid-cols-2 gap-4 mt-2 ${dimUnless(op.popup || op.popupOnFinish)}`}>
          <div className={dimUnless(op.popup)}>
            <Field label={t("Einblenden alle (Minuten)")} hint={t("Das erste Bild erscheint diese Zeit nach dem Druckstart (1–240).")}>
              <NumInput value={op.popupMinutes} onChange={(v) => set({ popupMinutes: v ?? 15 })} />
            </Field>
          </div>
          <Field label={t("Anzeigedauer (Sekunden)")}>
            <NumInput value={op.popupSeconds} onChange={(v) => set({ popupSeconds: v ?? 20 })} />
          </Field>
        </div>
        <div className="mt-2">
          <Switch label={t("Einblenden, wenn der Druck fertig ist, abgebrochen wird oder mit Fehler endet")} checked={op.popupOnFinish} onChange={(v) => set({ popupOnFinish: v })} />
        </div>
        <div className={`grid sm:grid-cols-2 gap-4 mt-2 ${dimUnless(op.popup || op.popupOnFinish)}`}>
          <Field label={t("Position")}>
            <select className="field" value={op.popupPosition} onChange={(e) => set({ popupPosition: e.target.value as PopupPosition })}>
              {POSITIONS.map((p) => <option key={p.value} value={p.value}>{t(p.label)}</option>)}
            </select>
          </Field>
          <Field label={t("Größe")}>
            <select className="field" value={op.popupSize} onChange={(e) => set({ popupSize: e.target.value as PopupSize })}>
              {POPUP_SIZES.map((s) => <option key={s.value} value={s.value}>{t(s.label)}</option>)}
            </select>
          </Field>
        </div>
        <button
          className="btn mt-4"
          disabled={!status?.enabled}
          title={status?.enabled ? undefined : t('Erst nach dem Speichern einer Druckerverbindung verfügbar')}
          onClick={() => preview({ id: `preview-${Date.now()}`, ts: Date.now(), reason: 'preview', jobId: null }, { position: op.popupPosition, size: op.popupSize })}
        >
          <Eye size={15} />{' '}{t("Vorschau anzeigen")}</button>
      </Card>
    </>
  );
}

const CAMERA_HINT: Record<BambuCamera, string> = {
  auto: 'X1, H2 und P2S liefern ein RTSP-Video (am Drucker „LAN-Liveview“ einschalten), A1 und P1 etwa ein Bild pro Sekunde.',
  jpeg: 'Etwa ein Bild pro Sekunde über Port 6000 (A1, A1 mini, P1P, P1S).',
  rtsp: 'RTSPS-Video über Port 322, umgewandelt von ffmpeg auf dem Server. Am Drucker „LAN-Liveview“ einschalten.',
  url: 'Der Server liest die angegebene Adresse (z. B. ein go2rtc, das die Druckerkamera bereits abgreift).',
  off: 'Es wird kein Webcam-Bild angezeigt.',
};

/** Connection of a Bambu Lab printer: IP, serial number, access code and whether it may be controlled. */
function BambuFields({ bb, set, enabled }: { bb: BambuConfig; set: (p: Partial<BambuConfig>) => void; enabled: boolean }) {
  return (
    <div className={dimUnless(enabled)}>
      <p className="text-sm text-muted mb-3">{t("Am Drucker unter Einstellungen → Netzwerk den")}{' '}<b>{t("LAN-Modus")}</b>{' '}{t("und den")}{' '}<b>{t("Entwicklermodus")}</b>{' '}{t("einschalten; dort stehen auch IP-Adresse und Zugangscode. Die Seriennummer steht unter Einstellungen → Gerät (oder in Bambu Studio / Handy-App).")}</p>
      <div className="grid sm:grid-cols-2 gap-4">
        <Field label={t("IP-Adresse des Druckers")} hint={t("Am besten im Router eine feste IP vergeben.")}>
          <input className="field" value={bb.host} placeholder="192.168.1.50" onChange={(e) => set({ host: e.target.value })} />
        </Field>
        <Field label={t("Seriennummer")} hint={t("z. B. 01P00A123456789 – wird für die MQTT-Themen gebraucht.")}>
          <input className="field font-mono uppercase" value={bb.serial} placeholder="01P00A…" maxLength={40} onChange={(e) => set({ serial: e.target.value })} />
        </Field>
        {/* the stored code is never sent to the browser; an empty field keeps it */}
        <Field label={t("Zugangscode (LAN Access Code)")} hint={`${bb.accessCodeSet ? `${t('Gespeichert – leer lassen, um ihn zu behalten.')} ` : ''}${t('8-stelliger Code aus den Netzwerk-Einstellungen des Druckers; er ändert sich, wenn der LAN-Modus neu eingeschaltet wird.')}`}>
          <SecretInput mono value={bb.accessCode} isSet={bb.accessCodeSet} onChange={(accessCode) => set({ accessCode })} />
        </Field>
      </div>
      <div className="mt-2">
        <Switch label={t("Steuerung in der App erlauben (Pause, Fortsetzen, Abbrechen, Licht, Geschwindigkeit)")} checked={bb.controls} onChange={(v) => set({ controls: v })} />
      </div>
    </div>
  );
}
