![Logo](../../admin/homeapp.png)

# ioBroker HomeApp – Hilfe

ioBroker HomeApp ist eine integrierte Smart-Home-App für Wandtablets, Handys und PCs. Sie läuft als Erweiterung im ioBroker-Adapter **web** und liest, abonniert und schreibt die ioBroker-Datenpunkte direkt über ihn – ein zusätzlicher Port, Container, Server oder ioBroker-Login ist nicht nötig.

![Übersicht](../screenshots/overview.png)

Diese Anleitung gibt es auch auf [Englisch](../en/README.md).

## Inhalt

- [Voraussetzungen](#voraussetzungen)
- [Installation](#installation)
- [Updates](#updates)
- [Einrichtung](#einrichtung)
- [Datenquellen und Adapter](#datenquellen-und-adapter)
- [Verbindung und Berechtigungen](#verbindung-und-berechtigungen)
- [Sprachen](#sprachen)
- [Bedienung](#bedienung)
- [Web-Komponenten von ioBroker-Adaptern](#web-komponenten-von-iobroker-adaptern)
- [Abfuhrkalender](#abfuhrkalender)
- [Wandtablet und Kiosk](#wandtablet-und-kiosk)
- [Sicherheit](#sicherheit)
- [Daten und Sicherung](#daten-und-sicherung)
- [Fehlerbehebung](#fehlerbehebung)

## Voraussetzungen

| Komponente | Version |
| --- | --- |
| js-controller | ≥ 6.0.11 |
| Admin | ≥ 7.6.20 |
| web | ≥ 9.5.0 |
| Node.js | ≥ 22 |

HomeApp läuft ausschließlich als Erweiterung des web-Adapters; einen eigenständigen Betrieb mit eigenem Port gibt es nicht.

## Installation

Installiere HomeApp aus dem eigenen ioBroker-Repository des Projekts – dann zeigt Admin auch die Updates an. Die Adresse des Repositorys lautet:

```text
https://github.com/sebheider/ioBroker.homeapp/releases/latest/download/homeapp-repository.json
```

### Über die Admin-Oberfläche

1. Öffne **Systemeinstellungen → Repositories**, lege ein Repository mit dem Namen `homeapp` und der Adresse oben an, markiere es als **aktiv** und speichere.
2. Öffne **Adapter**, suche nach **HomeApp** und installiere den Adapter.
3. Lege eine Instanz von **HomeApp** an.

### Über die Kommandozeile

```bash
iobroker repo addset homeapp https://github.com/sebheider/ioBroker.homeapp/releases/latest/download/homeapp-repository.json
iobroker update
iobroker add homeapp
```

### Ohne Internet am ioBroker-Host

Jedes [GitHub-Release](https://github.com/sebheider/ioBroker.homeapp/releases/latest) enthält in seinen Assets die Datei `iobroker.homeapp-<Version>.tgz` mit der fertig gebauten Oberfläche. Kopiere sie auf den Host und installiere sie mit `iobroker url /pfad/zu/iobroker.homeapp-<Version>.tgz` (oder über die Dateiinstallation von Admin); der Dateiname muss so bleiben. Eine solche Installation bekommt erst Update-Hinweise, wenn das Repository eingetragen ist.

Nicht installieren lassen sich der Stand direkt von GitHub (Admin „Installieren aus eigener URL“ mit der Projektadresse) und die Archive **„Source code (zip/tar.gz)“** eines Releases: Ihnen fehlt die gebaute Oberfläche.

<a id="switching-from-homeapp-gui"></a>

### Wechsel von `homeapp-gui`

Frühere Versionen wurden als Adapter `homeapp-gui` installiert (Adresse `/homeapp-gui/`). ioBroker behandelt den umbenannten Adapter `homeapp` als neuen Adapter: Installiere ihn und lege eine Instanz an, wie oben beschrieben. Beim ersten Start übernimmt die neue Instanz Einstellungen, Verlauf und Module aus `iobroker-data/homeapp-gui.<n>` der alten Instanz mit derselben Nummer. Lösche danach die alte Instanz und führe `iobroker del homeapp-gui` aus. Lesezeichen, Apps auf dem Startbildschirm, Kiosk-Adressen, Webhooks und die Spotify-Redirect-URI müssen ab jetzt `/homeapp/` verwenden. Eine von der alten Version gespeicherte ioBroker-Adresse samt Benutzer und Passwort wird nicht mehr verwendet (siehe [Verbindung und Berechtigungen](#verbindung-und-berechtigungen)).

## Updates

Jede Version wird auf npm als `iobroker.homeapp` veröffentlicht und im HomeApp-Repository eingetragen. Ist das Repository aktiv, zeigt Admin unter **Adapter** eine neue Version samt Änderungshinweisen an. Aktualisiere dort oder mit:

```bash
iobroker upgrade homeapp
```

Nach einem Update zeigt die App „Was ist neu?“ an. Einstellungen, Verlauf und installierte Module bleiben erhalten.

Du kommst von einer Version, die noch nach ioBroker-Benutzer und Passwort gefragt hat? Dann ist nichts zu tun: Beim ersten Start entfernt HomeApp die gespeicherte Adresse und die Zugangsdaten und zeigt die Live-Daten dieses ioBroker. Nur ein von dir ausdrücklich gewählter Demo-Modus bleibt eingeschaltet.

<a id="automatic-updates"></a>

### Automatische Updates

Der js-controller kann Updates automatisch installieren. Dafür verwendet er nur das **erste** aktive Repository – das HomeApp-Repository muss also an erster Stelle stehen:

1. Deaktiviere unter **Systemeinstellungen → Repositories** die anderen aktiven Repositories (z. B. **Stable**), aktiviere `homeapp` und aktiviere die anderen danach wieder, sodass `homeapp` an erster Stelle steht. Admin zeigt weiterhin Updates aus allen aktiven Repositories an; automatische Updates betreffen dann nur HomeApp.
2. Schalte in derselben Tabelle **Auto-Upgrade** für das Repository `homeapp` ein und speichere.
3. Lege in den Systemeinstellungen die **Standard-Upgrade-Richtlinie** fest – `patch` (Fehlerbehebungen) oder `minor` (neue Funktionen); `major` kann Handarbeit erfordern und wird nicht empfohlen. Da für automatische Upgrades nur das erste Repository verwendet wird, gilt die Richtlinie nur für HomeApp. (Eine Richtlinie in `system.adapter.homeapp` selbst greift hier nicht, weil jedes Upgrade dieses Objekt aus der neuen `io-package.json` ersetzt.)

`iobroker repo show` listet die aktiven Repositories in ihrer Reihenfolge, ob Auto-Upgrade eingeschaltet ist und die Standard-Richtlinie. Der js-controller sucht bei jeder Aktualisierung des Repositorys nach Upgrades und meldet erfolgreiche und fehlgeschlagene Upgrades als Benachrichtigung.

## Einrichtung

1. Wähle in den Instanzeinstellungen die **Web-Adapter-Instanz** (Standard `web.0`) und speichere. web lädt HomeApp automatisch, ohne Neustart.
2. Öffne HomeApp unter `http(s)://<ioBroker-Host>:<web-Port>/homeapp/` – oder über den Link **HomeApp öffnen** in der Instanzübersicht bzw. die Kachel auf der Startseite von web. Verlangt web eine Anmeldung, meldest du dich auf der Anmeldeseite von web mit deinem ioBroker-Benutzer an.
3. Beim ersten Öffnen startet der **Einrichtungsassistent** (für ioBroker-Administratoren). Er fragt zuerst die Sprache und die Systeme ab, die du hast, und führt dann in der Reihenfolge, in der die Bereiche aufeinander aufbauen, durch die Einrichtung: Verbindung, Gerätesuche, Räume, Zuordnung der Geräte, Szenen und danach die gewählten Funktionen – PV-Anlage, Wetter, Rasenmäher, Lüftung, Surveillance Station und Kameras, Abfuhrkalender, 3D-Drucker, Spotify, Kiosk-Sensoren, Benachrichtigungen und zum Schluss Pushover, das liefert, was die anderen melden. „Speichern & weiter“ speichert jeden Schritt; „Später fortsetzen“ unterbricht, „Ohne Assistent einrichten“ überspringt ihn. Nicht gewählte Module (Wetter, 3D-Drucker, Spotify, Rasenmäher) werden ausgeblendet und lassen sich unter **Einstellungen → Module** wieder einschalten.
4. Den Assistenten startest du jederzeit neu unter **Einstellungen → Allgemein & App** oder **Einstellungen → Hilfe**; bestehende Einstellungen bleiben erhalten und erscheinen in den Schritten. Installationen, die schon Räume oder Geräte hatten, öffnen ihn nicht von selbst.

Jeder Bereich der Einstellungen erklärt in einem Kasten, **wozu er dient**, welcher **Art** er ist (Anbindung, Zuhause, Funktion, nur dieses Gerät oder App), welche **Voraussetzungen** er hat und was **darauf aufbaut** – jeweils mit dem Hinweis, ob es schon eingerichtet ist, und mit einem Klick in den genannten Bereich. **Einstellungen → Hilfe** zeigt die empfohlene Reihenfolge der Einrichtung. Die Sprache wählst du für dieses Gerät unter **Einstellungen → Anzeige & Bedienung**, als Standard für alle Geräte unter **Einstellungen → Allgemein & App** (siehe [Sprachen](#sprachen)).

Alle weiteren Funktionen (Kameras, Wetter, PV-Anlage, Spotify, 3D-Drucker, Rasenmäher, Müllabfuhr, Lüftung, Pushover, Module) richtest du ebenfalls in der App unter **Einstellungen** ein. Gespeicherte Einstellungen gelten für alle Geräte – mit Ausnahme von **Anzeige & Bedienung**: Diese Einstellungen wirken sofort und nur auf dem aktuellen Gerät. Eine Kurzhilfe findest du in der App unter **Einstellungen → Hilfe**.

## Datenquellen und Adapter

HomeApp spricht nicht selbst mit deinen Geräten, sondern nimmt alle Gerätedaten aus ioBroker. Ein Rasenmäher, eine PV-Anlage, eine Wärmepumpe, eine Klimaanlage oder eine Wetterstation erscheint deshalb erst, wenn der **ioBroker-Adapter des Herstellers** installiert ist, läuft und die Datenpunkte liefert. HomeApp selbst ist herstellerunabhängig: Ein Gerät ist ein Typ (z. B. Rasenmäher) plus eine Zuordnung seiner Funktionen (Zustand, Akku, Start …) zu beliebigen ioBroker-Datenpunkten.

### Was braucht einen ioBroker-Adapter?

| Funktion | Datenquelle | Was du brauchst |
| --- | --- | --- |
| Geräte (Licht, Heizung, Rollläden, Schalter, Sensoren, Wärmepumpe, Klimaanlage, Rasenmäher) | ioBroker-Adapter | den Adapter des Herstellers, z. B. `hue`, `hm-rpc`, `daikin-cloud`, `navimow` |
| Szenen | ioBroker-Adapter | die Adapter der geschalteten Geräte |
| PV-Anlage / Energie | ioBroker-Adapter | den Adapter des Wechselrichters bzw. Speichers, z. B. `e3dc-rscp` |
| Benachrichtigungen | ioBroker-Adapter | die Adapter der überwachten Datenpunkte (z. B. Fensterkontakte) |
| Lüftung | teils direkt, teils Adapter | Raumsensoren aus ioBroker-Adaptern oder ein Wanddisplay mit CO₂-Sensor; Außenwerte aus dem Wetter |
| Wetter: Vorhersage und Regenradar | direkt in der App | nichts (Open-Meteo, RainViewer) |
| Wetter: eigene Wetterstation | ioBroker-Adapter (optional) | z. B. `mqtt` (WeatherMan) oder den Adapter deiner Station |
| Kameras | direkt in der App | Zugang zur Synology Surveillance Station und/oder Adresse von Frigate; Erkennungen von Frigate über den Adapter `frigate` |
| 3D-Drucker | direkt in der App | OctoPrint oder Bambu Lab im Netzwerk |
| Spotify | direkt in der App | Spotify-Konto und eigene Spotify-App (Client-ID) |
| Abfuhrkalender | direkt in der App | iCal-/webcal-Adresse oder ICS-Datei |
| Pushover | direkt in der App | Pushover-Konto (der ioBroker-Adapter `pushover` wird nicht gebraucht) |
| Kiosk-Sensoren | direkt in der App | Kiosk-Agent auf dem Raspberry Pi |

In der App siehst du jederzeit, woher die Daten kommen:

- Der **Einrichtungsassistent** teilt die Systeme in „Aus ioBroker – Adapter nötig“ und „Direkt in der App – kein Adapter nötig“, nennt je System den nötigen Adapter und zeigt den Zustand der bekannten Adapter.
- Jeder Bereich der **Einstellungen** nennt in seinem Erklärungskasten die **Datenquelle** (ioBroker-Adapter nötig, direkt in der App, teils/teils oder Einstellung der App) – bei Geräten, PV-Anlage und Wetter mit dem Zustand der bekannten Adapter.
- **Einstellungen → Hilfe → Woher kommen die Daten?** listet alle Bereiche nach ihrer Datenquelle.
- **Einstellungen → Hilfe → Datenquellen & Adapter** listet die Adapter, die die automatische Gerätesuche kennt, mit Bereich, Hersteller, Zustand der Instanz (läuft, gestoppt, nicht installiert) und der Zahl der Geräte, die ihre Daten daraus beziehen – samt Hinweis, was bei einem fehlenden Adapter zu tun ist.
- Die Seiten Rasenmäher und Energie, die Einstellungen PV-Anlage und Wetter sowie der Geräteeditor zeigen unter der Überschrift „Daten aus ioBroker, Adapter …“ mit der Adapterinstanz (z. B. `navimow.0`).
- Die automatische Gerätesuche nennt die Integrationen, aus denen ihr Vorschlag stammt.

### Bekannte Adapter

| Bereich | Hersteller | ioBroker-Adapter |
| --- | --- | --- |
| Rasenmäher | Segway Navimow | `navimow` |
| PV-Anlage | E3/DC | `e3dc-rscp` |
| Wärmepumpe, Klimaanlage | Daikin | `daikin-cloud` |
| Wetterstation | WeatherMan (MQTT) | `mqtt` |
| Licht | Philips Hue | `hue` |
| Heizung, Rollläden, Schalter, Sensoren | Homematic / HomematicIP | `hm-rpc` |

### So sucht die Gerätesuche

1. **Integrationsprofile** reservieren die Datenpunkte zusammengesetzter Geräte – Rasenmäher, PV-Anlage, Wärmepumpe, Klimaanlage mit Sollwerten je Betriebsart, Wetterstation –, die die Standardrollen nicht als Ganzes beschreiben.
2. **Standardrollen und Funktionen** (ioBroker type-detector) entscheiden über alles andere, für jeden Adapter gleich: Licht, Schalter, Thermostate, Rollläden, Sensoren, Klimaanlagen und eine Wetterstation. Übernommen wird nur, was sich bedienen lässt (ein schreibgeschützter Status-Kanal wird kein zweites Gerät). Den Raum liefern Raum-Aufzählungen (`enum.rooms`), Namen nach dem Schema „Etage - Raum - Gerät“ (z. B. „EG - Küche - Rollade“) oder ein Raumwort im Namen; sonst landet das Gerät unter „Sonstiges“.
3. **Hue und Homematic** ergänzen danach nur, was die Rollen nicht beschreiben: die Szenen der Hue-Räume und Geräte ohne passende Rollen.

Jeder Datenpunkt gehört zu genau einem Gerät. Die Szene „Alle Lichter aus“ enthält nur Lichter; ein Schaltaktor oder eine Steckdose zählt als Licht, wenn sie in ioBroker der Funktion „Licht“ (`enum.functions`) zugeordnet ist. Beim erneuten Übernehmen einer Gerätesuche bleiben eingerichtete Geräte unverändert: Ein gefundenes Gerät, dessen Datenpunkte schon ein Gerät nutzt, wird übersprungen.

**Schritt für Schritt:** Bei vielen Geräten lässt sich die Gerätesuche vor dem Start eingrenzen – auf Objekt-Ordner (eine Adapterinstanz wie `hue.0` oder einen Ordner darunter wie `zigbee.0.Kueche`), ioBroker-Räume (`enum.rooms`) und Funktionen (`enum.functions`). Mehrere Einträge einer Art ergänzen sich (Raum A oder Raum B), die Arten schränken sich gegenseitig ein (Ordner `hue.0` im Raum „Küche“). Die Liste zeigt, wie viele Geräte eines Ordners schon eingerichtet sind, so arbeitest du die Installation Teil für Teil ab; jeder Lauf ergänzt nur, und die Szene „Alle Lichter aus“ wächst mit den Lichtern jedes Teils. **Zurücksetzen** neben **Automatisch erkennen** entfernt alle Räume, Geräte und Szenen sowie die Datenpunkte von PV-Anlage und Wetterstation – für einen Neuanfang; verloren ist nichts, bevor du **Speichern** drückst.

### Andere Hersteller

- **Standardrollen:** Die Gerätesuche erkennt Geräte jedes Adapters, der die ioBroker-Standardrollen setzt – Licht, Schalter, Thermostate, Rollläden und Sensoren, Klimaanlagen (Rolle `level.mode.airconditioner`) und lokale Wetterstationen (Messwerte wie `value.temperature`, `value.humidity`, `value.speed.wind`; Internet-Vorhersagen mit Wettersymbol werden nicht als Station übernommen).
- **Von Hand:** Alles andere ordnest du unter **Einstellungen → Geräte**, **PV-Anlage** bzw. **Wetter** zu. Eine PV-Anlage wird nur über bekannte Adapter automatisch gefunden, weil die Rollen dafür nicht eindeutig sind.
- **Aus ioBroker-Adapter übernehmen:** Im Geräteeditor von Rasenmäher, Wärmepumpe und Klimaanlage sucht „ioBroker durchsuchen“ ein passendes Gerät und trägt alle Datenpunkte und Optionen auf einmal ein.
- **Rasenmäher:** Zustände wie `isRunning` (navimow) oder `GOING_HOME` (Husqvarna) erkennt die App. Meldet ein Adapter andere Werte, z. B. Zahlen, ordnest du sie unter **Eigene Zustandswerte** zu (`7:mowing, 1:docked`; Zustände: mowing, returning, paused, docked, charging, idle, mapping, lifted, error, update, selftest, offline). Hat der Adapter statt je einem Knopf pro Befehl einen gemeinsamen Befehlsdatenpunkt, trägst du ihn als **Befehlsdatenpunkt** ein und legst die Werte unter **Befehlswerte** fest (`start:1, pause:2, home:3`; Befehle: start, pause, resume, home, refresh, resetMap).

### Eigene Integrationsprofile

Damit die Gerätesuche einen weiteren Adapter kennt, braucht es keinen Programmcode, sondern ein Integrationsprofil: eine JSON-Datei, die beschreibt, wo der Adapter seine Datenpunkte ablegt. Lege sie im Datenordner der Instanz ab, z. B. `iobroker-data/homeapp.0/profiles/mymower.json`. Ein eigenes Profil mit der `id` eines eingebauten ersetzt dieses; fehlerhafte Profile erscheinen unter **Datenquellen & Adapter**. Beispiel für einen Mäher, dessen Adapter je Gerät einen Ordner mit `status.state` anlegt:

```json
{
  "id": "mymower",
  "categories": ["mower"],
  "vendor": "Mein Mähroboter",
  "adapter": "mymower",
  "units": { "anchor": ["^mymower\\.\\d+\\.[^.]+\\.status\\.state$"], "base": "strip:.status.state" },
  "devices": [
    {
      "type": "mower",
      "id": "mymower_{unit}",
      "name": { "read": "info.name", "fallback": "Rasenmäher" },
      "states": { "state": "status.state", "battery": "status.battery", "command": "control.command" },
      "options": {
        "stateMap": [{ "value": "1", "label": "mowing" }, { "value": "2", "label": "docked" }],
        "commandValues": [{ "value": "start", "label": "1" }, { "value": "home", "label": "3" }]
      }
    }
  ]
}
```

- `categories`: `mower`, `pv`, `heatpump`, `climate`, `weatherStation`; `adapter`: der Name des ioBroker-Adapters (dessen Zustand die Hilfe anzeigt).
- `units`: `anchor` sind reguläre Ausdrücke für Datenpunkte, an denen ein Gerät erkannt wird; `base` bestimmt den Gerätepfad (`parent`, `device` oder `strip:<Endung>`). Alle weiteren Pfade sind relativ dazu; `{instance}.info.connection` meint einen Datenpunkt der Adapterinstanz.
- `devices` erzeugt Geräte (Typ, Datenpunkte, Optionen, Betriebsarten), `energy` die PV-Anlage, `weatherStates` die Wetterstation. Texte dürfen direkt im Profil stehen.

Die eingebauten Profile in [`server/src/integrations/profiles`](../../server/src/integrations/profiles) dienen als Vorlage, das vollständige Format beschreibt [`server/src/integrations/profiles.js`](../../server/src/integrations/profiles.js) bzw. [`engine.js`](../../server/src/integrations/engine.js). Nach dem Speichern eines Profils die web-Instanz neu starten und die Gerätesuche erneut ausführen.

### Ohne ioBroker-Adapter

Einige Funktionen spricht HomeApp direkt an: Internet-Wetter und Regenradar (Open-Meteo, RainViewer), Spotify, 3D-Drucker (OctoPrint, Bambu Lab), Kameras (Synology Surveillance Station, Frigate), Abfuhrkalender (iCal-Adresse oder hochgeladene ICS-Datei), Pushover und die Kiosk-Sensoren. Die Zugangsdaten stehen in den jeweiligen Einstellungen; siehe die Tabelle [Was braucht einen ioBroker-Adapter?](#was-braucht-einen-iobroker-adapter).

## Verbindung und Berechtigungen

HomeApp läuft im web-Adapter und nutzt dessen Verbindung zu ioBroker: Die App liest und abonniert die Datenpunkte, die ihre Konfiguration braucht, und schreibt Befehle direkt – Host, Port, Benutzer oder Passwort für ioBroker gibt es nicht einzustellen. Unter **Einstellungen → Verbindungen & Zugriff** findest du die Datenquelle, die Prüfung der Schreibrechte und die Kamerasysteme Synology Surveillance Station und Frigate.

### Datenquelle

| Datenquelle | Inhalt |
| --- | --- |
| **Live (ioBroker)** | Die Datenpunkte dieses ioBroker. Damit starten neue Installationen. |
| **Demo (Beispieldaten)** | Eine simulierte Beispielinstallation zum Ausprobieren. |

Im Demo-Modus ersetzt die Beispielinstallation Räume, Geräte, Energie, Szenen, Kameras und die Wetterstation. Deine eigene Konfiguration bleibt erhalten und ist wieder da, sobald du auf **Live (ioBroker)** umschaltest und speicherst. Die automatische Geräteerkennung und die Prüfung der Schreibrechte stehen im Demo-Modus nicht zur Verfügung, und Pushover verschickt keine Ereignis-Nachrichten (die Testnachricht funktioniert trotzdem). Der Chip neben der Überschrift zeigt den Zustand: **Demo**, **Verbunden** oder **Getrennt**.

### Schreibrechte

- **Lesen:** HomeApp liest die Datenpunkte, die in der Konfiguration vorkommen, mit den Rechten des web-Adapters.
- **Schreiben** (Geräte schalten, Szenen ausführen, Bedienelemente von Modulen) geschieht mit den Rechten des **am web-Adapter angemeldeten Benutzers**. Läuft web ohne Anmeldung, gilt der in der web-Instanz eingestellte **Standardbenutzer** („Default user“). ioBroker prüft dabei die Gruppenrechte („State permissions → write“) und die Rechte jedes einzelnen Objekts (Besitzer, Besitzergruppe, Andere).

**Schreibrechte prüfen** (Einstellungen → Verbindungen & Zugriff, nur mit Live-Daten) prüft den Benutzer des aktuellen Browsers und zeigt

- den Benutzer mit seinen Gruppen und wie viele gesteuerte Datenpunkte geprüft wurden,
- ob überhaupt eine Gruppe des Benutzers Datenpunkte schreiben darf – falls nicht, schalte das im ioBroker-Admin unter Benutzer/Gruppen ein,
- die Datenpunkte, die dieser Benutzer nicht schreiben darf – meist, weil sie der Administratorgruppe gehören und anderen nur das Lesen erlauben,
- IDs, die es nicht gibt („Nicht gefunden“).

Für gesperrte Datenpunkte bietet die Prüfung zwei Lösungen an:

- **Lösung A (empfohlen):** ein fertiges Skript für den Adapter **javascript**. Lege es als neues Skript an und starte es einmal; es setzt bei genau diesen Datenpunkten das Recht „Andere dürfen schreiben“. Prüfe nach neu hinzugefügten Geräten erneut und führe das Skript noch einmal aus.
- **Lösung B (einfacher, aber weitreichend):** Nimm den Benutzer zusätzlich in die Besitzergruppe dieser Datenpunkte auf. Er hat dann alle Rechte dieser Gruppe, einschließlich Löschen und Anlegen von Objekten.

Scheitert das Schalten eines Geräts mit „Keine Schreibberechtigung für diesen Datenpunkt“, führe diese Prüfung in dem Browser aus, in dem der Fehler aufgetreten ist.

### Einstellungen ändern

Bedienen darf jeder am web-Adapter angemeldete Benutzer, der Datenpunkte schreiben darf – eine seiner Gruppen hat „State permissions → write“. Ein Benutzer ohne dieses Recht darf nur ansehen: HomeApp lehnt für ihn Schalten, Szenen, das Quittieren von Benachrichtigungen und die Bedienelemente von 3D-Drucker, Spotify und Modulen ab, auch bei Geräten, die ioBroker nicht selbst prüft. So zeigt eine web-Instanz ohne Anmeldung HomeApp nur zum Ansehen: Gib ihr einen Standardbenutzer, dessen Gruppen keine Datenpunkte schreiben dürfen. Nur was simuliert ist, bleibt ihm offen: Im Demo-Modus darf er die simulierten Geräte schalten, Szenen auslösen und Benachrichtigungen quittieren – nichts davon erreicht ioBroker –, und den simulierten 3D-Drucker und Spotify-Player bedienen, solange kein echter Drucker und kein Konto eingerichtet ist. Web-Komponenten von Adaptern behalten genau die Rechte, die ioBroker dem Benutzer gibt (siehe [Web-Komponenten von ioBroker-Adaptern](#web-komponenten-von-iobroker-adaptern)). Die Einstellungen für alle Geräte, die eigene Startseite, Module, die Gerätesuche, die Datenpunktsuche und verknüpfte Konten (Spotify) darf nur ein **ioBroker-Administrator** ändern – der Benutzer `admin` oder ein Mitglied der Gruppe „administrator“. Andere Benutzer sehen die Einstellungen schreibgeschützt; **Anzeige & Bedienung** gilt nur für ihr Gerät und bleibt änderbar. Läuft web ohne Anmeldung, gilt der Standardbenutzer von web – ist er kein Administrator, lassen sich die Einstellungen erst nach dem Einschalten der Anmeldung ändern.

### Surveillance Station

Die Synology Surveillance Station richtest du im selben Bereich ein (Host, Port, Konto, Zwei-Faktor-Code, Bewegungs-Webhooks). Kameras, Vorschauen und Einblendungen stellst du unter **Einstellungen → Kameras & Einblendungen** ein.

### Frigate

Ein [Frigate](https://frigate.video)-NVR wird im selben Bereich eingetragen: Host und Port (5000 im lokalen Netz ohne Anmeldung, 8971 mit Benutzer und Passwort über HTTPS). HomeApp liest die Kameraliste aus Frigate, holt die Standbilder (`/api/<Kamera>/latest.jpg`) und zeigt in der Großansicht und in der Einblendung das MJPEG-Livebild, das Frigate in der Auflösung der Erkennung liefert. Die Kameras erscheinen neben denen der Surveillance Station; ihre ID beginnt mit `frigate-`.

Bewegungen und Personen meldet der ioBroker-Adapter `frigate`: Trage dessen Instanz ein (z. B. `frigate.0`), dann lösen `frigate.0.<Kamera>.motion` und `frigate.0.<Kamera>.person` (Anzahl der erkannten Personen) die Einblendungen aus. Unter **Einstellungen → Kameras & Einblendungen** lassen sich pro Kamera andere Datenpunkte eintragen.

## Sprachen

HomeApp gibt es auf Deutsch und Englisch.

| Einstellung | Wo | Gilt für |
| --- | --- | --- |
| **Sprache dieser Oberfläche** – Automatisch / Deutsch / English | Einstellungen → Anzeige & Bedienung | Nur dieses Gerät und diesen Browser. **Automatisch** folgt der Standardsprache der App. |
| **Standardsprache** – Automatisch (Browsersprache) / Deutsch / English | Einstellungen → Allgemein & App | Alle Geräte ohne eigene Sprachwahl sowie Push-Nachrichten. |

Die Sprache der Oberfläche ergibt sich also in dieser Reihenfolge: die auf dem Gerät gewählte Sprache → die Standardsprache der App → die Sprache des Browsers (die erste der im Browser bevorzugten Sprachen, die HomeApp beherrscht, sonst Englisch). Die Wahl eines Geräts wird in seinem Browser gespeichert; löschst du die Browserdaten, steht sie wieder auf **Automatisch**.

- Meldungen des Servers (Fehler, Benachrichtigungen, Hinweise zu Müllabfuhr und Lüftung, Drucker- und Spotify-Zustände) kommen in der Sprache des jeweiligen Browsers an; Datum und Zahlen folgen dessen regionalem Format.
- Push-Nachrichten (Pushover) und andere Texte ohne Browser verwenden die Standardsprache der App. Steht sie auf **Automatisch**, gilt die ioBroker-Systemsprache (Admin → Systemeinstellungen) – Englisch, wenn diese weder Deutsch noch Englisch ist.
- Log-Meldungen von HomeApp (im Log der web-Instanz) sind englisch.

Weitere Sprachen lassen sich über die zentralen Sprachdateien im Repository ergänzen – siehe [Languages](../../README.md#languages) in der Projekt-README.

## Bedienung

- **Übersicht**: Uhrzeit, Wetter, Systemzustand und Hinweise auf einen Blick.
- **Räume, Licht, Klima, Energie**: Geräte nach Raum oder Art bedienen, Verlaufsdiagramme.
- **Szenen**: mehrere Aktionen mit einem Tipp auslösen.
- **Eigene Dashboards**: Widgets frei anordnen.
- **Module**: externe Module erweitern die App, siehe [MODULES.md](../MODULES.md) (englisch).
- **Web-Komponenten**: Ansichten, die ioBroker-Adapter mitbringen, als Widgets der eigenen Dashboards (siehe unten).

## Web-Komponenten von ioBroker-Adaptern

Manche Adapter bringen Web-Komponenten mit: kleine eigene Ansichten, zum Beispiel ping (Geräte), openweathermap (Wetter), echarts (Diagramme), eventlist (Ereignisse), fullcalendar (Kalender) oder flow (Energiefluss). HomeApp zeigt sie als Widgets der eigenen Dashboards:

1. Ein eigenes Dashboard bearbeiten und **Widget hinzufügen** wählen. Der Eintrag **Web-Komponente** listet die Komponenten der installierten Adapter.
2. Ein Tipp auf eine Komponente setzt sie ein, ihre Einstellungen öffnen sich sofort: die Einstellungen, die der Adapter beschreibt (Instanz, Datenpunkt, Farben …). Titel und Rahmen kommen von HomeApp.

So funktioniert es:

- Die Komponenten werden von der Web-Instanz geladen: ihre Dateien aus `/adapter/<adapter>/…`, React für Komponenten, die damit geschrieben sind, aus `/lib/esm/react-19.js` (web 9.2 oder neuer). Es gelten die Dateirechte von ioBroker: Der Benutzer der Web-Instanz (ohne Anmeldung ihr Standardbenutzer) muss die Dateien des Adapters lesen dürfen, sonst meldet das Widget, dass die Komponente nicht geladen werden konnte.
- Alles, was eine Komponente liest oder schreibt, läuft über den Server von HomeApp, mit den Rechten des ioBroker-Benutzers: Datenpunkte und Objekte nur so weit, wie der Benutzer sie lesen oder schreiben darf, Verläufe nur von Datenpunkten, die er lesen darf, Nachrichten an eine Instanz (`sendTo`) nur für Administratoren und Benutzer, deren Gruppe das Recht „sendto“ hat. Passwörter und Geheimnisse in ioBroker-Objekten (verschlüsselte Einstellungen von Instanzen, das Systemgeheimnis, Zertifikate, Passwörter von Benutzern) gibt HomeApp nie an eine Komponente weiter.
- Die Komponenten laufen in der Seite von HomeApp, ohne Sandbox, wie in Admin und vis: nur Adapter installieren, denen man vertraut.
- Während ein Dashboard bearbeitet wird, nehmen die Komponenten keine Eingaben an.
- Der Entwicklungsserver (`npm run dev`) hat kein ioBroker und listet keine Komponenten.

## Abfuhrkalender

HomeApp erinnert am Vorabend und am Abholtag an die Tonnen. Die Termine kommen aus dem Abfuhrkalender deiner Gemeinde – ohne ioBroker-Adapter. Unter **Einstellungen → Müllabfuhr** wählst du die Quelle:

- **Kalender-Adresse:** den iCal-/webcal-Link („Kalender abonnieren“) des Entsorgers einfügen und **Testen**. HomeApp lädt den Kalender alle 6 Stunden neu und hält die Termine vor, falls das Internet ausfällt.
- **ICS-Datei hochladen:** die .ics-Datei des Entsorgers hochladen (höchstens 900 KB). Sie aktualisiert sich nicht von selbst – für einen neuen Abfuhrplan lädst du die neue Datei hoch.

Es gilt immer nur eine Quelle: Ein erneutes Hochladen oder der Wechsel auf eine Kalender-Adresse löscht beim **Speichern** alle bisherigen Termine und ersetzt sie durch die neue Quelle. Bis zum Speichern bleibt der bisherige Kalender aktiv.

### Zuordnung der Einträge

Jeder Entsorger benennt seine Termine anders („Restmülltonne 2-wö.“, „RM 14-tägig“, „Tour A“ …). Nach dem Testen einer Adresse oder dem Hochladen einer Datei fragt HomeApp deshalb unter **Zuordnung der Einträge** nach:

- **Feld:** in welchem Feld des Kalenders die Art der Abfuhr steht – meist im Titel (`SUMMARY`), bei manchen Kalendern in der Beschreibung (`DESCRIPTION`), der Kategorie (`CATEGORIES`) oder dem Ort (`LOCATION`). Termine ohne Text in diesem Feld nutzen den Titel.
- **Abfuhr je Eintrag:** Für jeden unterschiedlichen Eintrag zeigt HomeApp, was es automatisch erkannt hat. Du kannst ihn einer anderen Abfuhr zuordnen (Restmüll, Bioabfall, Papier, Gelbe Tonne/Wertstoffe, Glas, Sperrmüll/Elektro, Schadstoffe, Weihnachtsbaum, Sonstige) oder ignorieren, wenn er kein Abfuhrtermin ist (z. B. „Wertstoffhof geschlossen“). Nicht erkannte Einträge sind markiert.
- **Eigener Name:** optional, z. B. „Restmüll“ statt „RM 14-tägig“.

Die Vorschau der nächsten Termine zeigt das Ergebnis sofort, übernommen wird es mit **Speichern**. Nach der Zuordnung richten sich Symbol und Farbe der Tonne, die Erinnerung und die Auswahl unter **Erinnern an**.

## Wandtablet und Kiosk

Jedes Gerät mit Browser kann als Wanddisplay dienen. Kioskmodus, Nachtabdunkelung und Bildschirmschoner stellst du unter **Einstellungen → Anzeige & Bedienung** ein. Diese Einstellungen gelten – wie die Sprache der Oberfläche – nur auf dem Gerät, auf dem du sie vornimmst. So kann ein Wandtablet im Kioskmodus laufen, während dein Handy die normale Ansicht zeigt.

Für Kiosk-Browser mit fester Startseite (z. B. Fully Kiosk Browser) verwendest du als Startadresse

```text
http(s)://<ioBroker-Host>:<web-Port>/homeapp/?kiosk=1
```

Optionale Parameter: `design=standard|nexus|custom` (Design der Übersicht) und `effects=low|medium|high` (Animationsdetails), z. B. `/homeapp/?kiosk=1&design=nexus`. Das Gerät speichert sie wie eine Auswahl in den Einstellungen.

Verlangt web eine Anmeldung, meldest du dich im Browser des Tablets einmal an. Das Tablet schaltet Geräte dann mit den Rechten dieses Benutzers – ein eigener ioBroker-Benutzer mit genau den Rechten, die das Dashboard braucht, ist eine gute Wahl (siehe [Schreibrechte](#schreibrechte)).

<a id="install-as-an-app-on-android"></a>

### Als App auf Android installieren

Über HTTPS lässt sich HomeApp als App (PWA) installieren, die in einem eigenen Fenster ohne Browserleisten startet: Wähle in Chrome im Menü (⋮) **App installieren** bzw. **Zum Startbildschirm hinzufügen** oder nutze die Schaltfläche **Als App installieren** unter **Einstellungen → Allgemein & App**, wenn der Browser sie anbietet. Über einfaches HTTP im Heimnetz legt Chrome nur eine Verknüpfung an. Für die echte App aktivierst du HTTPS in der web-Instanz – mit einem Zertifikat, dem das Gerät vertraut.

### Kiosk-Agent (Raspberry Pi)

Optional steuert der [Kiosk-Agent](../../kiosk-agent/README.md) auf einem Raspberry Pi Display, Präsenzradar (LD2410), Licht- (BH1750) und CO₂-Sensor (SCD41). Sein Installationsskript fragt nach der **Melde-Adresse für den Agenten**, die HomeApp unter **Einstellungen → Kiosk-Sensoren** anzeigt:

```text
http(s)://<ioBroker-Host>:<web-Port>/homeapp/api/kiosk/report?token=…
```

Die Schnittstellen des Agenten sind ohne web-Anmeldung erreichbar und nur durch das Token in dieser Adresse geschützt – behandle sie wie ein Passwort. Der Pi muss den Port der web-Instanz erreichen können. Verkabelung, Installation und Details beschreibt die [Anleitung des Kiosk-Agenten](../../kiosk-agent/README.md) (englisch).

## Sicherheit

- HomeApp nutzt die Anmeldung, die Benutzerrechte und die HTTPS-Einstellungen von web. Für den Zugriff von außerhalb deines Heimnetzes aktiviere HTTPS und die Authentifizierung in web.
- HomeApp schreibt nur Datenpunkte, die in ihrer Konfiguration vorkommen (Geräte, Szenen, Module …), und nur mit den Rechten des an web angemeldeten Benutzers. Gib den Benutzern, die HomeApp bedienen, nur die Rechte, die sie brauchen (siehe [Schreibrechte](#schreibrechte)).
- Ohne Authentifizierung in web schaltet jeder, der den web-Port erreicht, mit den Rechten des **Standardbenutzers** von web. Wähle dort einen Benutzer mit eingeschränkten Rechten oder aktiviere die Authentifizierung.
- Die Einstellungen von HomeApp sind gemeinsam: Jeder Benutzer, der HomeApp öffnen kann, kann sie auch ändern.
- Ohne Anmeldung erreichbar sind nur der Kamera-Webhook und die Schnittstellen des Kiosk-Agenten – jeweils durch ein eigenes Token geschützt – sowie die Statusprüfung (die nur „ok“ meldet).

## Daten und Sicherung

Einstellungen, Verlauf und installierte Module liegen im Datenordner der Instanz (`iobroker-data/homeapp.<n>`, z. B. `iobroker-data/homeapp.0`) und werden vom ioBroker-Backup erfasst.

## Fehlerbehebung

| Problem | Lösung |
| --- | --- |
| Seite nicht gefunden (404) | Ist die richtige web-Instanz gewählt und läuft sie? Der Datenpunkt `homeapp.0.info.extension` zeigt, ob HomeApp geladen wurde. |
| Keine Meldungen im Log von HomeApp | HomeApp läuft im Prozess von web – ihre Meldungen erscheinen im Log der web-Instanz. |
| „HomeApp could not be started … Frontend not built“ im Log | Die Installation wurde abgebrochen. Installiere den Adapter erneut oder führe im Adapterordner `npm run build` aus. |
| Nur Beispieldaten / keine Live-Werte | Unter **Einstellungen → Verbindungen & Zugriff** muss die Datenquelle **Live (ioBroker)** sein (gespeichert) und der Chip **Verbunden** zeigen. Prüfe, ob die web-Instanz läuft und ob es die unter **Einstellungen → Geräte** zugeordneten Datenpunkte gibt – **Schreibrechte prüfen** listet unbekannte IDs als „Nicht gefunden“. |
| „Keine Schreibberechtigung für diesen Datenpunkt“ beim Schalten | Der an web angemeldete Benutzer – bzw. der **Standardbenutzer** von web, wenn web ohne Anmeldung läuft – darf diesen Datenpunkt nicht schreiben. Führe in diesem Browser **Schreibrechte prüfen** aus und wende eine der vorgeschlagenen Lösungen an. |
| Rasenmäher, PV-Anlage oder Wetterstation wird nicht gefunden | Der ioBroker-Adapter des Herstellers muss installiert sein und laufen – **Einstellungen → Hilfe → Datenquellen & Adapter** zeigt seinen Zustand. Für andere Hersteller siehe [Datenquellen und Adapter](#datenquellen-und-adapter). |
| „Cannot install …: 0“ beim Installieren | Es wurde direkt von GitHub oder ein Archiv „Source code“ installiert. Installiere stattdessen über das Repository (siehe [Installation](#installation)) oder ohne Internet wie unter [Ohne Internet am ioBroker-Host](#ohne-internet-am-iobroker-host) beschrieben – das ersetzt auch die abgebrochene Installation – und starte danach die web-Instanz neu. |
| Automatische Erkennung oder Rechteprüfung nicht verfügbar | Beide brauchen Live-Daten; im Demo-Modus sind sie abgeschaltet. |
| Falsche Sprache | Oberfläche: **Einstellungen → Anzeige & Bedienung → Sprache dieser Oberfläche** auf dem betroffenen Gerät. Push-Nachrichten: **Einstellungen → Allgemein & App → Standardsprache** (bei **Automatisch**: die ioBroker-Systemsprache). |
| Kiosk-Agent meldet nichts | Kopiere die Melde-Adresse erneut aus **Einstellungen → Kiosk-Sensoren** und prüfe, ob der Pi den web-Port erreicht (Protokoll `http`/`https` wie in web eingestellt). |
| Installation scheitert auf einem Raspberry Pi | Das Bauen der Oberfläche braucht viel Arbeitsspeicher; vergrößere den Swap und installiere erneut. |

Probleme und Wünsche meldest du bitte als [Issue auf GitHub](https://github.com/sebheider/ioBroker.homeapp/issues).
