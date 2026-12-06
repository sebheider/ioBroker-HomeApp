#!/usr/bin/env python3
"""
HomeApp kiosk agent for the Raspberry Pi behind a wall display.

The agent reads
  * the HLK-LD2410 presence radar (UART, or only its OUT pin),
  * the BH1750 light sensor (I²C, 0x23) and
  * the Sensirion SCD41 CO₂ sensor (I²C, 0x62; CO₂, temperature, humidity),
and uses them to drive the display:

  * the display turns off when nobody is around (touch or presence wakes it up) and stays on during the
    configured "always on" windows,
  * camera pop-ups and new notifications switch it on (except during quiet hours),
  * the backlight follows the ambient light.

All readings are reported to HomeApp via ``POST /api/kiosk/report?token=…``. Wake events arrive immediately via
``GET /api/kiosk/events?token=…`` (server-sent events) and, as a fallback, with every report answer.
The settings (screen-off delay, schedules, brightness curve, …) come with every report answer as well
(HomeApp: Settings → Kiosk sensors). Schedules are evaluated in the local time of the Pi.
Without a presence radar the agent switches the display off during fixed "off times"; without a light sensor it
dims it during fixed "dim times".

While someone has the radar page of HomeApp open, the agent streams about four live radar frames per second
(``POST /api/kiosk/radar?token=…``) and switches the LD2410 into engineering mode (energy per distance gate).

Server side counterpart: server/src/kiosk/routes.js (HTTP), hub.js (wake/radar events), settings.js (sanitizeKiosk).

Python standard library only (3.9+); the LD2410 on UART needs pyserial (``sudo apt install python3-serial``),
the OUT pin needs gpiozero (preinstalled on Raspberry Pi OS).

Usage:  python3 homeapp_kiosk.py --config /etc/homeapp-kiosk.json [--once] [--test-display]
"""
from __future__ import annotations

import argparse
import collections
import datetime
import errno
import glob
import http.client
import json
import math
import os
import re
import shutil
import socket
import ssl
import struct
import subprocess
import sys
import threading
import time
import urllib.error
import urllib.parse
import urllib.request
from typing import Any, Callable, Dict, Iterable, Iterator, List, Optional, Tuple

VERSION = '1.3.0'
RADAR_INTERVAL = 0.25  # s between two live radar frames
RADAR_LINGER = 10.0  # s the live radar keeps running after the server last asked for it
COMMAND_TIMEOUT = 10  # s an external display command (wlr-randr, xset, ddcutil, custom) may take
SENSOR_RETRY = 60.0  # s until a failed sensor is opened again
STREAM_RETRY = 10  # s between two connection attempts of the event stream

# Settings used until the server has answered (must match sanitizeKiosk in server/src/kiosk/settings.js).
DEFAULT_SETTINGS: Dict[str, Any] = {
    'screenOff': True,
    'screenOffSeconds': 180,
    'alwaysOn': [],
    'wakeOnCamera': True,
    'wakeOnAlerts': True,
    'wakeSeverity': 'info',
    'wakeSeconds': 120,
    'quietHours': [{'days': [0, 1, 2, 3, 4, 5, 6], 'from': '22:00', 'to': '06:00'}],
    'offTimes': [],
    'dimTimes': [],
    'dimBrightness': None,  # None (older server) = minBrightness
    'fullBrightness': None,  # None (older server) = maxBrightness
    'autoBrightness': True,
    'minBrightness': 15,
    'maxBrightness': 100,
    'luxDark': 5,
    'luxBright': 400,
    'presenceMaxDistance': 0,
    'intervalSeconds': 10,
    'co2Altitude': 0,
    'temperatureOffset': 0,
}

# Local configuration file (/etc/homeapp-kiosk.json, see config.example.json); missing keys fall back to these.
DEFAULT_CONFIG: Dict[str, Any] = {
    'url': '',  # report URL from the HomeApp settings including ?token=…
    'id': socket.gethostname().split('.')[0].lower(),
    'name': '',
    'insecure_tls': True,  # HomeApp usually runs with a self-signed certificate
    # gate_cm: width of a distance gate (75, or 20 after switching the radar to the fine resolution)
    'ld2410': {'enabled': True, 'port': '/dev/serial0', 'baudrate': 256000, 'out_pin': None, 'gate_cm': 75},
    'bh1750': {'enabled': True, 'bus': 1, 'address': 0x23},
    'scd41': {'enabled': True, 'bus': 1},
    'display': {
        'method': 'auto',  # auto | backlight | wlr-randr | xset | ddcutil | command | none
        'backlight': '',  # directory below /sys/class/backlight (empty = first one found)
        'output': '',  # wlr-randr output, e.g. HDMI-A-1 (empty = all)
        'on_command': '',
        'off_command': '',
        'brightness_command': '',  # {brightness} is replaced by 0–100
    },
    'touch_wake': True,
}

# Readings that only exist while the presence radar delivers data.
PRESENCE_KEYS = ('presence', 'moving', 'still', 'distance')
SCD41_KEYS = ('co2', 'temperature', 'humidity')


def log(*args: Any) -> None:
    """Print a timestamped line; systemd's journal adds the date, so the time of day is enough."""
    print(time.strftime('%H:%M:%S'), *args, flush=True)


def merge(base: dict, extra: Optional[dict]) -> dict:
    """Recursively merge `extra` over `base` (nested dicts are merged, everything else replaced); returns a new dict."""
    out = dict(base)
    for k, v in (extra or {}).items():
        out[k] = merge(out[k], v) if isinstance(out.get(k), dict) and isinstance(v, dict) else v
    return out


def describe_error(e: BaseException) -> str:
    """Human readable error text; for failed commands the (decoded) stderr output is more telling than the exit code."""
    if isinstance(e, subprocess.TimeoutExpired):
        return str(e)  # its stderr is partial output and would hide the actual problem
    stderr = getattr(e, 'stderr', None)
    if isinstance(stderr, bytes):
        stderr = stderr.decode('utf-8', 'replace')
    if isinstance(stderr, str) and stderr.strip():
        return stderr.strip()
    return str(e)


def tls_context(url: str, insecure: bool) -> Optional[ssl.SSLContext]:
    """SSL context for HomeApp: unverified for https with `insecure_tls` (self-signed certificate), else default."""
    return ssl._create_unverified_context() if insecure and url.startswith('https') else None


def fds_nearly_exhausted(share: float = 0.9) -> bool:
    """
    Are almost all permitted file descriptors in use (a leak)? Linux only; always False elsewhere.

    A failing ``os.listdir`` with EMFILE/ENFILE is itself proof of exhaustion.
    """
    try:
        import resource
    except ImportError:
        return False
    limit = resource.getrlimit(resource.RLIMIT_NOFILE)[0]
    if limit == resource.RLIM_INFINITY or limit <= 0:
        return False
    try:
        used = len(os.listdir('/proc/self/fd'))
    except OSError as e:
        return e.errno in (errno.EMFILE, errno.ENFILE)
    return used >= limit * share


