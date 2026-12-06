import { t } from '../../lib/i18n';
/** Settings tab "Hilfe": short user guide with first steps, tips and troubleshooting. */
import { BookOpen, Bug, ExternalLink } from 'lucide-react';
import { VERSION } from '../../lib/version';
import { Card } from './shared';

const REPO = 'https://github.com/sebheider/ioBroker-HomeApp';

/** Questions and answers of the troubleshooting list. */
const FAQ: { q: string; a: string }[] = [
  {
    q: 'Die App zeigt nur Beispieldaten (Demo-Modus).',
    a: 'Unter „Verbindungen & Zugriff“ Benutzer und Passwort eines ioBroker-Benutzers eintragen und speichern. Läuft der web-Adapter ohne Anmeldung, bleiben die Felder leer.',
  },
  {
    q: 'Werte aktualisieren sich nicht oder Schalten funktioniert nicht.',
    a: 'Prüfen, ob der eingetragene ioBroker-Benutzer die Datenpunkte lesen und schreiben darf. Im Gerät unter „Geräte“ kontrollieren, ob die richtigen Datenpunkte zugeordnet sind.',
  },
  {
    q: 'Ein Gerät fehlt.',
    a: 'Unter „Geräte“ die Gerätesuche starten oder das Gerät von Hand anlegen und Datenpunkte zuordnen. Danach unter „Seiten & Reihenfolge“ prüfen, ob es ausgeblendet ist.',
  },
  {
    q: 'Wo finde ich Fehlermeldungen?',
    a: 'HomeApp läuft im Prozess des ioBroker-Adapters web. Meldungen stehen deshalb im ioBroker-Log der web-Instanz.',
  },
  {
    q: 'Wie installiere ich HomeApp als App auf dem Tablet?',
    a: 'Über HTTPS im Browsermenü „App installieren“ bzw. „Zum Startbildschirm hinzufügen“ wählen. Details stehen unter „Allgemein & App“.',
  },
  {
    q: 'Werden meine Einstellungen gesichert?',
    a: 'Einstellungen, Verlauf und Module liegen im Datenordner der Adapterinstanz (iobroker-data/homeapp.0) und sind im ioBroker-Backup enthalten.',
  },
];

/** Built-in help: first steps, where to find which setting and answers to common problems. */
export function HelpTab() {
  return (
    <>
      <Card title={t("Erste Schritte")}>
        <ol className="list-decimal pl-5 space-y-2 text-sm">
          <li><b>{t("Verbindungen & Zugriff")}</b>{t(": ioBroker-Benutzer eintragen, damit echte Werte statt Demodaten erscheinen.")}</li>
          <li><b>{t("Räume")}</b>{t(": Räume anlegen und Etagen zuordnen.")}</li>
          <li><b>{t("Geräte")}</b>{t(": Geräte suchen lassen, Datenpunkte prüfen und Räumen zuordnen.")}</li>
          <li><b>{t("Szenen")}</b>{t(": häufige Abläufe auf einen Tipp legen.")}</li>
          <li><b>{t("Anzeige & Bedienung")}</b>{t(": Design, Menü und Kioskmodus für dieses Gerät festlegen.")}</li>
        </ol>
        <p className="text-xs text-muted mt-3">{t("Änderungen gelten für alle Geräte und werden mit „Speichern“ übernommen. Ausnahme: „Anzeige & Bedienung“ wirkt sofort und nur auf diesem Gerät.")}</p>
      </Card>

      <Card title={t("Tipps")}>
        <ul className="list-disc pl-5 space-y-2 text-sm">
          <li>{t("Mit dem Suchfeld „Bereich finden …“ springst du schnell zu jedem Einstellungsbereich.")}</li>
          <li>{t("Funktionen wie Kameras, Wetter, Spotify oder 3D-Drucker sind optional und lassen sich unter")}{' '}<b>{t("Module")}</b>{' '}{t("ausblenden.")}</li>
          <li>{t("Für ein Wandtablet: Kioskmodus, Nachtabdunkelung und Bildschirmschoner unter")}{' '}<b>{t("Anzeige & Bedienung")}</b>{t("; Präsenz- und Lichtsensoren am Raspberry Pi unter")}{' '}<b>{t("Kiosk-Sensoren")}</b>.</li>
          <li>{t("Für den Zugriff von unterwegs im web-Adapter HTTPS und die Anmeldung aktivieren.")}</li>
        </ul>
      </Card>

      <Card title={t("Häufige Fragen")}>
        <div className="space-y-2">
          {FAQ.map(({ q, a }) => (
            <details key={q} className="rounded-lg border border-white/10 px-3 py-2">
              <summary className="cursor-pointer text-sm font-medium">{t(q)}</summary>
              <p className="text-sm text-muted mt-2">{t(a)}</p>
            </details>
          ))}
        </div>
      </Card>

      <Card title={t("Weitere Hilfe")}>
        <div className="flex flex-wrap gap-2">
          <a className="btn" href={`${REPO}/blob/main/docs/de/README.md`} target="_blank" rel="noreferrer"><BookOpen size={15} />{' '}{t("Anleitung")}</a>
          <a className="btn" href={`${REPO}/blob/main/docs/MODULES.md`} target="_blank" rel="noreferrer"><ExternalLink size={15} />{' '}{t("Eigene Module")}</a>
          <a className="btn" href={`${REPO}/issues`} target="_blank" rel="noreferrer"><Bug size={15} />{' '}{t("Problem melden")}</a>
        </div>
        <p className="text-xs text-muted mt-3">{t("HomeApp Version")}{' '}{VERSION}</p>
      </Card>
    </>
  );
}
