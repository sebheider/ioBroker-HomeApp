# HomeApp Kiosk Agent (Raspberry Pi)

A small service for a Raspberry Pi used with a wall display. It:

- detects whether anyone is in front of the display using the **HLK-LD2410** radar (including B/C models), even if they are standing or sitting still,
- measures ambient light with the **BH1750**,
- measures CO₂, temperature and humidity with the **Sensirion SCD41**,
- **turns the display off** after an adjustable period with no one present, and turns it back on when someone arrives or touches the screen,
- switches and dims the display **on a schedule without sensors** (off periods and dimming periods),
- keeps the display on during **always-on periods** and **wakes it for camera pop-ups and new notifications**, except during **quiet hours** (for example, at night),
- **adjusts brightness** according to ambient light,
- provides a live view of the LD2410 to HomeApp's **Radar** page while it is open,
- reports all values to HomeApp. They appear as datapoints such as `homeapp.kiosk.<id>.presence`, `.lux`, `.co2`, `.temperature`, `.humidity` … for devices (sensor tiles), notifications, history charts and ventilation advice.

All settings (off delay, schedule and wake-up events, brightness curve, range, altitude for CO₂ correction, etc.) are available in HomeApp under **Settings → Kiosk sensors** and are sent to the agent with every heartbeat response. Every sensor is optional.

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
- prompts for the **reporting URL**. Find it in HomeApp under Settings → Kiosk sensors; it contains the secret key,
- installs the `homeapp-kiosk.service` systemd service. It runs as the selected user and starts at boot. If it exits, systemd restarts it after 5 seconds. If the agent uses nearly all allowed file descriptors (for example, due to a leak), it exits so systemd can restart it and keep display control working,
- starts the service and checks that it is running. If not, it prints the latest log lines and exits with an error.

You can specify the user: `sudo ./install.sh kiosk`. Running the installer again updates the program and service; `/etc/homeapp-kiosk.json` is preserved. To uninstall: `sudo ./install.sh --uninstall`. The configuration is left in place.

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

## Display control

Set `display.method` in `/etc/homeapp-kiosk.json`:

| Method | Use | Off/on | Brightness |
|---|---|---|---|
| `auto` | Tries the first available option: custom commands → `backlight` → `wlr-randr` → `xset` → `ddcutil` | | |
| `backlight` | Official Raspberry Pi DSI touchscreen and other panels with `/sys/class/backlight` | ✔ | ✔ |
| `wlr-randr` | HDMI display on Raspberry Pi OS Bookworm (Wayland: labwc/Wayfire) | ✔ | – |
| `xset` | HDMI display with X11 (older systems) | ✔ | – |
| `ddcutil` | HDMI monitor with DDC/CI (`sudo apt install ddcutil`; add the user to the `i2c` group) | ✔ | ✔ |
| `command` | Custom `on_command`, `off_command`, `brightness_command` commands (`{brightness}` = 0–100) | ✔ | ✔ |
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

The agent keeps a connection open to `GET /api/kiosk/events?token=…` (Server-Sent Events) to receive wake-up events immediately. If the connection drops (for example, because a reverse proxy buffers responses), the most recent event arrives with the next heartbeat, at the latest after the heartbeat interval. With nginx, set `proxy_buffering off;` for this path; HomeApp also sends `X-Accel-Buffering: no`.

If a sensor fails, the display stays on; this is fail-safe behavior. Touching the screen (or using the mouse/keyboard) wakes it immediately.

With the `backlight` method, only the backlight turns off; the touchscreen remains active. The first touch may therefore reach the app. In practice, the radar will usually have already turned the display on before you touch the screen.

HomeApp can also respond to the sensor in the browser: go to Settings → Display & controls → **Presence and light sensor**. You can configure presence to wake the screensaver, the screensaver to start when no one is present, and the screen to dim in darkness. This is useful if the display itself cannot be switched off.

## Radar page (live view)

When someone opens the **Radar** page in HomeApp, the server requests live frames over the event stream (or with the next heartbeat response). Starting with agent 1.3.0, the agent sends the distance and energy of both targets to `POST /api/kiosk/radar?token=…` about four times per second. The connection stays open to avoid a new TLS handshake for every frame. Each response indicates whether anyone is still watching. When the last browser closes the page, the agent stops immediately; if there is no response, it stops within 10 seconds.

To report energy per distance gate, the agent switches the LD2410 to **engineering mode** over UART while the live view is open, then switches it back. Presence detection and display control continue to work as usual. With only the OUT pin connected, the page shows presence but no distance.

The gates are 0.75 m wide by default. If you have changed the radar to 0.2 m gates with HLKRadarTool, set this in `/etc/homeapp-kiosk.json`:

```json
"ld2410": { "gate_cm": 20 }
```

## Development

```bash
python3 -m unittest discover -s tests
```