# --------------------------------------------------------------------------- calculations


def sensirion_crc(data: bytes) -> int:
    """CRC-8 used by Sensirion sensors (polynomial 0x31, initial value 0xFF)."""
    crc = 0xFF
    for b in data:
        crc ^= b
        for _ in range(8):
            crc = ((crc << 1) ^ 0x31) & 0xFF if crc & 0x80 else (crc << 1) & 0xFF
    return crc


def brightness_for(lux: Optional[float], s: dict) -> int:
    """
    Target brightness (%) for the ambient light: logarithmic between `luxDark` (→ minBrightness) and
    `luxBright` (→ maxBrightness), because perceived brightness is roughly logarithmic. Unknown light = maximum.
    """
    lo, hi = sorted((int(s['minBrightness']), int(s['maxBrightness'])))
    if lux is None:
        return hi
    dark = max(0.1, float(s['luxDark']))  # log(0) is undefined
    bright = max(dark + 1, float(s['luxBright']))
    if lux <= dark:
        return lo
    if lux >= bright:
        return hi
    f = (math.log(lux) - math.log(dark)) / (math.log(bright) - math.log(dark))
    return round(lo + (hi - lo) * f)


ALL_DAYS = [0, 1, 2, 3, 4, 5, 6]
SEVERITY_RANK = {'info': 0, 'warning': 1, 'alarm': 2}


def to_minutes(text: Any) -> Optional[int]:
    """"HH:MM" → minutes since midnight (24:00 allowed), None if invalid."""
    m = re.fullmatch(r'(\d{1,2}):(\d{2})', str(text or ''))
    if not m:
        return None
    minutes = int(m.group(1)) * 60 + int(m.group(2))
    return minutes if minutes <= 1440 else None


def _window_days(raw: Any) -> List[int]:
    """Weekdays of a time window (0 = Sunday); invalid entries are skipped, an empty list means every day."""
    days = []
    for d in raw or []:
        try:
            days.append(int(d))
        except (TypeError, ValueError):
            continue
    return days or ALL_DAYS


def in_window(w: dict, now: datetime.datetime) -> bool:
    """
    Is `now` inside the time window ``{days, from, to}``? Same semantics as inWindow in server/src/popup-rules.js:
    days 0 = Sunday … 6, no days = every day, from == to = the whole day, and for windows across midnight the part
    after 0:00 belongs to the day the window started on.
    """
    days = _window_days(w.get('days'))
    start = to_minutes(w.get('from')) or 0
    end = to_minutes(w.get('to')) or 0
    minutes = now.hour * 60 + now.minute
    today = (now.weekday() + 1) % 7  # Python: Monday = 0, JavaScript: Sunday = 0
    yesterday = (today + 6) % 7
    if start == end:
        return today in days
    if start < end:
        return start <= minutes < end and today in days
    return (minutes >= start and today in days) or (minutes < end and yesterday in days)


def in_any_window(windows: Optional[Iterable[Any]], now: datetime.datetime) -> bool:
    """True if `now` lies in any of the windows; non-dict entries are ignored."""
    return any(isinstance(w, dict) and in_window(w, now) for w in (windows or []))


def should_wake(event: dict, s: dict, now: datetime.datetime) -> bool:
    """Should a wake event from the server (camera, notification, 3D print) switch the display on?"""
    if in_any_window(s.get('quietHours'), now):
        return False
    if event.get('reason') == 'camera':
        return bool(s.get('wakeOnCamera', True))
    if not s.get('wakeOnAlerts', True):
        return False
    return SEVERITY_RANK.get(event.get('severity'), 0) >= SEVERITY_RANK.get(s.get('wakeSeverity'), 0)


def scheduled_brightness(s: dict, now: datetime.datetime) -> int:
    """Brightness without a light sensor: `dimBrightness` during the dim times, `fullBrightness` otherwise."""
    dim = s.get('dimBrightness')
    full = s.get('fullBrightness')
    lo, hi = sorted((int(s['minBrightness'] if dim is None else dim), int(s['maxBrightness'] if full is None else full)))
    return lo if in_any_window(s.get('dimTimes'), now) else hi


class BrightnessSmoother:
    """
    Smooths brightness changes (exponential moving average: fast when brightening, slow when dimming, so a passing
    shadow doesn't make the screen flicker) and snaps to the target once it's within `step` percent.
    """

    def __init__(self, step: float = 2):
        self.value: Optional[float] = None
        self.step = step

    def update(self, target: int) -> int:
        """Move one step towards `target` and return the brightness to apply now."""
        if self.value is None:
            self.value = float(target)
        else:
            alpha = 0.5 if target > self.value else 0.2
            self.value += (target - self.value) * alpha
            if abs(target - self.value) < self.step:
                self.value = float(target)
        return round(self.value)


class PresenceTimer:
    """
    Decides whether the display should be on: on with presence or touch and for `screenOffSeconds` afterwards,
    plus during the "always on" windows and for `wakeSeconds` after a wake event. Without a (working) presence
    sensor, or with presence-based switching disabled, the fixed off times (`offTimes`) apply; without any, the
    display stays on.

    `now` (monotonic seconds) and `clock` (local wall-clock time) are injectable for tests.
    """

    def __init__(self, now: Callable[[], float] = time.monotonic, clock: Callable[[], datetime.datetime] = datetime.datetime.now):
        self.now = now
        self.clock = clock
        self.last_active = now()
        self.wake_until = 0.0

    def touched(self) -> None:
        """A touch/input event: restart the screen-off countdown (called from the TouchWatcher thread)."""
        self.last_active = self.now()

    def wake(self, seconds: float) -> None:
        """Keep the display on for at least `seconds` from now (never shortens a running wake)."""
        self.wake_until = max(self.wake_until, self.now() + seconds)

    def forced(self, settings: dict) -> bool:
        """On regardless of presence: inside an "always on" window or a wake period."""
        return self.now() < self.wake_until or in_any_window(settings.get('alwaysOn'), self.clock())

    def screen_on(self, presence: Optional[bool], settings: dict) -> bool:
        """Should the display be on now? `presence` None = no presence sensor data."""
        if presence is None or not settings.get('screenOff', True):
            # fixed off times; entering one (or a touch inside) keeps the screen on for screenOffSeconds
            if not in_any_window(settings.get('offTimes'), self.clock()):
                self.last_active = self.now()
                return True
        elif presence:
            self.last_active = self.now()
            return True
        if self.forced(settings):
            return True
        return self.now() - self.last_active < float(settings.get('screenOffSeconds', 180))


# --------------------------------------------------------------------------- LD2410

