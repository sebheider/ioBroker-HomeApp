# HomeApp Kiosk Agent (Raspberry Pi)

A small, optional service for a Raspberry Pi used with a wall display that shows HomeApp. HomeApp runs inside the ioBroker web adapter (`http(s)://<ioBroker host>:<web port>/homeapp/`, web port 8082 by default); the agent reports to it over the same address. It:

- detects whether anyone is in front of the display using the **HLK-LD2410** radar (including B/C models), even if they are standing or sitting still,
- measures ambient light with the **BH1750**,
- measures CO₂, temperature and humidity with the **Sensirion SCD41**,
- **turns the display off** after an adjustable period with no one present, and turns it back on when someone arrives or touches the screen,
- switches and dims the display **on a schedule without sensors** (off periods and dimming periods),
- keeps the display on during **always-on periods** and **wakes it for camera pop-ups and new notifications**, except during **quiet hours** (for example, at night),
- **adjusts brightness** according to ambient light,
- provides a live view of the LD2410 to HomeApp's **Radar** page while it is open,
- reports all values to HomeApp. They appear as datapoints such as `homeapp.kiosk.<id>.presence`, `.lux`, `.co2`, `.temperature`, `.humidity` … for devices (sensor tiles), notifications, history charts and ventilation advice.

All settings (off delay, schedule and wake-up events, brightness curve, range, altitude for CO₂ correction, etc.) are available in HomeApp under **Settings → Kiosk sensors** and are sent to the agent with every report response. Every sensor is optional.

## Wiring

| Sensor | Sensor pin | Raspberry Pi (pin) |
|---|---|---|
| LD2410 | VCC (5 V) | 5 V (pin 2/4) |
| | GND | GND (pin 6) |
| | TX | GPIO15 / RXD (pin 10) |
| | RX | GPIO14 / TXD (pin 8) |
| | OUT (optional) | e.g. GPIO17 (pin 11), only needed without UART |
| BH1750 | VCC | 3.3 V (pin 1) |
| | GND | GND (pin 9) |
| | SDA / SCL | GPIO2 SDA (pin 3) / GPIO3 SCL (pin 5) |
| | ADDR | open or GND → address 0x23 |
| SCD41 | VDD | 3.3 V (pin 17) |
| | GND | GND (pin 14) |
| | SDA / SCL | in parallel with BH1750 (pins 3 / 5) |

The LD2410 UART uses 3.3 V logic and connects directly to the Pi; only its power supply needs 5 V.
Do not place the SCD41 right next to the Pi or its power supply, as their heat can skew temperature readings. You can compensate for an offset using the temperature correction in the settings.
Aim the radar at the area in front of the display. It can detect people through thin walls; limit its maximum range to avoid that.

## Installation

```bash
# Copy the kiosk-agent/ directory to the Pi, for example:
scp -r kiosk-agent pi@wall-display:~
ssh pi@wall-display
cd kiosk-agent && sudo ./install.sh
```

The script:

- enables I²C and the serial interface, and disables the serial login console on UART,
- installs `python3-serial`,
- adds the user to the `i2c`, `dialout`, `gpio`, `input` and `video` groups,
- prompts for the **reporting URL** (copy it from HomeApp under Settings → Kiosk sensors; it contains the secret token), the short name and the display name, and writes `/etc/homeapp-kiosk.json` (see [Configuration](#configuration)),
- installs the `homeapp-kiosk.service` systemd service. It runs as the selected user and starts at boot. If it exits, systemd restarts it after 5 seconds. If the agent uses nearly all allowed file descriptors (for example, due to a leak), it exits so systemd can restart it and keep display control working,
- starts the service and checks that it is running. If not, it prints the latest log lines and exits with an error.

You can specify the user: `sudo ./install.sh kiosk`. Running the installer again updates the program and service; `/etc/homeapp-kiosk.json` is preserved (the installer points out a reporting URL of the former standalone HomeApp server, which must be replaced by the one from the settings). To uninstall: `sudo ./install.sh --uninstall`. The configuration is left in place.

If you have just enabled I²C or UART, restart the Pi once.

```bash
systemctl status homeapp-kiosk
sudo systemctl restart homeapp-kiosk     # after changes to /etc/homeapp-kiosk.json
sudo systemctl stop homeapp-kiosk        # before manual tests: do not open sensors in parallel
python3 /opt/homeapp-kiosk/homeapp_kiosk.py --config /etc/homeapp-kiosk.json --once          # read sensors
python3 /opt/homeapp-kiosk/homeapp_kiosk.py --config /etc/homeapp-kiosk.json --test-display  # turn display off for 5 s
sudo systemctl start homeapp-kiosk       # after manual tests
journalctl -u homeapp-kiosk -f
i2cdetect -y 1          # BH1750 = 23, SCD41 = 62
```

`--once` waits about seven seconds for the SCD41's first reading (its measurement interval is five seconds). When running as a service, an SCD41 that is not ready during the first 30 seconds is not treated as a sensor error; after that, missing or stale readings are reported as errors.

If the LD2410 reports “no data,” first test again with the service stopped so the sensor is not used in parallel. Then check that TX/RX are crossed as shown above, that the devices share a ground, that UART is enabled without a serial login console, and that `ld2410.port` (default `/dev/serial0`) and `ld2410.baudrate` (default `256000`) are correct. “ld2410 ready” only confirms that the serial port opened; it does not confirm that a radar frame was received.

## Configuration

`/etc/homeapp-kiosk.json` (template: [`config.example.json`](config.example.json)) only contains what HomeApp cannot know; everything else is set in HomeApp. Missing keys fall back to built-in defaults. Restart the service after changes.

| Key | Meaning |
|---|---|
| `url` | Reporting URL from HomeApp → Settings → Kiosk sensors, e.g. `http://192.168.1.10:8082/homeapp/api/kiosk/report?token=TOKEN_FROM_THE_SETTINGS`: the address of the ioBroker web adapter, the path `/homeapp/api/kiosk/report` and the kiosk token. Use `https://` if the web adapter has SSL enabled. The agent derives the event stream (`…/api/kiosk/events`) and the live radar address (`…/api/kiosk/radar`) from it. |
| `insecure_tls` | Only relevant for `https://` URLs: `true` accepts a self-signed certificate of the web adapter (such as ioBroker's default certificate) without verifying it. Keep it `false` with plain `http://` or a trusted certificate (for example from Let's Encrypt). The installer sets it to `true` for `https://` URLs. |
| `id` | Short name of this display (a–z, 0–9, `-`); the datapoints are called `homeapp.kiosk.<id>.…`. Default: the host name. |
| `name` | Name shown in HomeApp (default: `id`). |
| `ld2410` | Presence radar: `enabled`, UART `port` and `baudrate`, `out_pin` (GPIO number of the OUT pin, used if the UART is unavailable; `null` = none) and `gate_cm` (see [Radar page](#radar-page-live-view)). |
| `bh1750` | Light sensor: `enabled`, I²C `bus` and `address` (35 = 0x23, 92 = 0x5C with ADDR on 3.3 V). |
| `scd41` | CO₂ sensor: `enabled` and I²C `bus`. |
| `display` | Display control, see below. |
| `touch_wake` | `true`: any input on `/dev/input/event*` (touch, mouse, keyboard) restarts the off delay. |

If the reports fail, the journal shows `Report failed: …`: `HTTP 403 (wrong token?)` means the token in the URL does not match the one in the settings, `HTTP 404` usually means the path is missing `/homeapp/`, a refused connection points to a wrong host or web adapter port, and a certificate error to an `https://` URL with a self-signed certificate and `"insecure_tls": false`.

## Display control

Set `display.method` in `/etc/homeapp-kiosk.json`:

| Method | Use | Off/on | Brightness |
|---|---|---|---|
| `auto` | Tries the first available option: custom commands → `backlight` → `wlr-randr` → `xset` → `ddcutil` | | |
| `backlight` | Official Raspberry Pi DSI touchscreen and other panels with `/sys/class/backlight` (`display.backlight` selects one; default: the first) | ✔ | ✔ |
| `wlr-randr` | HDMI display on Raspberry Pi OS Bookworm (Wayland: labwc/Wayfire; `display.output` selects one output, default: all) | ✔ | – |
| `xset` | HDMI display with X11 (older systems) | ✔ | – |
| `ddcutil` | HDMI monitor with DDC/CI (`sudo apt install ddcutil`; add the user to the `i2c` group) | ✔ | ✔ |
| `command` | Custom `on_command`, `off_command`, `brightness_command` commands (`{brightness}` = 1–100) | ✔ | ✔ |
| `none` | Measure and report only | – | – |

## Schedule and wake-up

In HomeApp, go to *Settings → Kiosk sensors → Schedule and wake-up* (this only applies when the display turns off when no one is present):

- **Always on:** The display stays on during these periods, even when no one is present.
- **Wake-up:** Camera pop-ups (only when enabled under *Cameras & pop-ups*) and new notifications turn the display on. You can optionally wake it only for warnings or alarms. If no one is present, it turns off again after the configured delay (120 seconds by default).
- **Quiet hours:** During these periods (10 pm–6 am by default), pop-ups and notifications do not wake the display. Presence and touch still work; **Always on** takes precedence.

**Without sensors** (*Fixed schedule without sensors*):

- **Off periods:** If the presence radar provides no readings (not connected, disabled with `"ld2410": {"enabled": false}`, or failed), or if turning off when no one is present is disabled, the display turns off during these periods. It stays on for the off delay at the start of an off period and after a touch. **Always on** and wake-up events work as they do with radar.
- **Dimming periods:** If the light sensor provides no readings or automatic brightness is disabled, the display uses the dimmed brightness during these periods and the bright brightness at other times (both can be set in the settings; available from agent 1.2.0; older agents use minimum and maximum brightness). This requires a method that can set brightness (`backlight`, `ddcutil`, or `command` with `brightness_command`). Otherwise, use the app's night dimming under *Display*.

All times use the Pi's **local time** (`timedatectl` shows it; set it with `sudo raspi-config` → Localisation). A period can cross midnight; “from = to” means all day.

The agent keeps a connection open to the event stream next to the reporting URL (`…/homeapp/api/kiosk/events?token=…`, Server-Sent Events) to receive wake-up events immediately. If the connection drops (for example, because a reverse proxy buffers responses), the most recent event arrives with the next report response, at the latest after the report interval. With nginx in front of the web adapter, set `proxy_buffering off;` for this path; HomeApp also sends `X-Accel-Buffering: no`.

If a sensor fails, the display stays on; this is fail-safe behavior. Touching the screen (or using the mouse/keyboard) wakes it immediately.

With the `backlight` method, only the backlight turns off; the touchscreen remains active. The first touch may therefore reach the app. In practice, the radar will usually have already turned the display on before you touch the screen.

HomeApp can also respond to the sensor in the browser: go to Settings → Display & controls → **Presence and light sensor**. You can configure presence to wake the screensaver, the screensaver to start when no one is present, and the screen to dim in darkness. This is useful if the display itself cannot be switched off.

## Radar page (live view)

When someone opens the **Radar** page in HomeApp, the server requests live frames over the event stream (or with the next report response). Starting with agent 1.3.0, the agent sends the distance and energy of both targets to `…/homeapp/api/kiosk/radar?token=…` about four times per second. The connection stays open, so not every frame needs a new connection (and, with `https://`, a new TLS handshake). Each response indicates whether anyone is still watching. When the last browser closes the page, the agent stops immediately; if there is no response, it stops within 10 seconds.

To report energy per distance gate, the agent switches the LD2410 to **engineering mode** over UART while the live view is open, then switches it back. Presence detection and display control continue to work as usual. With only the OUT pin connected, the page shows presence but no distance.

The gates are 0.75 m wide by default. If you have changed the radar to 0.2 m gates with HLKRadarTool, set this in `/etc/homeapp-kiosk.json`:

```json
"ld2410": { "gate_cm": 20 }
```

## Development

The agent is a single Python file without dependencies beyond the standard library (plus pyserial/gpiozero on the Pi), so it can be copied to the Pi and run as is. Its module docstring describes the architecture: the threads, the data flow and the HTTP protocol with the server (`server/src/kiosk/`). The unit tests need no hardware:

```bash
python3 -m unittest discover -s tests
```
