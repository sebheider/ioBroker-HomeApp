#!/usr/bin/env bash
# Installs the HomeApp kiosk agent as a systemd service (homeapp-kiosk.service).
#   sudo ./install.sh [user]       user of the desktop session; default: the calling (sudo) user
#   sudo ./install.sh --uninstall  stop and remove the service (/etc/homeapp-kiosk.json is kept)
# Running it again updates program and service; the configuration is kept.
#
# The agent reports to HomeApp in the ioBroker web adapter. Its reporting URL is shown in HomeApp under
# Settings → Kiosk sensors, e.g. http://192.168.1.10:8082/homeapp/api/kiosk/report?token=… (https if the web
# adapter uses SSL).
#
# Steps: packages → enable I²C/UART → group permissions + backlight udev rule → copy the program to
# /opt/homeapp-kiosk → create /etc/homeapp-kiosk.json interactively (first run only) → install, enable and
# start the unit (homeapp-kiosk.service with User= and the python3 path filled in).
set -euo pipefail

readonly SERVICE=homeapp-kiosk.service
readonly UNIT="/etc/systemd/system/$SERVICE"
readonly APP_DIR=/opt/homeapp-kiosk
readonly CONFIG=/etc/homeapp-kiosk.json
readonly EXAMPLE_URL='http://192.168.1.10:8082/homeapp/api/kiosk/report?token=…'
DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
readonly DIR

die() { echo "✗ $*" >&2; exit 1; }
# Lower-case short host name, the default display id.
default_id() { hostname -s | tr '[:upper:]' '[:lower:]'; }

[ "$(id -u)" -eq 0 ] || die "Please run with sudo."
if ! command -v systemctl >/dev/null || [ ! -d /run/systemd/system ]; then
  die "systemd is not running here – the agent is installed as a systemd service."
fi

if [ "${1:-}" = "--uninstall" ]; then
  echo "→ Stopping and removing the service $SERVICE"
  systemctl disable --now "$SERVICE" 2>/dev/null || true
  rm -f "$UNIT"
  systemctl daemon-reload
  systemctl reset-failed "$SERVICE" 2>/dev/null || true
  rm -rf "$APP_DIR"
  echo "Removed. The configuration $CONFIG and the group memberships are kept."
  exit 0
fi

USER_NAME="${1:-${SUDO_USER:-pi}}"
id "$USER_NAME" >/dev/null 2>&1 || die "User '$USER_NAME' does not exist. Usage: sudo ./install.sh <user>"
[ "$USER_NAME" != root ] || echo "  Note: the service runs as root – for wlr-randr, better pass the desktop user."
USER_GROUP="$(id -gn "$USER_NAME")"
PYTHON="$(command -v python3)" || die "python3 is missing (sudo apt install python3)."
for f in homeapp_kiosk.py config.example.json "$SERVICE"; do
  [ -f "$DIR/$f" ] || die "$DIR/$f is missing – please run the script from the kiosk-agent folder."
done

echo "→ Packages (pyserial for the LD2410, i2c-tools for checks)"
apt-get install -y python3-serial i2c-tools >/dev/null || echo "  (apt failed – install pyserial manually if needed)"

echo "→ Enabling I²C and the serial port (without login console)"
if command -v raspi-config >/dev/null; then
  raspi-config nonint do_i2c 0 || echo "  (could not enable I²C – use raspi-config if needed)"
  # newer raspi-config: do_serial_hw/do_serial_cons; older ones only know do_serial (2 = hardware on, console off)
  raspi-config nonint do_serial_hw 0 2>/dev/null || raspi-config nonint do_serial 2 \
    || echo "  (could not enable the UART – use raspi-config if needed)"
  raspi-config nonint do_serial_cons 1 2>/dev/null || true
fi

echo "→ Permissions for $USER_NAME (I²C, UART, GPIO, touch, backlight)"
for g in i2c dialout gpio input video; do
  if getent group "$g" >/dev/null; then usermod -aG "$g" "$USER_NAME"; fi