LD_HEAD = b'\xf4\xf3\xf2\xf1'  # report frame header
LD_TAIL = b'\xf8\xf7\xf6\xf5'  # report frame tail
LD_CMD_HEAD = b'\xfd\xfc\xfb\xfa'  # command/ack frame header
LD_CMD_TAIL = b'\x04\x03\x02\x01'  # command/ack frame tail
LD_MAX_REPORT = 64  # longest report payload; a longer length field means we locked onto noise


def parse_ld2410_payload(payload: bytes) -> Optional[dict]:
    """
    Decode the payload of a report frame (basic mode 0x02 or engineering mode 0x01); None if it isn't one.
    In engineering mode the targets are followed by the highest gates N (moving, still) and the energy (0–100)
    of gates 0 … N.
    """
    if len(payload) < 13 or payload[0] not in (0x01, 0x02) or payload[1] != 0xAA:
        return None
    state, mov_d, mov_e, still_d, still_e, det_d = struct.unpack_from('<BHBHBH', payload, 2)
    frame = {
        'state': state,  # 0 nobody, 1 moving, 2 still, 3 both
        'moving': bool(state & 1),
        'still': bool(state & 2),
        'moving_distance': mov_d,
        'moving_energy': mov_e,
        'still_distance': still_d,
        'still_energy': still_e,
        'detect_distance': det_d,
    }
    if payload[0] == 0x01 and len(payload) >= 15:
        n_moving, n_still = payload[11] + 1, payload[12] + 1
        end = 13 + n_moving + n_still
        if end <= len(payload) - 2:  # the frame ends with 0x55 0x00
            frame['moving_gates'] = list(payload[13:13 + n_moving])
            frame['still_gates'] = list(payload[13 + n_moving:end])
    return frame


def ld2410_command(word: int, value: bytes = b'') -> bytes:
    """Build an LD2410 command frame (command word and value little-endian)."""
    data = struct.pack('<H', word) + value
    return LD_CMD_HEAD + struct.pack('<H', len(data)) + data + LD_CMD_TAIL


class LD2410Parser:
    """Finds complete report frames in the UART byte stream (frames may be split across reads or surrounded by noise)."""

    def __init__(self) -> None:
        self.buf = bytearray()

    def feed(self, data: bytes) -> List[dict]:
        """Append `data` and return all frames that are complete now; incomplete data stays buffered."""
        self.buf += data
        frames = []
        while True:
            start = self.buf.find(LD_HEAD)
            if start < 0:
                del self.buf[:-3]  # keep a possibly started header
                return frames
            if start:
                del self.buf[:start]
            if len(self.buf) < 6:
                return frames
            length = struct.unpack_from('<H', self.buf, 4)[0]
            if length > LD_MAX_REPORT:  # not a report frame: skip the header
                del self.buf[:4]
                continue
            end = 6 + length + 4
            if len(self.buf) < end:
                return frames
            if self.buf[6 + length:end] == LD_TAIL:
                frame = parse_ld2410_payload(bytes(self.buf[6:6 + length]))
                if frame:
                    frames.append(frame)
                del self.buf[:end]
            else:
                del self.buf[:4]


def ld2410_presence(frame: dict, max_distance: int) -> Tuple[bool, int]:
    """(presence, distance in cm) of a frame; `max_distance` > 0 ignores targets further away."""
    dists = []
    if frame['moving']:
        dists.append(frame['moving_distance'])
    if frame['still']:
        dists.append(frame['still_distance'])
    if not dists:
        return False, 0
    distance = min(dists)
    if max_distance and distance > max_distance:
        return False, distance
    return True, distance


def radar_payload(frame: dict, max_distance: int, gate_cm: int) -> dict:
    """Live frame for the radar page: targets with distance (cm) and energy (0–100), in engineering mode per gate."""
    def target(kind: str) -> Optional[dict]:
        return {'distance': frame[f'{kind}_distance'], 'energy': frame[f'{kind}_energy']} if frame[kind] else None

    out = {'mode': 'basic', 'presence': ld2410_presence(frame, max_distance)[0], 'moving': target('moving'), 'still': target('still'), 'gateCm': gate_cm}
    if 'moving_gates' in frame:
        out['mode'] = 'engineering'
        out['gates'] = {'moving': frame['moving_gates'], 'still': frame['still_gates']}
    return out


class LD2410:
    """
    Reads the radar in a background thread (UART) or polls its OUT pin.

    The UART is preferred; if pyserial is missing or the port can't be opened, the OUT pin (if configured)
    is used instead, which only knows presence yes/no.
    """

    STALE = 5.0  # s without a frame = sensor failure

    def __init__(self, cfg: dict):
        self.cfg = cfg
        self.frame: Optional[dict] = None
        self.frame_at = 0.0
        self.error: Optional[str] = None
        self.pin: Any = None
        self.serial: Any = None
        self.parser = LD2410Parser()
        try:
            try:
                import serial  # type: ignore
            except ImportError:
                raise RuntimeError('pyserial fehlt (sudo apt install python3-serial)') from None
            self.serial = serial.Serial(cfg.get('port', '/dev/serial0'), int(cfg.get('baudrate', 256000)), timeout=0.5)
            threading.Thread(target=self._read, name='ld2410', daemon=True).start()
        except Exception as e:  # pyserial missing or UART busy
            if self.serial is not None:
                self.serial.close()
                self.serial = None
            if cfg.get('out_pin') is None:
                raise RuntimeError(f'LD2410: {e}') from e
            log(f'LD2410 UART nicht verfügbar ({e}), nutze OUT-Pin GPIO{cfg["out_pin"]}')
        if cfg.get('out_pin') is not None and self.serial is None:
            from gpiozero import DigitalInputDevice  # type: ignore
            self.pin = DigitalInputDevice(int(cfg['out_pin']), pull_up=False)

    def _read(self) -> None:
        """Reader thread: feeds the parser forever; errors are kept in `self.error` and retried every 2 s."""
        while True:
            try:
                data = self.serial.read(256)
                for f in self.parser.feed(data):
                    self.frame, self.frame_at, self.error = f, time.monotonic(), None
            except Exception as e:
                self.error = f'LD2410: {e}'
                time.sleep(2)

    def read(self, max_distance: int) -> dict:
        """Current presence readings; raises RuntimeError if the radar delivered no recent frame."""
        if self.pin is not None:
            return {'presence': bool(self.pin.value)}
        frame = self._latest()
        presence, distance = ld2410_presence(frame, max_distance)
        return {'presence': presence, 'moving': presence and frame['moving'], 'still': presence and frame['still'], 'distance': distance}

    def radar(self, max_distance: int, gate_cm: int) -> dict:
        """Live frame for the radar page (with the OUT pin only the presence)."""
        if self.pin is not None:
            return {'mode': 'pin', 'presence': bool(self.pin.value)}
        return radar_payload(self._latest(), max_distance, gate_cm)

    def set_engineering(self, on: bool) -> None:
        """Switch engineering mode (energy per distance gate) on or off; UART only."""
        if self.serial is None:
            return
        # enable configuration → engineering on/off → end configuration
        for cmd in (ld2410_command(0x00FF, b'\x01\x00'), ld2410_command(0x0062 if on else 0x0063), ld2410_command(0x00FE)):
            self.serial.write(cmd)
            time.sleep(0.1)  # the radar needs a moment per command; the parser skips its answers

    def _latest(self) -> dict:
        """The most recent frame, or RuntimeError if it is older than STALE seconds."""
        if self.frame is None or time.monotonic() - self.frame_at > self.STALE:
            raise RuntimeError(self.error or 'LD2410: keine Daten (Verkabelung TX/RX, UART aktiviert?)')
        return self.frame


