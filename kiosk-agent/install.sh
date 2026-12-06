#!/usr/bin/env bash
# Installs the HomeApp kiosk agent as a systemd service (homeapp-kiosk.service).
#   sudo ./install.sh [user]       user of the desktop session; default: the calling (sudo) user
#   sudo ./install.sh --uninstall  stop and remove the service (/etc/homeapp-kiosk.json is kept)
# Running it again updates program and service; the configuration is kept.
#
# Steps: packages → enable I²C/UART → group permissions + backlight udev rule → copy the program to
# /opt/homeapp-kiosk → create /etc/homeapp-kiosk.json interactively (first run only) → install, enable and
# start the unit (homeapp-kiosk.service with User= and the python3 path filled in).
set -euo pipefail

readonly SERVICE=homeapp-kiosk.service
readonly UNIT="/etc/systemd/system/$SERVICE"
readonly APP_DIR=/opt/homeapp-kiosk
readonly CONFIG=/etc/homeapp-kiosk.json
DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
readonly DIR

die() { echo "✗ $*" >&2; exit 1; }
# Lower-case short host name, the default display id.
default_id() { hostname -s | tr '[:upper:]' '[:lower:]'; }

[ "$(id -u)" -eq 0 ] || die "Bitte mit sudo ausführen."
if ! command -v systemctl >/dev/null || [ ! -d /run/systemd/system ]; then
  die "systemd läuft hier nicht – der Agent wird als systemd-Dienst eingerichtet."
fi

if [ "${1:-}" = "--uninstall" ]; then
  echo "→ Dienst $SERVICE stoppen und entfernen"
  systemctl disable --now "$SERVICE" 2>/dev/null || true
  rm -f "$UNIT"
  systemctl daemon-reload
  systemctl reset-failed "$SERVICE" 2>/dev/null || true
  rm -rf "$APP_DIR"
  echo "Entfernt. Konfiguration $CONFIG und Gruppenrechte bleiben erhalten."
  exit 0
fi

USER_NAME="${1:-${SUDO_USER:-pi}}"
id "$USER_NAME" >/dev/null 2>&1 || die "Benutzer '$USER_NAME' gibt es nicht. Aufruf: sudo ./install.sh <Benutzer>"
[ "$USER_NAME" != root ] || echo "  Hinweis: Dienst läuft als root – für wlr-randr besser den Desktop-Benutzer angeben."
USER_GROUP="$(id -gn "$USER_NAME")"
PYTHON="$(command -v python3)" || die "python3 fehlt (sudo apt install python3)."
for f in homeapp_kiosk.py config.example.json "$SERVICE"; do
  [ -f "$DIR/$f" ] || die "$DIR/$f fehlt – bitte aus dem Ordner kiosk-agent ausführen."
done

echo "→ Pakete (pyserial für den LD2410, i2c-tools zum Prüfen)"
apt-get install -y python3-serial i2c-tools >/dev/null || echo "  (apt fehlgeschlagen – pyserial ggf. von Hand installieren)"

echo "→ I²C und serielle Schnittstelle aktivieren (ohne Login-Konsole)"
if command -v raspi-config >/dev/null; then
  raspi-config nonint do_i2c 0 || echo "  (I²C konnte nicht aktiviert werden – ggf. per raspi-config)"
  # newer raspi-config: do_serial_hw/do_serial_cons; older ones only know do_serial (2 = hardware on, console off)
  raspi-config nonint do_serial_hw 0 2>/dev/null || raspi-config nonint do_serial 2 \
    || echo "  (UART konnte nicht aktiviert werden – ggf. per raspi-config)"
  raspi-config nonint do_serial_cons 1 2>/dev/null || true
fi

echo "→ Rechte für $USER_NAME (I²C, UART, GPIO, Touch, Hintergrundbeleuchtung)"
for g in i2c dialout gpio input video; do
  if getent group "$g" >/dev/null; then usermod -aG "$g" "$USER_NAME"; fi
done
# sysfs backlight files belong to root; let the video group switch and dim the panel without root
cat >/etc/udev/rules.d/90-homeapp-backlight.rules <<'RULE'
SUBSYSTEM=="backlight", RUN+="/bin/chgrp video /sys%p/brightness /sys%p/bl_power", RUN+="/bin/chmod g+w /sys%p/brightness /sys%p/bl_power"
RULE
{ udevadm control --reload-rules && udevadm trigger --subsystem-match=backlight; } || true

echo "→ Programm nach $APP_DIR"
install -d "$APP_DIR"
install -m 755 "$DIR/homeapp_kiosk.py" "$APP_DIR/"

if [ ! -f "$CONFIG" ]; then
  [ -t 0 ] || die "$CONFIG fehlt und die Eingabe ist kein Terminal – bitte interaktiv ausführen oder $CONFIG vorher anlegen."
  read -r -p "Melde-Adresse aus HomeApp (Einstellungen → Kiosk-Sensoren): " URL
  read -r -p "Kurzname dieses Displays (a-z, 0-9, -) [$(default_id)]: " ID
  ID="${ID:-$(default_id)}"
  read -r -p "Anzeigename [Wanddisplay]: " NAME
  # write to a temporary file first: a failing python3 must not leave an empty config behind, which a later run
  # would keep; umask 027 because the URL contains the token
  TMP_CONFIG="$CONFIG.tmp.$$"
  trap 'rm -f "$TMP_CONFIG"' EXIT
  (umask 027 && python3 - "$DIR/config.example.json" "$URL" "$ID" "${NAME:-Wanddisplay}" >"$TMP_CONFIG") <<'PY'
import json, sys
with open(sys.argv[1], encoding='utf-8') as f:
    cfg = json.load(f)
cfg.update(url=sys.argv[2], id=sys.argv[3], name=sys.argv[4])
print(json.dumps(cfg, indent=2, ensure_ascii=False))
PY
  mv "$TMP_CONFIG" "$CONFIG"
  trap - EXIT
  echo "  $CONFIG angelegt (Sensoren / Display-Methode dort anpassen)"
fi
# readable for the service user only (the URL contains the token)
chown "root:$USER_GROUP" "$CONFIG"
chmod 640 "$CONFIG"

echo "→ systemd-Dienst $SERVICE (Benutzer $USER_NAME, startet beim Booten)"
sed -e "s|^User=.*|User=$USER_NAME|" -e "s|^ExecStart=/usr/bin/python3 |ExecStart=$PYTHON |" \
  "$DIR/$SERVICE" >"$UNIT"
chmod 644 "$UNIT"
systemctl daemon-reload
systemctl enable "$SERVICE" >/dev/null
systemctl reset-failed "$SERVICE" 2>/dev/null || true
systemctl restart "$SERVICE"
sleep 3  # give the agent time to crash on a bad config before reporting success
if systemctl is-active --quiet "$SERVICE"; then
  echo "  läuft (aktiviert: $(systemctl is-enabled "$SERVICE"))"
else
  echo "✗ Dienst läuft nicht. Letzte Meldungen:" >&2
  journalctl -u "$SERVICE" -n 20 --no-pager >&2 || true
  exit 1
fi

echo
echo "Fertig. Status: systemctl status homeapp-kiosk · Log: journalctl -u homeapp-kiosk -f"
echo "Sensoren testen: python3 $APP_DIR/homeapp_kiosk.py --config $CONFIG --once"
echo "Wurden I²C/UART eben erst aktiviert: bitte neu starten (sudo reboot)."