done
# sysfs backlight files belong to root; let the video group switch and dim the panel without root
cat >/etc/udev/rules.d/90-homeapp-backlight.rules <<'RULE'
SUBSYSTEM=="backlight", RUN+="/bin/chgrp video /sys%p/brightness /sys%p/bl_power", RUN+="/bin/chmod g+w /sys%p/brightness /sys%p/bl_power"
RULE
{ udevadm control --reload-rules && udevadm trigger --subsystem-match=backlight; } || true

echo "→ Program to $APP_DIR"
install -d "$APP_DIR"
install -m 755 "$DIR/homeapp_kiosk.py" "$APP_DIR/"

if [ ! -f "$CONFIG" ]; then
  [ -t 0 ] || die "$CONFIG is missing and the input is not a terminal – run interactively or create $CONFIG first."
  echo "  Copy the reporting URL from HomeApp (Settings → Kiosk sensors), e.g."
  echo "  $EXAMPLE_URL"
  read -r -p "Reporting URL: " URL
  read -r -p "Short name of this display (a-z, 0-9, -) [$(default_id)]: " ID
  ID="${ID:-$(default_id)}"
  read -r -p "Display name [Wall display]: " NAME
  # write to a temporary file first: a failing python3 must not leave an empty config behind, which a later run
  # would keep; umask 027 because the URL contains the token
  TMP_CONFIG="$CONFIG.tmp.$$"
  trap 'rm -f "$TMP_CONFIG"' EXIT
  (umask 027 && python3 - "$DIR/config.example.json" "$URL" "$ID" "${NAME:-Wall display}" >"$TMP_CONFIG") <<'PY'
import json, sys
with open(sys.argv[1], encoding='utf-8') as f:
    cfg = json.load(f)
url = sys.argv[2]
# https: accept the self-signed certificate the web adapter usually has (set it to false for a trusted certificate)
cfg.update(url=url, id=sys.argv[3], name=sys.argv[4], insecure_tls=url.lower().startswith('https:'))
print(json.dumps(cfg, indent=2, ensure_ascii=False))
PY
  mv "$TMP_CONFIG" "$CONFIG"
  trap - EXIT
  echo "  $CONFIG created (adjust sensors / display method there)"
elif grep -Eq '"url"[[:space:]]*:[[:space:]]*"https?://[^/"]*/api/kiosk/' "$CONFIG"; then
  # the former standalone HomeApp server had its own port and no /homeapp/ path
  echo "  Note: the \"url\" in $CONFIG looks like the address of the former standalone HomeApp server."
  echo "  HomeApp now runs in the ioBroker web adapter: copy the reporting URL from Settings → Kiosk sensors"
  echo "  (e.g. $EXAMPLE_URL) into $CONFIG."
fi
# readable for the service user only (the URL contains the token)
chown "root:$USER_GROUP" "$CONFIG"
chmod 640 "$CONFIG"

echo "→ systemd service $SERVICE (user $USER_NAME, starts at boot)"
sed -e "s|^User=.*|User=$USER_NAME|" -e "s|^ExecStart=/usr/bin/python3 |ExecStart=$PYTHON |" \
  "$DIR/$SERVICE" >"$UNIT"
chmod 644 "$UNIT"
systemctl daemon-reload
systemctl enable "$SERVICE" >/dev/null
systemctl reset-failed "$SERVICE" 2>/dev/null || true
systemctl restart "$SERVICE"
sleep 3  # give the agent time to crash on a bad config before reporting success
if systemctl is-active --quiet "$SERVICE"; then
  echo "  running (enabled: $(systemctl is-enabled "$SERVICE"))"
else
  echo "✗ The service is not running. Latest log lines:" >&2
  journalctl -u "$SERVICE" -n 20 --no-pager >&2 || true
  exit 1
fi

echo
echo "Done. Status: systemctl status homeapp-kiosk · Log: journalctl -u homeapp-kiosk -f"
echo "Test the sensors (stop the service first): python3 $APP_DIR/homeapp_kiosk.py --config $CONFIG --once"
echo "If I²C/UART have just been enabled: please reboot (sudo reboot)."