# --------------------------------------------------------------------------- I²C

I2C_SLAVE = 0x0703  # ioctl selecting the slave address on /dev/i2c-N


class I2CDevice:
    """Minimal raw I²C access via /dev/i2c-N (no smbus dependency). Close it when done to free the descriptor."""

    def __init__(self, bus: int, address: int):
        import fcntl

        self.fd: Optional[int] = os.open(f'/dev/i2c-{bus}', os.O_RDWR)
        try:
            fcntl.ioctl(self.fd, I2C_SLAVE, address)
        except BaseException:
            self.close()
            raise

    def _fd(self) -> int:
        if self.fd is None:
            raise OSError(errno.EBADF, 'I²C-Gerät geschlossen')
        return self.fd

    def write(self, data: bytes) -> None:
        os.write(self._fd(), data)

    def read(self, n: int) -> bytes:
        return os.read(self._fd(), n)

    def close(self) -> None:
        """Close the descriptor; safe to call more than once."""
        fd, self.fd = self.fd, None
        if fd is not None:
            os.close(fd)


class BH1750:
    """BH1750 ambient light sensor in continuous high-resolution mode."""

    def __init__(self, cfg: dict):
        self.dev = I2CDevice(int(cfg.get('bus', 1)), int(cfg.get('address', 0x23)))
        # the agent retries a missing sensor every minute, so a failed start must not leak the descriptor
        try:
            self.dev.write(b'\x01')  # power on
            self.dev.write(b'\x10')  # continuous high resolution (1 lx, 120 ms)
            time.sleep(0.2)
        except BaseException:
            self.dev.close()
            raise

    def read(self) -> dict:
        """Current illuminance as ``{'lux': …}``."""
        data = self.dev.read(2)
        if len(data) != 2:
            raise RuntimeError('BH1750: unvollständige Antwort')
        return {'lux': round(((data[0] << 8) | data[1]) / 1.2, 1)}  # 1.2 counts per lx (datasheet)


def scd41_words(data: bytes) -> List[int]:
    """Check the CRC of every 16-bit word (2 bytes + CRC) and return the values."""
    if len(data) % 3:
        raise RuntimeError('SCD41: unvollständige Antwort')
    words = []
    for i in range(0, len(data), 3):
        chunk = data[i:i + 2]
        if sensirion_crc(chunk) != data[i + 2]:
            raise RuntimeError('SCD41: CRC-Fehler')
        words.append((chunk[0] << 8) | chunk[1])
    return words


def scd41_convert(words: List[int]) -> dict:
    """Raw SCD41 measurement words → CO₂ (ppm), temperature (°C) and relative humidity (%), formulas from the datasheet."""
    co2, t_raw, rh_raw = words
    return {'co2': co2, 'temperature': round(-45 + 175 * t_raw / 65535, 2), 'humidity': round(100 * rh_raw / 65535, 1)}


class SCD41:
    """
    Sensirion SCD41 in periodic measurement mode (a new value every 5 s).

    The first value takes up to 5 s; for 30 s after a (re)start a missing value is not an error yet. Afterwards
    the last value is reused for up to 30 s, then ``read`` raises so the agent reopens the sensor.
    """

    STARTUP = 30.0  # s a fresh start may take without a value
    MAX_AGE = 30.0  # s the last value stays valid

    def __init__(self, cfg: dict, altitude: int):
        self.dev = I2CDevice(int(cfg.get('bus', 1)), 0x62)
        self.altitude: Optional[int] = None
        self.last: Optional[dict] = None
        self.last_at = 0.0
        self.started_at = 0.0
        try:
            self.start(altitude)
        except BaseException:
            self.dev.close()
            raise

    def cmd(self, code: int, arg: Optional[int] = None) -> None:
        """Send a 16-bit command, optionally with one argument word plus its CRC."""
        data = struct.pack('>H', code)
        if arg is not None:
            word = struct.pack('>H', arg)
            data += word + bytes([sensirion_crc(word)])
        self.dev.write(data)

    def start(self, altitude: int) -> None:
        """(Re)start periodic measurement; the altitude can only be set while the sensor is idle."""
        self.cmd(0x3F86)  # stop_periodic_measurement
        time.sleep(0.5)  # the sensor needs 500 ms to stop
        self.cmd(0x2427, max(0, min(3000, int(altitude))))  # set_sensor_altitude
        time.sleep(0.01)
        self.cmd(0x21B1)  # start_periodic_measurement (every 5 s)
        self.started_at = time.monotonic()
        self.altitude = altitude

    def read(self, altitude: int) -> Optional[dict]:
        """Latest measurement, None while still starting up; raises RuntimeError if values stopped arriving."""
        if altitude != self.altitude:
            self.start(altitude)
        self.cmd(0xE4B8)  # get_data_ready_status
        time.sleep(0.001)
        ready = scd41_words(self.dev.read(3))[0] & 0x07FF  # lower 11 bits 0 = no new value
        if ready:
            self.cmd(0xEC05)  # read_measurement
            time.sleep(0.001)
            self.last, self.last_at = scd41_convert(scd41_words(self.dev.read(9))), time.monotonic()
        now = time.monotonic()
        if self.last is None and now - self.started_at <= self.STARTUP:
            return None
        if self.last is None or now - self.last_at > self.MAX_AGE:
            raise RuntimeError('SCD41: keine Messwerte')
        return dict(self.last)


# --------------------------------------------------------------------------- Display


def run(cmd: List[str], env: Optional[dict] = None) -> None:
    """Run a display command with a timeout; raises CalledProcessError (with stderr) or TimeoutExpired."""
    subprocess.run(cmd, check=True, timeout=COMMAND_TIMEOUT, env={**os.environ, **(env or {})}, stdout=subprocess.DEVNULL, stderr=subprocess.PIPE)


def run_shell(command: str) -> None:
    """Run a user-configured shell command (on/off/brightness) with a timeout, keeping stderr for error messages."""
    subprocess.run(command, shell=True, check=True, timeout=COMMAND_TIMEOUT, stdout=subprocess.DEVNULL, stderr=subprocess.PIPE)


def wayland_env() -> dict:
    """Environment for wlr-randr when the agent runs as a service (socket of the running desktop session)."""
    runtime = os.environ.get('XDG_RUNTIME_DIR') or f'/run/user/{os.getuid()}'
    if os.environ.get('WAYLAND_DISPLAY'):
        return {'XDG_RUNTIME_DIR': runtime}
    sockets = sorted(p for p in glob.glob(os.path.join(runtime, 'wayland-*')) if not p.endswith('.lock'))
    return {'XDG_RUNTIME_DIR': runtime, 'WAYLAND_DISPLAY': os.path.basename(sockets[0])} if sockets else {}


class Display:
    """
    Switches the display and sets its brightness with one of several methods (sysfs backlight, wlr-randr, xset,
    ddcutil or custom commands). Remembers the applied state so repeated calls don't spawn processes.
    """

    def __init__(self, cfg: dict):
        self.cfg = cfg
        self.method: str = cfg.get('method', 'auto')
        self.backlight: Optional[str] = None
        self.max = 255
        if self.method == 'auto':
            self.method = self.detect()
        if self.method == 'backlight':
            base = cfg.get('backlight') or next(iter(sorted(glob.glob('/sys/class/backlight/*'))), None)
            if not base:
                raise RuntimeError('Display: keine Hintergrundbeleuchtung unter /sys/class/backlight')
            self.backlight = base if base.startswith('/') else f'/sys/class/backlight/{base}'
            with open(os.path.join(self.backlight, 'max_brightness')) as f:
                self.max = int(f.read().strip() or 255)
        self.on: Optional[bool] = None
        self.brightness: Optional[int] = None

    def detect(self) -> str:
        """Pick the first method that is available on this system ('none' if nothing works)."""
        if self.cfg.get('on_command') or self.cfg.get('brightness_command'):
            return 'command'
        if glob.glob('/sys/class/backlight/*'):
            return 'backlight'
        if shutil.which('wlr-randr') and wayland_env():
            return 'wlr-randr'
        if shutil.which('xset') and (os.environ.get('DISPLAY') or os.path.exists('/tmp/.X11-unix/X0')):
            return 'xset'
        if shutil.which('ddcutil'):
            return 'ddcutil'
        return 'none'

    @property
    def dims(self) -> bool:
        """Can this method set the brightness?"""
        return self.method in ('backlight', 'ddcutil') or (self.method == 'command' and bool(self.cfg.get('brightness_command')))

    def _write_backlight(self, name: str, value: str) -> None:
        assert self.backlight is not None
        with open(os.path.join(self.backlight, name), 'w') as f:
            f.write(value)

    def set_power(self, on: bool) -> None:
        """Switch the display on or off (no-op if unchanged); raises on failure so the next call retries."""
        if on == self.on or self.method == 'none':
            return
        m = self.method
        if m == 'backlight':
            self._write_backlight('bl_power', '0' if on else '4')  # FB_BLANK_UNBLANK / FB_BLANK_POWERDOWN
        elif m == 'wlr-randr':
            outputs = [self.cfg['output']] if self.cfg.get('output') else self.wlr_outputs()
            if not outputs:  # no session yet: don't remember the state, try again on the next call
                raise RuntimeError('wlr-randr: keine Ausgänge gefunden')
            for o in outputs:
                run(['wlr-randr', '--output', o, '--on' if on else '--off'], wayland_env())
        elif m == 'xset':
            run(['xset', 'dpms', 'force', 'on' if on else 'off'], {'DISPLAY': os.environ.get('DISPLAY', ':0')})
        elif m == 'ddcutil':
            run(['ddcutil', 'setvcp', 'D6', '01' if on else '04'])  # VCP D6 = power mode (01 on, 04 off)
        elif m == 'command':
            cmd = self.cfg.get('on_command' if on else 'off_command')
            if cmd:
                run_shell(cmd)
        self.on = on
        log('Display', 'an' if on else 'aus')

    def wlr_outputs(self) -> List[str]:
        """Names of all outputs reported by wlr-randr (lines that are not indented)."""
        out = subprocess.run(['wlr-randr'], capture_output=True, text=True, timeout=COMMAND_TIMEOUT, env={**os.environ, **wayland_env()}).stdout
        return [line.split()[0] for line in out.splitlines() if line.strip() and not line[0].isspace()]

    def set_brightness(self, percent: int) -> None:
        """Set the brightness (1–100 %; 0 would turn some backlights off); no-op if unchanged or unsupported."""
        percent = max(1, min(100, int(percent)))
        if percent == self.brightness or not self.dims:
            return
        if self.method == 'backlight':
            self._write_backlight('brightness', str(max(1, round(self.max * percent / 100))))
        elif self.method == 'ddcutil':
            run(['ddcutil', 'setvcp', '10', str(percent)])  # VCP 10 = luminance
        elif self.method == 'command':
            run_shell(self.cfg['brightness_command'].replace('{brightness}', str(percent)))
        self.brightness = percent


class TouchWatcher:
    """Reports input on /dev/input/event* (touch, mouse, keyboard) from a background thread to wake the display."""

    RESCAN = 30.0  # s between two scans for new input devices

    def __init__(self, on_touch: Callable[[], None]):
        self.on_touch = on_touch
        threading.Thread(target=self._run, name='touch', daemon=True).start()

    @staticmethod
    def _close(fds: Dict[int, str], fd: int) -> None:
        fds.pop(fd, None)
        try:
            os.close(fd)
        except OSError:
            pass

    def _scan(self, fds: Dict[int, str]) -> None:
        """Open input devices that appeared since the last scan (unreadable ones are skipped)."""
        known = set(fds.values())
        for path in glob.glob('/dev/input/event*'):
            if path not in known:
                try:
                    fds[os.open(path, os.O_RDONLY | os.O_NONBLOCK)] = path
                except OSError:
                    pass

    def _run(self) -> None:
        import select

        fds: Dict[int, str] = {}
        scanned_at: Optional[float] = None
        while True:
            try:
                # rescanning on every event would glob the directory several times per second while someone types
                if scanned_at is None or not fds or time.monotonic() - scanned_at >= self.RESCAN:
                    self._scan(fds)
                    scanned_at = time.monotonic()
                if not fds:
                    time.sleep(self.RESCAN)
                    continue
                ready, _, _ = select.select(list(fds), [], [], self.RESCAN)
                for fd in ready:
                    try:
                        data = os.read(fd, 4096)
                    except BlockingIOError:
                        continue
                    except OSError:  # device removed
                        self._close(fds, fd)
                        continue
                    if data:
                        self.on_touch()
                    else:  # EOF: the device is gone, keeping it would make select spin
                        self._close(fds, fd)
            except Exception as e:  # e.g. select() on a descriptor that vanished: start over instead of dying
                log(f'Eingabegeräte: {e}')
                for fd in list(fds):
                    self._close(fds, fd)
                time.sleep(5)


def sibling_url(report_url: str, name: str) -> str:
    """Other agent endpoint next to the report URL (…/api/kiosk/report?token= → …/api/kiosk/<name>?token=), else ''."""
    u = urllib.parse.urlsplit(report_url)
    if not u.path.endswith('/report'):
        return ''
    return urllib.parse.urlunsplit(u._replace(path=u.path[: -len('report')] + name))


def events_url(report_url: str) -> str:
    """URL of the event stream (wake events, live radar requests)."""
    return sibling_url(report_url, 'events')


def radar_url(report_url: str) -> str:
    """URL for the live frames of the presence radar."""
    return sibling_url(report_url, 'radar')


def parse_sse(lines: Iterable[Any]) -> Iterator[str]:
    """
    Yield the data of every event of a server-sent events stream (lines as bytes or str). Multiple ``data:`` lines
    are joined with newlines; comments (``: ping``) and other fields are ignored.
    """
    data: List[str] = []
    for raw in lines:
        line = (raw.decode('utf-8', 'replace') if isinstance(raw, bytes) else raw).rstrip('\r\n')
        if not line:
            if data:
                yield '\n'.join(data)
            data = []
        elif line.startswith('data:'):
            data.append(line[6:] if line.startswith('data: ') else line[5:])


class WakeStream:
    """Keeps a connection to GET /api/kiosk/events open (background thread) and forwards every event immediately."""

    def __init__(self, url: str, insecure: bool, on_event: Callable[[dict, float], None]):
        self.url = url
        self.ctx = tls_context(url, insecure)
        self.on_event = on_event
        self.error: Optional[str] = None
        threading.Thread(target=self._run, name='events', daemon=True).start()

    def _dispatch(self, data: str) -> None:
        try:
            event = json.loads(data)
        except ValueError:
            return
        if not isinstance(event, dict):
            return
        try:
            self.on_event(event, 0.0)
        except Exception as e:  # a bad event must not drop the connection
            log(f'Ereignis nicht verarbeitet: {e}')

    def _run(self) -> None:
        while True:
            try:
                req = urllib.request.Request(self.url, headers={'Accept': 'text/event-stream'})
                # the server sends a ping every 25 s, so a silent connection is a dead one
                with urllib.request.urlopen(req, timeout=70, context=self.ctx) as res:
                    if self.error is not None:
                        log('Ereignis-Stream verbunden')
                    self.error = None
                    for data in parse_sse(res):
                        self._dispatch(data)
                raise RuntimeError('Verbindung beendet')
            except Exception as e:
                msg = f'Ereignis-Stream: {e}'
                if msg != self.error:  # log each distinct problem once, not every retry
                    log(msg + f' (neuer Versuch alle {STREAM_RETRY} s)')
                self.error = msg
            time.sleep(STREAM_RETRY)


class RadarStream:
    """
    Sends live frames of the presence radar to POST /api/kiosk/radar while HomeApp asks for them (someone has the
    radar page open). Every answer says whether anyone is still watching; without answers the stream ends after
    `linger` s. The connection is kept alive so not every frame costs a new TLS handshake.

    `frame` produces the next frame (called in the stream thread); `on_idle` is called once when streaming stops.
    """

    def __init__(self, url: str, insecure: bool, agent_id: str, frame: Callable[[], dict], on_idle: Callable[[], None], interval: float = RADAR_INTERVAL, linger: float = RADAR_LINGER):
        u = urllib.parse.urlsplit(url)
        self.https = u.scheme == 'https'
        self.host, self.port = u.hostname, u.port
        self.path = urllib.parse.urlunsplit(('', '', u.path, u.query, ''))
        self.ctx = tls_context(url, insecure)
        self.agent_id = agent_id
        self.frame = frame
        self.on_idle = on_idle
        self.interval = interval
        self.linger = linger
        self.until = 0.0
        self.requests = 0
        self.conn: Optional[http.client.HTTPConnection] = None
        self.error: Optional[str] = None
        self.wakeup = threading.Event()
        threading.Thread(target=self._run, name='radar', daemon=True).start()

    def request(self) -> None:
        """The server wants live frames (event stream or report answer); may be called from any thread."""
        self.requests += 1
        self.until = time.monotonic() + self.linger
        self.wakeup.set()

    def _connection(self) -> http.client.HTTPConnection:
        if self.conn is None:
            if self.https:
                self.conn = http.client.HTTPSConnection(self.host, self.port, timeout=5, context=self.ctx)
            else:
                self.conn = http.client.HTTPConnection(self.host, self.port, timeout=5)
        return self.conn

    def _post(self, body: dict) -> dict:
        """POST one frame and return the decoded answer (an empty dict if it isn't a JSON object)."""
        conn = self._connection()
        conn.request('POST', self.path, body=json.dumps(body).encode(), headers={'Content-Type': 'application/json'})
        res = conn.getresponse()
        data = res.read()  # always drain the body, otherwise the keep-alive connection can't be reused
        if res.status != 200:
            raise RuntimeError(f'HTTP {res.status}' + (' (Token falsch?)' if res.status == 403 else ''))
        answer = json.loads(data or b'{}')
        return answer if isinstance(answer, dict) else {}

    def _close(self) -> None:
        conn, self.conn = self.conn, None
        if conn is not None:
            conn.close()

    def _run(self) -> None:
        active = False
        while True:
            if time.monotonic() >= self.until:
                self._close()
                if active:
                    active = False
                    log('Radar-Live-Ansicht beendet')
                    try:
                        self.on_idle()
                    except Exception as e:
                        log(f'Radar-Live-Ansicht: {e}')
                self.wakeup.wait()
                self.wakeup.clear()
                continue
            if not active:
                active = True
                log('Radar-Live-Ansicht gestartet')
            started = time.monotonic()
            requests = self.requests
            try:
                answer = self._post({'id': self.agent_id, 'radar': self.frame()})
                self.error = None
                if answer.get('live'):
                    self.until = max(self.until, time.monotonic() + self.linger)
                elif self.requests == requests:  # a request during this post wins over its answer
                    self.until = 0.0
            except Exception as e:
                self._close()  # the connection may be half-broken; open a fresh one next time
                msg = f'Radar-Live-Ansicht: {e}'
                if msg != self.error:
                    log(msg)
                self.error = msg
                time.sleep(1)
            time.sleep(max(0.0, self.interval - (time.monotonic() - started)))


# --------------------------------------------------------------------------- Agent


class Agent:
    """
    Main loop: reads the sensors, controls the display and reports to HomeApp.

    Sensors are opened lazily and reopened at most once per minute after a failure, so a missing or broken sensor
    only produces an entry in `sensor_errors` (shown in HomeApp) instead of stopping the agent.
    """

    def __init__(self, config: dict):
        self.config = config
        self.settings: dict = dict(DEFAULT_SETTINGS)
        self.sensors: dict = {}
        self.sensor_errors: Dict[str, str] = {}
        self.retry_at: Dict[str, float] = {}
        self.timer = PresenceTimer()
        self.smoother = BrightnessSmoother()
        self.display: Optional[Display] = None
        self.display_error: Optional[str] = None
        self.values: dict = {}
        self.last_report = 0.0
        self.reported_key: Optional[tuple] = None
        self.lux_at = self.co2_at = 0.0
        self.wake_lock = threading.Lock()
        self.wake_seen: collections.deque = collections.deque(maxlen=50)  # ids: the stream and the reports deliver the same event
        self.radar_stream: Optional[RadarStream] = None
        self.engineering = False  # LD2410 switched to engineering mode for the live radar
        try:
            self.display = Display(config['display'])
            log('Display-Steuerung:', self.display.method)
        except Exception as e:
            self.display_error = str(e)
            log(e)
        if config.get('touch_wake', True):
            TouchWatcher(self.timer.touched)

    def on_wake(self, event: dict, age: float) -> None:
        """Wake event from the server (`age` = seconds since the event); each event id is handled only once."""
        wid = event.get('id')
        with self.wake_lock:  # called from the event stream thread and the main loop
            if not wid or wid in self.wake_seen:
                return
            self.wake_seen.append(wid)
        remaining = float(self.settings['wakeSeconds']) - age
        if remaining <= 0:
            return
        what = f'{event.get("reason")} {event.get("title") or ""}'.strip()
        if not should_wake(event, self.settings, self.timer.clock()):
            log('Weck-Ereignis ignoriert (Ruhezeit oder Einstellung):', what)
            return
        self.timer.wake(remaining)
        log('Display geweckt:', what)

    def on_event(self, event: dict, age: float) -> None:
        """Event from the server: live radar request or wake event."""
        if event.get('type') == 'radar':
            self.request_radar()
        else:
            self.on_wake(event, age)

    def request_radar(self) -> None:
        """Someone has the radar page open: send live frames (only with a presence radar)."""
        if self.radar_stream is not None and self.config.get('ld2410', {}).get('enabled', True):
            self.radar_stream.request()

    def radar_frame(self) -> dict:
        """Live frame for the radar stream (runs in its thread); switches engineering mode on with the first frame."""
        radar = self.sensors.get('ld2410')
        if radar is None:
            return {'mode': 'none', 'error': self.sensor_errors.get('ld2410') or 'LD2410: noch nicht bereit'}
        if not self.engineering and radar.serial is not None:
            self.engineering = True  # set first: a failing command must not be retried four times per second
            try:
                radar.set_engineering(True)
            except Exception as e:
                log(f'LD2410: Engineering-Modus nicht verfügbar ({e})')
        cfg = self.config.get('ld2410', {})
        try:
            return radar.radar(int(self.settings['presenceMaxDistance']), int(cfg.get('gate_cm', 75)))
        except Exception as e:
            return {'mode': 'none', 'error': str(e)}

    def radar_idle(self) -> None:
        """Nobody is watching anymore: switch the radar back to normal mode."""
        radar = self.sensors.get('ld2410')
        if self.engineering and radar is not None:
            self.engineering = False
            try:
                radar.set_engineering(False)
            except Exception as e:
                log(f'LD2410: Engineering-Modus nicht ausgeschaltet ({e})')

    def sensor(self, name: str) -> Any:
        """
        The sensor object for `name` ('ld2410', 'bh1750', 'scd41'), opening it if needed; None if disabled,
        waiting for its retry or failing to open (the error is recorded via `fail`).
        """
        cfg = self.config.get(name, {})
        if not cfg.get('enabled', True):
            return None
        if name in self.sensors:
            return self.sensors[name]
        if time.monotonic() < self.retry_at.get(name, 0):
            return None
        try:
            if name == 'ld2410':
                s: Any = LD2410(cfg)
            elif name == 'bh1750':
                s = BH1750(cfg)
            else:
                s = SCD41(cfg, int(self.settings['co2Altitude']))
            self.sensors[name] = s
            self.sensor_errors.pop(name, None)
            log(f'{name} bereit')
            return s
        except Exception as e:
            self.fail(name, e)
            return None

    def fail(self, name: str, e: Exception) -> None:
        """Record a sensor error (logged once per distinct message), drop the sensor and schedule a retry."""
        msg = str(e) if name.upper() in str(e).upper() else f'{name.upper()}: {e}'
        if self.sensor_errors.get(name) != msg:
            log(msg)
        self.sensor_errors[name] = msg
        self.retry_at[name] = time.monotonic() + SENSOR_RETRY
        s = self.sensors.pop(name, None)
        # I²C sensors hold a descriptor; the LD2410 reader thread keeps running and recovers on its own
        if s is not None and name != 'ld2410' and hasattr(s, 'dev'):
            try:
                s.dev.close()
            except OSError:
                pass

    def _measure_presence(self) -> Optional[bool]:
        """Read the radar into `values`; None (and no presence values) if there is no usable radar data."""
        presence = None
        radar = self.sensor('ld2410')
        if radar:
            try:
                r = radar.read(int(self.settings['presenceMaxDistance']))
                presence = r['presence']
                self.values.update(r)
                self.sensor_errors.pop('ld2410', None)
            except Exception as e:
                self.sensor_errors['ld2410'] = str(e)  # the reader thread keeps trying; no re-open needed
        if presence is None:
            for key in PRESENCE_KEYS:
                self.values.pop(key, None)
        return presence

    def _measure_light(self) -> None:
        light = self.sensor('bh1750')
        if light:
            try:
                self.values.update(light.read())
            except Exception as e:
                self.values.pop('lux', None)
                self.fail('bh1750', e)

    def _measure_co2(self) -> None:
        co2 = self.sensor('scd41')
        self.co2_at = time.monotonic()  # after opening: a (re)start takes a while and counts as the first wait
        if co2:
            try:
                v = co2.read(int(self.settings['co2Altitude']))
                if v is not None:
                    v['temperature'] = round(v['temperature'] + float(self.settings['temperatureOffset']), 1)
                    self.values.update(v)
            except Exception as e:
                for key in SCD41_KEYS:
                    self.values.pop(key, None)
                self.fail('scd41', e)

    def measure(self) -> Optional[bool]:
        """Read all due sensors into `values` (light every 2 s, CO₂ every 5 s) and return the presence (None = unknown)."""
        now = time.monotonic()
        presence = self._measure_presence()
        if now - self.lux_at >= 2:
            self.lux_at = now
            self._measure_light()
        if now - self.co2_at >= 5:
            self._measure_co2()
        return presence

    def control(self, presence: Optional[bool]) -> None:
        """Apply display power and brightness; errors are recorded in `display_error` and retried next time."""
        if not self.display:
            return
        on = self.timer.screen_on(presence, self.settings)
        try:
            if on:
                if self.settings['autoBrightness'] and 'lux' in self.values:
                    target = brightness_for(self.values['lux'], self.settings)
                else:  # no light sensor (or automatic brightness off): fixed dim times
                    target = scheduled_brightness(self.settings, self.timer.clock())
                self.display.set_brightness(self.smoother.update(target))
            self.display.set_power(on)
            self.display_error = None
        except Exception as e:
            msg = f'Display ({self.display.method}): {describe_error(e)}'
            if msg != self.display_error:
                log(msg)
            self.display_error = msg

    def payload(self) -> dict:
        """Report body for POST /api/kiosk/report."""
        errors = list(self.sensor_errors.values()) + ([self.display_error] if self.display_error else [])
        display: Dict[str, Any] = {'method': self.display.method if self.display else 'none'}
        if self.display and self.display.on is not None:
            display['on'] = self.display.on
            display['wake'] = self.timer.forced(self.settings)
        if self.display and self.display.brightness is not None and self.display.dims:
            display['brightness'] = self.display.brightness
        live_radar = self.config.get('ld2410', {}).get('enabled', True) and bool(radar_url(self.config.get('url', '')))
        return {
            'id': self.config['id'],
            'name': self.config.get('name') or self.config['id'],
            'version': VERSION,
            'features': ['radar'] if live_radar else [],
            'sensors': self.values,
            'display': display,
            'errors': errors,
        }

    def _apply_answer(self, answer: dict) -> None:
        """Take over settings, a pending wake event and the live radar request from a report answer."""
        if isinstance(answer.get('settings'), dict):
            self.settings = merge(DEFAULT_SETTINGS, answer['settings'])
        wake = answer.get('wake')
        if isinstance(wake, dict):  # fallback if the event stream is interrupted (e.g. by a proxy)
            try:
                age = float(wake.get('ageMs') or 0) / 1000
            except (TypeError, ValueError):
                age = 0.0
            self.on_wake(wake, age)
        if answer.get('radar') is True:  # same fallback for the live radar
            self.request_radar()

    def report(self) -> None:
        """Send the current values to HomeApp and apply its answer; failures are only logged (next report retries)."""
        url = self.config['url']
        if not url:
            return
        data = json.dumps(self.payload()).encode()
        req = urllib.request.Request(url, data=data, method='POST', headers={'Content-Type': 'application/json'})
        try:
            with urllib.request.urlopen(req, timeout=8, context=tls_context(url, self.config.get('insecure_tls', True))) as res:
                answer = json.loads(res.read() or b'{}')
            if isinstance(answer, dict):
                self._apply_answer(answer)
        except urllib.error.HTTPError as e:
            log(f'Melden fehlgeschlagen: HTTP {e.code}' + (' (Token falsch?)' if e.code == 403 else ''))
        except Exception as e:  # URLError, timeouts, invalid JSON, …
            log(f'Melden fehlgeschlagen: {getattr(e, "reason", None) or e}')

    def loop(self) -> None:
        """Run forever: measure and control every 0.5 s, report on changes or every `intervalSeconds`."""
        url = self.config['url']
        log(f'HomeApp Kiosk-Agent {VERSION} als „{self.config["id"]}“ → {url.split("?")[0] or "(keine URL)"}')
        insecure = self.config.get('insecure_tls', True)
        live_url, stream_url = radar_url(url), events_url(url)
        if live_url:
            self.radar_stream = RadarStream(live_url, insecure, self.config['id'], self.radar_frame, self.radar_idle)
        if stream_url:
            WakeStream(stream_url, insecure, self.on_event)
        fd_checked = time.monotonic()
        while True:
            presence = self.measure()
            self.control(presence)
            now = time.monotonic()
            # presence and screen changes are reported right away (at most once per second), everything else in the interval
            key = (self.values.get('presence'), self.display.on if self.display else None, self.timer.forced(self.settings))
            if now - self.last_report >= float(self.settings['intervalSeconds']) or (key != self.reported_key and now - self.last_report >= 1):
                self.reported_key = key
                self.last_report = now
                self.report()
            # safety net: with no descriptors left the display can no longer be switched, so let systemd restart us
            if now - fd_checked >= 60:
                fd_checked = now
                if fds_nearly_exhausted():
                    log('Fast alle Dateideskriptoren belegt (Leck?), beende den Agenten; systemd startet ihn neu')
                    sys.exit(1)
            time.sleep(0.5)


def load_config(path: str) -> dict:
    """Read the JSON config file and merge it over DEFAULT_CONFIG; raises OSError or ValueError."""
    with open(path, encoding='utf-8') as f:
        data = json.load(f)
    if not isinstance(data, dict):
        raise ValueError('JSON-Objekt erwartet')
    cfg = merge(DEFAULT_CONFIG, data)
    cfg['id'] = str(cfg['id']).strip().lower()
    return cfg


def main(argv: Optional[List[str]] = None) -> None:
    """Command line entry point (see the module docstring)."""
    p = argparse.ArgumentParser(description='HomeApp Kiosk-Agent (LD2410, BH1750, SCD41, Display-Steuerung)')
    p.add_argument('--config', default='/etc/homeapp-kiosk.json')
    p.add_argument('--once', action='store_true', help='Sensoren einmal lesen, Werte ausgeben und beenden')
    p.add_argument('--test-display', action='store_true', help='Display 5 s aus- und wieder einschalten')
    args = p.parse_args(argv)
    try:
        config = load_config(args.config)
    except (OSError, ValueError) as e:  # ValueError includes invalid JSON
        sys.exit(f'Konfiguration {args.config}: {e}')
    agent = Agent(config)
    if args.test_display:
        if not agent.display:
            sys.exit(agent.display_error or 'keine Display-Steuerung')
        try:
            agent.display.set_power(False)
            time.sleep(5)
        finally:
            agent.display.set_power(True)  # never leave the screen dark, even on Ctrl+C
        return
    if args.once:
        deadline = time.monotonic() + 7  # the SCD41 needs up to 5 s for its first value
        while time.monotonic() < deadline:
            agent.measure()
            time.sleep(0.5)
        print(json.dumps(agent.payload(), indent=2, ensure_ascii=False))
        return
    agent.loop()


if __name__ == '__main__':
    try:
        main()
    except KeyboardInterrupt:
        pass
