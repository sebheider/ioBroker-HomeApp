#!/usr/bin/env python3
"""
HomeApp kiosk agent: sensors and display control for a Raspberry Pi behind a wall display.

HomeApp runs inside the ioBroker web adapter and is served at ``http(s)://<ioBroker host>:<web port>/homeapp/``
(web port 8082 by default). The Pi shows that page in a kiosk browser; this optional agent runs next to the
browser as a systemd service and

* reads the sensors (each one is optional):
    - HLK-LD2410 presence radar on the UART (preferred) or only its OUT pin,
    - BH1750 ambient light sensor on I²C (address 0x23),
    - Sensirion SCD41 CO₂ sensor on I²C (address 0x62; CO₂, temperature, relative humidity),
* switches the display off when nobody is around and back on for presence, touch and wake events (camera
  pop-ups and new notifications, except during quiet hours), keeps it on during the "always on" windows,
* makes the backlight follow the ambient light, and
* reports all readings to HomeApp, which turns them into datapoints ``homeapp.kiosk.<id>.<reading>``.

Without a presence radar the display is switched off during fixed "off times"; without a light sensor it is
dimmed during fixed "dim times". All schedules are evaluated in the local time of the Pi.

Configuration
    The local JSON file (``--config``, default /etc/homeapp-kiosk.json; see config.example.json and
    DEFAULT_CONFIG) holds only what the server cannot know: the report URL including the token, the id of this
    display, the sensor wiring and the display method. Everything else (screen-off delay, schedules, brightness
    curve, …) is edited in HomeApp under Settings → Kiosk sensors and arrives with every report answer
    (DEFAULT_SETTINGS applies until the first answer).

HTTP protocol
    All endpoints sit next to the report URL (only its last path segment differs) and authenticate with its
    ``?token=``, e.g. ``http://192.168.1.10:8082/homeapp/api/kiosk/report?token=…``:

    POST …/api/kiosk/report  body ``Agent.payload()`` = {id, name, version, features, sensors, display, errors};
                             answer {settings, wake?, radar?}: the settings, the latest wake event and whether
                             someone wants the live radar
    GET  …/api/kiosk/events  server-sent events: ``{id, reason, severity, title, ageMs}`` per wake event and
                             ``{"type": "radar"}`` when someone opens the radar page
    POST …/api/kiosk/radar   body {id, radar: frame}; answer {ok, live}, live = keep sending frames

Threads and data flow
    main     ``Agent.loop`` every 0.5 s: ``SensorHub.measure`` reads the sensors → ``Agent.control``
             (``PresenceTimer`` decides on/off, ``target_brightness`` and ``BrightnessSmoother`` the brightness,
             ``Display`` applies both) → ``Agent.report`` on state changes or every ``intervalSeconds``
    ld2410   ``LD2410`` reads the UART byte stream and keeps the latest radar frame
    touch    ``TouchWatcher`` restarts the screen-off countdown on every input event (/dev/input/event*)
    events   ``WakeStream`` keeps the event stream open: wake events go to ``Agent.on_wake``, live radar requests
             to ``RadarStream.request``; the report answers repeat both as a fallback
    radar    ``RadarStream`` posts about four live frames per second while someone has the radar page open;
             meanwhile the LD2410 runs in engineering mode (energy per distance gate)

Server counterpart: server/src/kiosk/routes.js (HTTP endpoints), hub.js (wake and radar events), settings.js
(sanitizeKiosk: the settings) and server/src/popup-rules.js (time window semantics).

Python standard library only (3.9+) and a single file, so it can be copied to the Pi and run as is. The LD2410
on the UART needs pyserial (``sudo apt install python3-serial``), its OUT pin gpiozero (preinstalled on Raspberry
Pi OS).

Usage:  python3 homeapp_kiosk.py [--config /etc/homeapp-kiosk.json] [--once] [--test-display]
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
from collections.abc import Callable, Iterable, Iterator, Sequence
from typing import Any, Optional, Union

VERSION = '1.3.0'
DEFAULT_CONFIG_PATH = '/etc/homeapp-kiosk.json'

Config = dict[str, Any]  # local configuration file, see DEFAULT_CONFIG
Settings = dict[str, Any]  # agent settings sent by the server, see DEFAULT_SETTINGS
Readings = dict[str, Any]  # sensor readings as reported in the "sensors" object
Frame = dict[str, Any]  # decoded LD2410 report frame, see parse_ld2410_payload
Message = dict[str, Any]  # JSON object exchanged with the server (report, answer, event, live frame)

# --------------------------------------------------------------------------- timing

LOOP_INTERVAL = 0.5  # s between two passes of the main loop (measure, control, report if due)
LIGHT_INTERVAL = 2.0  # s between two BH1750 readings
CO2_INTERVAL = 5.0  # s between two SCD41 readings (its measurement period)
REPORT_MIN_GAP = 1.0  # s: changes of presence or screen state are reported right away, but at most this often
REPORT_TIMEOUT = 8  # s for one report request
SENSOR_RETRY = 60.0  # s until a failed sensor is opened again
COMMAND_TIMEOUT = 10  # s an external display command (wlr-randr, xset, ddcutil, custom) may take
STREAM_RETRY = 10  # s between two connection attempts of the event stream
STREAM_TIMEOUT = 70  # s of silence after which the event stream counts as dead (the server pings every 25 s)
RADAR_INTERVAL = 0.25  # s between two live radar frames
RADAR_LINGER = 10.0  # s the live radar keeps running after the server last asked for it
RADAR_TIMEOUT = 5  # s for one live radar request
RADAR_ERROR_PAUSE = 1.0  # s to wait after a failed live radar request
FD_CHECK_INTERVAL = 60.0  # s between two checks for a file descriptor leak
ONCE_SECONDS = 7.0  # s --once measures (the SCD41 needs up to 5 s for its first value)
TEST_DISPLAY_SECONDS = 5.0  # s --test-display keeps the display off
WAKE_HISTORY = 50  # number of wake event ids remembered (stream and report answers deliver the same event)

# --------------------------------------------------------------------------- defaults

ALL_DAYS = (0, 1, 2, 3, 4, 5, 6)  # weekdays as in JavaScript: 0 = Sunday … 6 = Saturday
SEVERITY_RANK = {'info': 0, 'warning': 1, 'alarm': 2}  # severities of wake events, see `wakeSeverity`

# Settings used until the server has answered (must match sanitizeKiosk in server/src/kiosk/settings.js).
DEFAULT_SETTINGS: Settings = {
    'screenOff': True,  # switch the display off without presence
    'screenOffSeconds': 180,  # … after this many seconds without presence or touch
    'alwaysOn': [],  # time windows {days, from, to} in which the display stays on
    'wakeOnCamera': True,  # camera pop-ups switch the display on
    'wakeOnAlerts': True,  # new notifications switch the display on …
    'wakeSeverity': 'info',  # … from this severity on
    'wakeSeconds': 120,  # how long a wake event keeps the display on
    'quietHours': [{'days': list(ALL_DAYS), 'from': '22:00', 'to': '06:00'}],  # no wake events in these windows
    'offTimes': [],  # without presence data: windows in which the display is off
    'dimTimes': [],  # without light data: windows in which the display is dimmed
    'dimBrightness': None,  # brightness during the dim times; None (older server) = minBrightness
    'fullBrightness': None,  # brightness outside the dim times; None (older server) = maxBrightness
    'autoBrightness': True,  # follow the ambient light
    'minBrightness': 15,  # brightness (%) at luxDark and below
    'maxBrightness': 100,  # brightness (%) at luxBright and above
    'luxDark': 5,
    'luxBright': 400,
    'presenceMaxDistance': 0,  # cm; targets further away are ignored (0 = no limit)
    'intervalSeconds': 10,  # report interval without changes
    'co2Altitude': 0,  # m above sea level, for the SCD41 pressure compensation
    'temperatureOffset': 0,  # K added to the SCD41 temperature (self-heating of the Pi)
}

# Local configuration file (see config.example.json); missing keys fall back to these values.
DEFAULT_CONFIG: Config = {
    # report URL from HomeApp (Settings → Kiosk sensors), e.g. http://<ioBroker>:8082/homeapp/api/kiosk/report?token=…
    'url': '',
    'id': socket.gethostname().split('.')[0].lower(),  # short name: datapoints homeapp.kiosk.<id>.…
    'name': '',  # name shown in HomeApp (empty = id)
    'insecure_tls': True,  # https only: accept a self-signed certificate of the web adapter (no verification)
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
        'brightness_command': '',  # {brightness} is replaced by 1–100
    },
    'touch_wake': True,  # input on /dev/input/event* restarts the screen-off countdown
}

# Readings that only exist while the presence radar delivers data.
PRESENCE_KEYS = ('presence', 'moving', 'still', 'distance')
# Readings of the SCD41.
SCD41_KEYS = ('co2', 'temperature', 'humidity')


# --------------------------------------------------------------------------- general helpers


def log(*args: Any) -> None:
    """Print a line with the time of day (the systemd journal adds the date) and flush it right away."""
    print(time.strftime('%H:%M:%S'), *args, flush=True)


def log_if_new(message: str, previous: Optional[str]) -> str:
    """
    Log `message` unless it equals `previous`, and return it.

    Callers remember the returned message, so a lasting problem is logged once instead of on every retry:
    ``self.error = log_if_new(f'…: {e}', self.error)``.
    """
    if message != previous:
        log(message)
    return message


def merge(base: dict, extra: Optional[dict]) -> dict:
    """Recursively merge `extra` over `base` (nested dicts are merged, everything else replaced); returns a new dict."""
    out = dict(base)
    for key, value in (extra or {}).items():
        out[key] = merge(out[key], value) if isinstance(out.get(key), dict) and isinstance(value, dict) else value
    return out


def describe_error(e: BaseException) -> str:
    """Human readable error text; for failed commands the (decoded) stderr output tells more than the exit code."""
    if isinstance(e, subprocess.TimeoutExpired):
        return str(e)  # its stderr is partial output and would hide the actual problem
    stderr = getattr(e, 'stderr', None)
    if isinstance(stderr, bytes):
        stderr = stderr.decode('utf-8', 'replace')
    if isinstance(stderr, str) and stderr.strip():
        return stderr.strip()
    return str(e)


def http_error_text(status: int) -> str:
    """Short description of a failed HTTP request; 403 is what the server answers to a wrong token."""
    return f'HTTP {status}' + (' (wrong token?)' if status == 403 else '')


def tls_context(url: str, insecure: bool) -> Optional[ssl.SSLContext]:
    """
    SSL context for a HomeApp URL: without certificate verification for https with `insecure_tls` (self-signed
    certificate of the web adapter), otherwise None (the default, verifying context; plain http ignores it).
    """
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


# --------------------------------------------------------------------------- schedules


def to_minutes(text: Any) -> Optional[int]:
    """"HH:MM" → minutes since midnight (24:00 allowed); None if invalid."""
    match = re.fullmatch(r'(\d{1,2}):(\d{2})', str(text or ''))
    if not match:
        return None
    minutes = int(match.group(1)) * 60 + int(match.group(2))
    return minutes if minutes <= 1440 else None


def window_days(raw: Any) -> Sequence[int]:
    """Weekdays of a time window (0 = Sunday); invalid entries are skipped, no valid day means every day."""
    days = []
    for day in raw or []:
        try:
            days.append(int(day))
        except (TypeError, ValueError):
            continue
    return days or ALL_DAYS


def in_window(window: dict, now: datetime.datetime) -> bool:
    """
    Is `now` inside the time window ``{days, from, to}``? Same semantics as inWindow in server/src/popup-rules.js:
    days 0 = Sunday … 6, no days = every day, from == to = the whole day, and for windows across midnight the part
    after 0:00 belongs to the day the window started on.
    """
    days = window_days(window.get('days'))
    start = to_minutes(window.get('from')) or 0
    end = to_minutes(window.get('to')) or 0
    minutes = now.hour * 60 + now.minute
    today = (now.weekday() + 1) % 7  # Python: Monday = 0, JavaScript: Sunday = 0
    yesterday = (today + 6) % 7
    if start == end:
        return today in days
    if start < end:
        return start <= minutes < end and today in days
    return (minutes >= start and today in days) or (minutes < end and yesterday in days)


def in_any_window(windows: Optional[Iterable[Any]], now: datetime.datetime) -> bool:
    """True if `now` lies in any of the windows; entries that are not dicts are ignored."""
    return any(isinstance(window, dict) and in_window(window, now) for window in (windows or []))


def should_wake(event: Message, settings: Settings, now: datetime.datetime) -> bool:
    """Should a wake event from the server (camera, notification, 3D print) switch the display on?"""
    if in_any_window(settings.get('quietHours'), now):
        return False
    if event.get('reason') == 'camera':
        return bool(settings.get('wakeOnCamera', True))
    if not settings.get('wakeOnAlerts', True):
        return False
    return SEVERITY_RANK.get(event.get('severity'), 0) >= SEVERITY_RANK.get(settings.get('wakeSeverity'), 0)


# --------------------------------------------------------------------------- brightness


def brightness_for(lux: Optional[float], settings: Settings) -> int:
    """
    Target brightness (%) for the ambient light: logarithmic between `luxDark` (→ minBrightness) and `luxBright`
    (→ maxBrightness), because perceived brightness is roughly logarithmic. Unknown light = maximum.
    """
    low, high = sorted((int(settings['minBrightness']), int(settings['maxBrightness'])))
    if lux is None:
        return high
    dark = max(0.1, float(settings['luxDark']))  # log(0) is undefined
    bright = max(dark + 1, float(settings['luxBright']))
    if lux <= dark:
        return low
    if lux >= bright:
        return high
    share = (math.log(lux) - math.log(dark)) / (math.log(bright) - math.log(dark))
    return round(low + (high - low) * share)


def scheduled_brightness(settings: Settings, now: datetime.datetime) -> int:
    """Brightness without a light sensor: `dimBrightness` during the dim times, `fullBrightness` otherwise."""
    dim = settings.get('dimBrightness')
    full = settings.get('fullBrightness')
    low, high = sorted((
        int(settings['minBrightness'] if dim is None else dim),
        int(settings['maxBrightness'] if full is None else full),
    ))
    return low if in_any_window(settings.get('dimTimes'), now) else high


def target_brightness(lux: Optional[float], settings: Settings, now: datetime.datetime) -> int:
    """
    Brightness (%) the display should have now: the light curve with automatic brightness and a light reading,
    otherwise (no light sensor or automatic brightness off) the fixed dim times.
    """
    if settings['autoBrightness'] and lux is not None:
        return brightness_for(lux, settings)
    return scheduled_brightness(settings, now)


class BrightnessSmoother:
    """
    Smooths brightness changes with an exponential moving average: fast when brightening, slow when dimming, so a
    passing shadow doesn't make the screen flicker. Snaps to the target once it is within `step` percent.
    """

    RISE = 0.5  # share of the remaining difference applied per step when brightening
    FALL = 0.2  # … when dimming

    def __init__(self, step: float = 2):
        self.value: Optional[float] = None
        self.step = step

    def update(self, target: int) -> int:
        """Move one step towards `target` and return the brightness to apply now."""
        if self.value is None:
            self.value = float(target)
        else:
            self.value += (target - self.value) * (self.RISE if target > self.value else self.FALL)
            if abs(target - self.value) < self.step:
                self.value = float(target)
        return round(self.value)


# --------------------------------------------------------------------------- screen on/off decision


class PresenceTimer:
    """
    Decides whether the display should be on.

    The display is on with presence or touch and for `screenOffSeconds` afterwards, during the "always on"
    windows and for `wakeSeconds` after a wake event. Without (working) presence data, or with presence-based
    switching disabled, the fixed off times (`offTimes`) take the place of presence: outside of them the display
    is on, inside of them it goes off after the usual delay.

    `now` (monotonic seconds) and `clock` (local wall-clock time) are injectable for tests.
    """

    def __init__(self, now: Callable[[], float] = time.monotonic,
                 clock: Callable[[], datetime.datetime] = datetime.datetime.now):
        self.now = now
        self.clock = clock
        self.last_active = now()
        self.wake_until = 0.0

    def touched(self) -> None:
        """A touch or other input event: restart the screen-off countdown (called from the TouchWatcher thread)."""
        self.last_active = self.now()

    def wake(self, seconds: float) -> None:
        """Keep the display on for at least `seconds` from now (never shortens a running wake period)."""
        self.wake_until = max(self.wake_until, self.now() + seconds)

    def forced(self, settings: Settings) -> bool:
        """On regardless of presence: inside an "always on" window or a wake period."""
        return self.now() < self.wake_until or in_any_window(settings.get('alwaysOn'), self.clock())

    def screen_on(self, presence: Optional[bool], settings: Settings) -> bool:
        """Should the display be on now? `presence` None = no presence data."""
        if self._active(presence, settings):
            self.last_active = self.now()
            return True
        if self.forced(settings):
            return True
        return self.now() - self.last_active < float(settings.get('screenOffSeconds', 180))

    def _active(self, presence: Optional[bool], settings: Settings) -> bool:
        """
        Does the current state count as activity? With presence-based switching that is the presence itself;
        otherwise every moment outside the off times, so entering an off time starts the usual countdown.
        """
        if presence is None or not settings.get('screenOff', True):
            return not in_any_window(settings.get('offTimes'), self.clock())
        return presence


# --------------------------------------------------------------------------- LD2410 protocol
#
# Report frame (sent continuously by the radar):  LD_HEAD, payload length (uint16 LE), payload, LD_TAIL
# Report payload:
#   0     type: LD_ENGINEERING (0x01) or LD_BASIC (0x02)
#   1     0xAA
#   2–10  LD_TARGETS: target state (0 none, 1 moving, 2 still, 3 both), moving target distance (cm) and energy
#         (0–100), still target distance and energy, detection distance
#   engineering mode only: 11 highest moving gate N, 12 highest still gate M, then the energies of moving
#         gates 0 … N and still gates 0 … M, then light level and OUT pin state (ignored)
#   last two bytes: 0x55, 0x00
# Command frame (sent to the radar, which answers with an ack frame of the same format):
#   LD_CMD_HEAD, data length (uint16 LE), command word (uint16 LE), value, LD_CMD_TAIL

LD_HEAD = b'\xf4\xf3\xf2\xf1'  # report frame header
LD_TAIL = b'\xf8\xf7\xf6\xf5'  # report frame tail
LD_CMD_HEAD = b'\xfd\xfc\xfb\xfa'  # command/ack frame header
LD_CMD_TAIL = b'\x04\x03\x02\x01'  # command/ack frame tail
LD_PAYLOAD_AT = len(LD_HEAD) + 2  # the payload follows the header and its length
LD_MAX_REPORT = 64  # longest report payload; a longer length field means we locked onto noise
LD_ENGINEERING = 0x01  # payload type of an engineering mode report
LD_BASIC = 0x02  # payload type of a basic report
LD_TARGETS = struct.Struct('<BHBHBH')
LD_TARGETS_AT = 2
LD_GATES_AT = LD_TARGETS_AT + LD_TARGETS.size + 2  # first gate energy (after the two highest gate numbers)
LD_PAYLOAD_TAIL = 2  # 0x55 0x00 at the end of every payload
LD_ENABLE_CONFIG = 0x00FF  # command: enter configuration mode (value: protocol version 1)
LD_END_CONFIG = 0x00FE  # command: leave configuration mode
LD_ENGINEERING_ON = 0x0062  # command: report engineering frames
LD_ENGINEERING_OFF = 0x0063  # command: report basic frames


def parse_ld2410_payload(payload: bytes) -> Optional[Frame]:
    """
    Decode the payload of a report frame (basic or engineering mode); None if it isn't one.

    In engineering mode the frame additionally gets ``moving_gates`` and ``still_gates``: the energy (0–100) per
    distance gate, starting with the nearest one.
    """
    if (len(payload) < LD_TARGETS_AT + LD_TARGETS.size + LD_PAYLOAD_TAIL
            or payload[0] not in (LD_ENGINEERING, LD_BASIC) or payload[1] != 0xAA):
        return None
    state, moving_distance, moving_energy, still_distance, still_energy, detect_distance = \
        LD_TARGETS.unpack_from(payload, LD_TARGETS_AT)
    frame: Frame = {
        'state': state,  # 0 nobody, 1 moving, 2 still, 3 both
        'moving': bool(state & 1),
        'still': bool(state & 2),
        'moving_distance': moving_distance,
        'moving_energy': moving_energy,
        'still_distance': still_distance,
        'still_energy': still_energy,
        'detect_distance': detect_distance,
    }
    if payload[0] == LD_ENGINEERING and len(payload) >= LD_GATES_AT + LD_PAYLOAD_TAIL:
        moving_count = payload[LD_GATES_AT - 2] + 1
        still_count = payload[LD_GATES_AT - 1] + 1
        still_at = LD_GATES_AT + moving_count
        end = still_at + still_count
        if end <= len(payload) - LD_PAYLOAD_TAIL:
            frame['moving_gates'] = list(payload[LD_GATES_AT:still_at])
            frame['still_gates'] = list(payload[still_at:end])
    return frame


def ld2410_command(word: int, value: bytes = b'') -> bytes:
    """Build an LD2410 command frame (command word and value little-endian)."""
    data = struct.pack('<H', word) + value
    return LD_CMD_HEAD + struct.pack('<H', len(data)) + data + LD_CMD_TAIL


class LD2410Parser:
    """
    Finds complete report frames in the UART byte stream. Frames may be split across reads or surrounded by noise
    and command acks; everything that isn't a valid report frame is skipped.
    """

    def __init__(self) -> None:
        self.buf = bytearray()

    def feed(self, data: bytes) -> list[Frame]:
        """Append `data` and return all frames that are complete now; an incomplete frame stays buffered."""
        self.buf += data
        frames = []
        while True:
            start = self.buf.find(LD_HEAD)
            if start < 0:
                del self.buf[:-(len(LD_HEAD) - 1)]  # keep a possibly started header
                return frames
            del self.buf[:start]
            if len(self.buf) < LD_PAYLOAD_AT:
                return frames
            length = struct.unpack_from('<H', self.buf, len(LD_HEAD))[0]
            if length > LD_MAX_REPORT:  # not a report frame: skip its header
                del self.buf[:len(LD_HEAD)]
                continue
            tail_at = LD_PAYLOAD_AT + length
            end = tail_at + len(LD_TAIL)
            if len(self.buf) < end:
                return frames
            if self.buf[tail_at:end] != LD_TAIL:
                del self.buf[:len(LD_HEAD)]
                continue
            frame = parse_ld2410_payload(bytes(self.buf[LD_PAYLOAD_AT:tail_at]))
            if frame:
                frames.append(frame)
            del self.buf[:end]


def ld2410_presence(frame: Frame, max_distance: int) -> tuple[bool, int]:
    """(presence, distance in cm of the nearest target) of a frame; `max_distance` > 0 ignores targets further away."""
    distances = [frame[f'{kind}_distance'] for kind in ('moving', 'still') if frame[kind]]
    if not distances:
        return False, 0
    distance = min(distances)
    if max_distance and distance > max_distance:
        return False, distance
    return True, distance


def radar_payload(frame: Frame, max_distance: int, gate_cm: int) -> Message:
    """
    Live frame for the radar page: presence, both targets with distance (cm) and energy (0–100) – shown even beyond
    `max_distance` – and, in engineering mode, the energy per distance gate of `gate_cm` width.
    """
    def target(kind: str) -> Optional[dict]:
        return {'distance': frame[f'{kind}_distance'], 'energy': frame[f'{kind}_energy']} if frame[kind] else None

    out: Message = {
        'mode': 'basic',
        'presence': ld2410_presence(frame, max_distance)[0],
        'moving': target('moving'),
        'still': target('still'),
        'gateCm': gate_cm,
    }
    if 'moving_gates' in frame:
        out['mode'] = 'engineering'
        out['gates'] = {'moving': frame['moving_gates'], 'still': frame['still_gates']}
    return out


# --------------------------------------------------------------------------- LD2410 driver


class LD2410:
    """
    HLK-LD2410 presence radar: reads the UART in a background thread or polls the OUT pin.

    The UART is preferred; if pyserial is missing or the port can't be opened, the OUT pin (if configured) is used
    instead, which only knows presence yes/no.
    """

    STALE = 5.0  # s without a frame = sensor failure
    READ_SIZE = 256  # bytes per UART read
    ERROR_PAUSE = 2.0  # s the reader thread waits after a UART error
    COMMAND_PAUSE = 0.1  # s the radar needs per configuration command

    def __init__(self, cfg: Config):
        self.cfg = cfg
        self.frame: Optional[Frame] = None
        self.frame_at = 0.0
        self.error: Optional[str] = None
        self.pin: Any = None  # gpiozero.DigitalInputDevice when only the OUT pin is used
        self.serial: Any = None  # serial.Serial when the UART is used
        self.parser = LD2410Parser()
        try:
            self.serial = self._open_serial(cfg)
            threading.Thread(target=self._read_forever, name='ld2410', daemon=True).start()
        except Exception as e:  # pyserial missing or UART busy
            self._close_serial()
            if cfg.get('out_pin') is None:
                raise RuntimeError(f'LD2410: {e}') from e
            log(f'LD2410 UART not available ({e}), using the OUT pin GPIO{cfg["out_pin"]}')
            from gpiozero import DigitalInputDevice  # type: ignore

            self.pin = DigitalInputDevice(int(cfg['out_pin']), pull_up=False)

    @staticmethod
    def _open_serial(cfg: Config) -> Any:
        """Open the UART configured in `cfg`; RuntimeError if pyserial is missing."""
        try:
            import serial  # type: ignore
        except ImportError:
            raise RuntimeError('pyserial is missing (sudo apt install python3-serial)') from None
        return serial.Serial(cfg.get('port', '/dev/serial0'), int(cfg.get('baudrate', 256000)), timeout=0.5)

    def _close_serial(self) -> None:
        port, self.serial = self.serial, None
        if port is not None:
            port.close()

    def _read_forever(self) -> None:
        """Reader thread: feeds the parser forever; an error is kept in `error` and retried every ERROR_PAUSE s."""
        while True:
            try:
                for frame in self.parser.feed(self.serial.read(self.READ_SIZE)):
                    self.frame, self.frame_at, self.error = frame, time.monotonic(), None
            except Exception as e:
                self.error = f'LD2410: {e}'
                time.sleep(self.ERROR_PAUSE)

    def read(self, max_distance: int) -> Readings:
        """Current presence readings; RuntimeError if the radar delivered no recent frame."""
        if self.pin is not None:
            return {'presence': bool(self.pin.value)}
        frame = self._latest()
        presence, distance = ld2410_presence(frame, max_distance)
        return {
            'presence': presence,
            'moving': presence and frame['moving'],
            'still': presence and frame['still'],
            'distance': distance,
        }

    def radar(self, max_distance: int, gate_cm: int) -> Message:
        """Live frame for the radar page (with the OUT pin only the presence)."""
        if self.pin is not None:
            return {'mode': 'pin', 'presence': bool(self.pin.value)}
        return radar_payload(self._latest(), max_distance, gate_cm)

    def set_engineering(self, on: bool) -> None:
        """Switch engineering mode (energy per distance gate) on or off; UART only. The parser skips the acks."""
        if self.serial is None:
            return
        commands = (
            ld2410_command(LD_ENABLE_CONFIG, b'\x01\x00'),
            ld2410_command(LD_ENGINEERING_ON if on else LD_ENGINEERING_OFF),
            ld2410_command(LD_END_CONFIG),
        )
        for command in commands:
            self.serial.write(command)
            time.sleep(self.COMMAND_PAUSE)

    def close(self) -> None:
        """Nothing to release: the reader thread keeps running and recovers from UART errors on its own."""

    def _latest(self) -> Frame:
        """The most recent frame; RuntimeError if it is older than STALE seconds."""
        if self.frame is None or time.monotonic() - self.frame_at > self.STALE:
            raise RuntimeError(self.error or 'LD2410: no data (TX/RX wiring correct, UART enabled?)')
        return self.frame


# --------------------------------------------------------------------------- I²C sensors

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
            raise OSError(errno.EBADF, 'I²C device closed')
        return self.fd

    def write(self, data: bytes) -> None:
        """Write `data` to the device in one transfer."""
        os.write(self._fd(), data)

    def read(self, size: int) -> bytes:
        """Read up to `size` bytes from the device in one transfer."""
        return os.read(self._fd(), size)

    def close(self) -> None:
        """Close the descriptor; safe to call more than once."""
        fd, self.fd = self.fd, None
        if fd is not None:
            os.close(fd)


BH1750_POWER_ON = b'\x01'
BH1750_CONTINUOUS_HIGH_RES = b'\x10'  # 1 lx resolution, a new value every 120 ms
BH1750_COUNTS_PER_LUX = 1.2  # datasheet


class BH1750:
    """BH1750 ambient light sensor in continuous high-resolution mode."""

    def __init__(self, cfg: Config):
        self.dev = I2CDevice(int(cfg.get('bus', 1)), int(cfg.get('address', 0x23)))
        # the agent retries a missing sensor every minute, so a failed start must not leak the descriptor
        try:
            self.dev.write(BH1750_POWER_ON)
            self.dev.write(BH1750_CONTINUOUS_HIGH_RES)
            time.sleep(0.2)  # first measurement
        except BaseException:
            self.dev.close()
            raise

    def read(self) -> Readings:
        """Current illuminance as ``{'lux': …}``."""
        data = self.dev.read(2)
        if len(data) != 2:
            raise RuntimeError('BH1750: incomplete answer')
        return {'lux': round(((data[0] << 8) | data[1]) / BH1750_COUNTS_PER_LUX, 1)}

    def close(self) -> None:
        """Release the I²C descriptor."""
        self.dev.close()


def sensirion_crc(data: bytes) -> int:
    """CRC-8 used by Sensirion sensors (polynomial 0x31, initial value 0xFF)."""
    crc = 0xFF
    for byte in data:
        crc ^= byte
        for _ in range(8):
            crc = ((crc << 1) ^ 0x31) & 0xFF if crc & 0x80 else (crc << 1) & 0xFF
    return crc


def scd41_words(data: bytes) -> list[int]:
    """Check the CRC of every 16-bit word (2 bytes big-endian + CRC) of an SCD41 answer and return the values."""
    if len(data) % 3:
        raise RuntimeError('SCD41: incomplete answer')
    words = []
    for i in range(0, len(data), 3):
        word = data[i:i + 2]
        if sensirion_crc(word) != data[i + 2]:
            raise RuntimeError('SCD41: CRC error')
        words.append((word[0] << 8) | word[1])
    return words


def scd41_convert(words: list[int]) -> Readings:
    """Raw SCD41 measurement words → CO₂ (ppm), temperature (°C) and relative humidity (%), as in the datasheet."""
    co2, t_raw, rh_raw = words
    return {'co2': co2, 'temperature': round(-45 + 175 * t_raw / 65535, 2), 'humidity': round(100 * rh_raw / 65535, 1)}


SCD41_ADDRESS = 0x62
SCD41_STOP_PERIODIC = 0x3F86  # stop_periodic_measurement (takes 500 ms)
SCD41_SET_ALTITUDE = 0x2427  # set_sensor_altitude (m, only while idle)
SCD41_START_PERIODIC = 0x21B1  # start_periodic_measurement (a value every 5 s)
SCD41_DATA_READY = 0xE4B8  # get_data_ready_status (lower 11 bits 0 = no new value)
SCD41_READ_MEASUREMENT = 0xEC05  # read_measurement (CO₂, temperature, humidity)
SCD41_MAX_ALTITUDE = 3000  # m, the sensor's limit


class SCD41:
    """
    Sensirion SCD41 in periodic measurement mode (a new value every 5 s).

    The first value takes up to 5 s; for STARTUP seconds after a (re)start a missing value is not an error yet.
    Afterwards the last value is reused for up to MAX_AGE seconds, then ``read`` raises so the agent reopens the
    sensor.
    """

    STARTUP = 30.0  # s a fresh start may take without a value
    MAX_AGE = 30.0  # s the last value stays valid

    def __init__(self, cfg: Config, altitude: int):
        self.dev = I2CDevice(int(cfg.get('bus', 1)), SCD41_ADDRESS)
        self.altitude: Optional[int] = None
        self.last: Optional[Readings] = None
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

    def _query(self, code: int, words: int) -> list[int]:
        """Send a read command and return the `words` checked answer words."""
        self.cmd(code)
        time.sleep(0.001)  # execution time of the read commands
        return scd41_words(self.dev.read(3 * words))

    def start(self, altitude: int) -> None:
        """(Re)start periodic measurement; the altitude can only be set while the sensor is idle."""
        self.cmd(SCD41_STOP_PERIODIC)
        time.sleep(0.5)  # the sensor needs 500 ms to stop
        self.cmd(SCD41_SET_ALTITUDE, max(0, min(SCD41_MAX_ALTITUDE, int(altitude))))
        time.sleep(0.01)
        self.cmd(SCD41_START_PERIODIC)
        self.started_at = time.monotonic()
        self.altitude = altitude

    def read(self, altitude: int) -> Optional[Readings]:
        """Latest measurement; None while still starting up; RuntimeError if values stopped arriving."""
        if altitude != self.altitude:
            self.start(altitude)
        if self._query(SCD41_DATA_READY, 1)[0] & 0x07FF:
            self.last, self.last_at = scd41_convert(self._query(SCD41_READ_MEASUREMENT, 3)), time.monotonic()
        now = time.monotonic()
        if self.last is None and now - self.started_at <= self.STARTUP:
            return None
        if self.last is None or now - self.last_at > self.MAX_AGE:
            raise RuntimeError('SCD41: no readings')
        return dict(self.last)

    def close(self) -> None:
        """Release the I²C descriptor."""
        self.dev.close()


Sensor = Union[LD2410, BH1750, SCD41]


# --------------------------------------------------------------------------- sensor management


class SensorHub:
    """
    Owns the sensors ('ld2410', 'bh1750', 'scd41') and collects their readings in `values`.

    Sensors are opened lazily and reopened at most once per SENSOR_RETRY seconds after a failure, so a missing or
    broken sensor only produces an entry in `errors` (shown in HomeApp) instead of stopping the agent.
    """

    def __init__(self, config: Config):
        self.config = config
        self.devices: dict[str, Sensor] = {}  # open sensors by name
        self.errors: dict[str, str] = {}  # current error per sensor name
        self.retry_at: dict[str, float] = {}  # monotonic time from which a failed sensor may be opened again
        self.values: Readings = {}  # latest readings of all sensors
        self.light_at = 0.0  # last BH1750 reading
        self.co2_at = 0.0  # last SCD41 reading

    def enabled(self, name: str) -> bool:
        """Is the sensor `name` enabled in the configuration (default: yes)?"""
        return bool(self.config.get(name, {}).get('enabled', True))

    def opened(self, name: str) -> Optional[Sensor]:
        """The sensor `name` if it is open; never opens it, so it may be called from other threads."""
        return self.devices.get(name)

    def open(self, name: str, settings: Settings) -> Optional[Sensor]:
        """
        The sensor object for `name`, opening it if needed; None if it is disabled, waiting for its retry or
        failing to open (the error is recorded via `fail`).
        """
        if not self.enabled(name):
            return None
        if name in self.devices:
            return self.devices[name]
        if time.monotonic() < self.retry_at.get(name, 0):
            return None
        try:
            device = self._create(name, settings)
        except Exception as e:
            self.fail(name, e)
            return None
        self.devices[name] = device
        self.errors.pop(name, None)
        log(f'{name} ready')
        return device

    def _create(self, name: str, settings: Settings) -> Sensor:
        cfg = self.config.get(name, {})
        if name == 'ld2410':
            return LD2410(cfg)
        if name == 'bh1750':
            return BH1750(cfg)
        return SCD41(cfg, int(settings['co2Altitude']))

    def fail(self, name: str, error: Exception) -> None:
        """Record a sensor error (logged once per distinct message), close the sensor and schedule a retry."""
        text = str(error)
        message = text if name.upper() in text.upper() else f'{name.upper()}: {text}'
        self.errors[name] = log_if_new(message, self.errors.get(name))
        self.retry_at[name] = time.monotonic() + SENSOR_RETRY
        device = self.devices.pop(name, None)
        if device is not None:
            try:
                device.close()
            except OSError:
                pass

    def measure(self, settings: Settings) -> Optional[bool]:
        """
        Read the radar and all other sensors that are due (light every LIGHT_INTERVAL, CO₂ every CO2_INTERVAL
        seconds) into `values`; returns the presence (None = no presence data).
        """
        now = time.monotonic()
        presence = self._measure_presence(settings)
        if now - self.light_at >= LIGHT_INTERVAL:
            self.light_at = now
            self._measure_light(settings)
        if now - self.co2_at >= CO2_INTERVAL:
            self._measure_co2(settings)
        return presence

    def _measure_presence(self, settings: Settings) -> Optional[bool]:
        """Read the radar; None (and no presence values) if there is no usable radar data."""
        presence = None
        radar = self.open('ld2410', settings)
        if radar:
            try:
                readings = radar.read(int(settings['presenceMaxDistance']))
                presence = readings['presence']
                self.values.update(readings)
                self.errors.pop('ld2410', None)
            except Exception as e:
                self.errors['ld2410'] = str(e)  # the reader thread keeps trying, no need to reopen
        if presence is None:
            for key in PRESENCE_KEYS:
                self.values.pop(key, None)
        return presence

    def _measure_light(self, settings: Settings) -> None:
        light = self.open('bh1750', settings)
        if light:
            try:
                self.values.update(light.read())
            except Exception as e:
                self.values.pop('lux', None)
                self.fail('bh1750', e)

    def _measure_co2(self, settings: Settings) -> None:
        co2 = self.open('scd41', settings)
        self.co2_at = time.monotonic()  # after opening: a (re)start takes a while and counts as the first wait
        if co2:
            try:
                readings = co2.read(int(settings['co2Altitude']))
                if readings is not None:
                    readings['temperature'] = round(readings['temperature'] + float(settings['temperatureOffset']), 1)
                    self.values.update(readings)
            except Exception as e:
                for key in SCD41_KEYS:
                    self.values.pop(key, None)
                self.fail('scd41', e)


# --------------------------------------------------------------------------- display

BACKLIGHT_ROOT = '/sys/class/backlight'


def run_command(cmd: list[str], env: Optional[dict] = None) -> None:
    """Run a display command with a timeout; raises CalledProcessError (with stderr) or TimeoutExpired."""
    subprocess.run(cmd, check=True, timeout=COMMAND_TIMEOUT, env={**os.environ, **(env or {})},
                   stdout=subprocess.DEVNULL, stderr=subprocess.PIPE)


def run_shell(command: str) -> None:
    """Run a user-configured shell command (on/off/brightness) with a timeout, keeping stderr for error messages."""
    subprocess.run(command, shell=True, check=True, timeout=COMMAND_TIMEOUT,
                   stdout=subprocess.DEVNULL, stderr=subprocess.PIPE)


def wayland_env() -> dict:
    """Environment for wlr-randr when the agent runs as a service (socket of the running desktop session)."""
    runtime = os.environ.get('XDG_RUNTIME_DIR') or f'/run/user/{os.getuid()}'
    if os.environ.get('WAYLAND_DISPLAY'):
        return {'XDG_RUNTIME_DIR': runtime}
    sockets = sorted(p for p in glob.glob(os.path.join(runtime, 'wayland-*')) if not p.endswith('.lock'))
    return {'XDG_RUNTIME_DIR': runtime, 'WAYLAND_DISPLAY': os.path.basename(sockets[0])} if sockets else {}


class Display:
    """
    Switches the display and sets its brightness with one of several methods: sysfs backlight, wlr-randr (Wayland),
    xset (X11), ddcutil (DDC/CI) or custom commands. Remembers the applied state, so repeated calls with the same
    value don't spawn processes.
    """

    def __init__(self, cfg: Config):
        self.cfg = cfg
        self.method: str = cfg.get('method', 'auto')
        self.backlight: Optional[str] = None  # sysfs directory of the backlight method
        self.max_brightness = 255  # raw value of 100 % with the backlight method
        self.on: Optional[bool] = None  # applied power state (None = not set yet)
        self.brightness: Optional[int] = None  # applied brightness in % (None = not set yet)
        if self.method == 'auto':
            self.method = self.detect()
        if self.method == 'backlight':
            self.backlight, self.max_brightness = self._find_backlight()

    def detect(self) -> str:
        """Pick the first method that is available on this system ('none' if nothing works)."""
        if self.cfg.get('on_command') or self.cfg.get('brightness_command'):
            return 'command'
        if glob.glob(f'{BACKLIGHT_ROOT}/*'):
            return 'backlight'
        if shutil.which('wlr-randr') and wayland_env():
            return 'wlr-randr'
        if shutil.which('xset') and (os.environ.get('DISPLAY') or os.path.exists('/tmp/.X11-unix/X0')):
            return 'xset'
        if shutil.which('ddcutil'):
            return 'ddcutil'
        return 'none'

    def _find_backlight(self) -> tuple[str, int]:
        """Directory and maximum raw brightness of the configured (or first) sysfs backlight."""
        name = self.cfg.get('backlight') or min(glob.glob(f'{BACKLIGHT_ROOT}/*'), default=None)
        if not name:
            raise RuntimeError(f'Display: no backlight found under {BACKLIGHT_ROOT}')
        path = name if name.startswith('/') else f'{BACKLIGHT_ROOT}/{name}'
        with open(os.path.join(path, 'max_brightness')) as f:
            return path, int(f.read().strip() or 255)

    @property
    def can_dim(self) -> bool:
        """Can this method set the brightness?"""
        return self.method in ('backlight', 'ddcutil') or (self.method == 'command' and bool(self.cfg.get('brightness_command')))

    def _write_backlight(self, name: str, value: str) -> None:
        assert self.backlight is not None
        with open(os.path.join(self.backlight, name), 'w') as f:
            f.write(value)

    def set_power(self, on: bool) -> None:
        """Switch the display on or off (no-op if unchanged); raises on failure, so the next call retries."""
        if on == self.on or self.method == 'none':
            return
        self._switch(on)
        self.on = on
        log('Display', 'on' if on else 'off')

    def _switch(self, on: bool) -> None:
        if self.method == 'backlight':
            self._write_backlight('bl_power', '0' if on else '4')  # FB_BLANK_UNBLANK / FB_BLANK_POWERDOWN
        elif self.method == 'wlr-randr':
            outputs = [self.cfg['output']] if self.cfg.get('output') else self.wlr_outputs()
            if not outputs:  # no desktop session yet: fail, so the state isn't remembered and the next call retries
                raise RuntimeError('wlr-randr: no outputs found')
            for output in outputs:
                run_command(['wlr-randr', '--output', output, '--on' if on else '--off'], wayland_env())
        elif self.method == 'xset':
            run_command(['xset', 'dpms', 'force', 'on' if on else 'off'], {'DISPLAY': os.environ.get('DISPLAY', ':0')})
        elif self.method == 'ddcutil':
            run_command(['ddcutil', 'setvcp', 'D6', '01' if on else '04'])  # VCP D6 = power mode (01 on, 04 off)
        elif self.method == 'command':
            command = self.cfg.get('on_command' if on else 'off_command')
            if command:
                run_shell(command)

    def wlr_outputs(self) -> list[str]:
        """Names of all outputs reported by wlr-randr (its lines that are not indented)."""
        out = subprocess.run(['wlr-randr'], capture_output=True, text=True, timeout=COMMAND_TIMEOUT,
                             env={**os.environ, **wayland_env()}).stdout
        return [line.split()[0] for line in out.splitlines() if line.strip() and not line[0].isspace()]

    def set_brightness(self, percent: int) -> None:
        """Set the brightness (1–100 %; 0 would switch some backlights off); no-op if unchanged or unsupported."""
        percent = max(1, min(100, int(percent)))
        if percent == self.brightness or not self.can_dim:
            return
        if self.method == 'backlight':
            self._write_backlight('brightness', str(max(1, round(self.max_brightness * percent / 100))))
        elif self.method == 'ddcutil':
            run_command(['ddcutil', 'setvcp', '10', str(percent)])  # VCP 10 = luminance
        elif self.method == 'command':
            run_shell(self.cfg['brightness_command'].replace('{brightness}', str(percent)))
        self.brightness = percent


class TouchWatcher:
    """Reports input on /dev/input/event* (touch, mouse, keyboard) from a background thread to wake the display."""

    RESCAN = 30.0  # s between two scans for new input devices
    ERROR_PAUSE = 5.0  # s to wait after an unexpected error before starting over

    def __init__(self, on_touch: Callable[[], None]):
        self.on_touch = on_touch
        threading.Thread(target=self._run, name='touch', daemon=True).start()

    @staticmethod
    def _close(fds: dict[int, str], fd: int) -> None:
        fds.pop(fd, None)
        try:
            os.close(fd)
        except OSError:
            pass

    @staticmethod
    def _scan(fds: dict[int, str]) -> None:
        """Open the input devices that appeared since the last scan (unreadable ones are skipped)."""
        known = set(fds.values())
        for path in glob.glob('/dev/input/event*'):
            if path not in known:
                try:
                    fds[os.open(path, os.O_RDONLY | os.O_NONBLOCK)] = path
                except OSError:
                    pass

    def _read_input(self, fds: dict[int, str], fd: int) -> bool:
        """Drain the ready descriptor `fd`; True if it delivered input. Devices that are gone are closed."""
        try:
            data = os.read(fd, 4096)
        except BlockingIOError:
            return False
        except OSError:  # device removed
            self._close(fds, fd)
            return False
        if not data:  # EOF: the device is gone, keeping it would make select() spin
            self._close(fds, fd)
        return bool(data)

    def _run(self) -> None:
        import select

        fds: dict[int, str] = {}  # open descriptors → device path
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
                    if self._read_input(fds, fd):
                        self.on_touch()
            except Exception as e:  # e.g. select() on a descriptor that vanished: start over instead of dying
                log(f'Input devices: {e}')
                for fd in list(fds):
                    self._close(fds, fd)
                time.sleep(self.ERROR_PAUSE)


# --------------------------------------------------------------------------- communication with HomeApp


def sibling_url(report_url: str, name: str) -> str:
    """
    URL of another agent endpoint next to the report URL (…/api/kiosk/report?token= → …/api/kiosk/<name>?token=,
    including any path prefix such as /homeapp/); '' if the URL doesn't end in /report.
    """
    parts = urllib.parse.urlsplit(report_url)
    if not parts.path.endswith('/report'):
        return ''
    return urllib.parse.urlunsplit(parts._replace(path=parts.path[:-len('report')] + name))


def events_url(report_url: str) -> str:
    """URL of the event stream (wake events, live radar requests)."""
    return sibling_url(report_url, 'events')


def radar_url(report_url: str) -> str:
    """URL for the live frames of the presence radar."""
    return sibling_url(report_url, 'radar')


def post_json(url: str, body: Any, insecure: bool, timeout: float) -> Any:
    """POST `body` as JSON and return the decoded answer ({} for an empty one); raises HTTPError, URLError, …"""
    request = urllib.request.Request(url, data=json.dumps(body).encode(), method='POST',
                                     headers={'Content-Type': 'application/json'})
    with urllib.request.urlopen(request, timeout=timeout, context=tls_context(url, insecure)) as response:
        return json.loads(response.read() or b'{}')


def parse_sse(lines: Iterable[Any]) -> Iterator[str]:
    """
    Yield the data of every event of a server-sent events stream (lines as bytes or str). Multiple ``data:`` lines
    are joined with newlines; comments (``: ping``) and other fields are ignored.
    """
    data: list[str] = []
    for raw in lines:
        line = (raw.decode('utf-8', 'replace') if isinstance(raw, bytes) else raw).rstrip('\r\n')
        if not line:
            if data:
                yield '\n'.join(data)
            data = []
        elif line.startswith('data:'):
            data.append(line[6:] if line.startswith('data: ') else line[5:])


class WakeStream:
    """
    Keeps the event stream (GET …/api/kiosk/events) open in a background thread and forwards every event right away
    to `on_event(event, age)`; age is always 0 because the events arrive live. Reconnects every STREAM_RETRY s.
    """

    def __init__(self, url: str, insecure: bool, on_event: Callable[[Message, float], None]):
        self.url = url
        self.ctx = tls_context(url, insecure)
        self.on_event = on_event
        self.error: Optional[str] = None  # last connection problem (None = connected or never failed)
        threading.Thread(target=self._run, name='events', daemon=True).start()

    def _dispatch(self, data: str) -> None:
        """Decode one event and hand it on; invalid events are ignored, handler errors only logged."""
        try:
            event = json.loads(data)
        except ValueError:
            return
        if not isinstance(event, dict):
            return
        try:
            self.on_event(event, 0.0)
        except Exception as e:  # a bad event must not drop the connection
            log(f'Event not handled: {e}')

    def _listen(self) -> None:
        """Connect and dispatch events until the connection ends (always by raising)."""
        request = urllib.request.Request(self.url, headers={'Accept': 'text/event-stream'})
        # the server pings every 25 s, so a connection that stays silent for STREAM_TIMEOUT is a dead one
        with urllib.request.urlopen(request, timeout=STREAM_TIMEOUT, context=self.ctx) as response:
            if self.error is not None:
                log('Event stream connected')
            self.error = None
            for data in parse_sse(response):
                self._dispatch(data)
        raise RuntimeError('connection closed')

    def _run(self) -> None:
        while True:
            try:
                self._listen()
            except Exception as e:
                self.error = log_if_new(f'Event stream: {e} (retrying every {STREAM_RETRY} s)', self.error)
            time.sleep(STREAM_RETRY)


class RadarStream:
    """
    Sends live frames of the presence radar to POST …/api/kiosk/radar while HomeApp asks for them (someone has the
    radar page open). Every answer says whether anyone is still watching; without answers the stream ends after
    `linger` seconds. The HTTP connection is kept alive, so not every frame costs a new connection (and with https
    a new TLS handshake).

    `frame` produces the next frame (called in the stream thread); `on_idle` is called once when streaming stops.
    """

    def __init__(self, url: str, insecure: bool, agent_id: str, frame: Callable[[], Message],
                 on_idle: Callable[[], None], interval: float = RADAR_INTERVAL, linger: float = RADAR_LINGER):
        parts = urllib.parse.urlsplit(url)
        self.https = parts.scheme == 'https'
        self.host, self.port = parts.hostname, parts.port
        self.path = urllib.parse.urlunsplit(('', '', parts.path, parts.query, ''))
        self.ctx = tls_context(url, insecure)
        self.agent_id = agent_id
        self.frame = frame
        self.on_idle = on_idle
        self.interval = interval
        self.linger = linger
        self.until = 0.0  # monotonic time until which frames are sent
        self.requests = 0  # number of requests so far, to detect one that arrives during a post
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
                self.conn = http.client.HTTPSConnection(self.host, self.port, timeout=RADAR_TIMEOUT, context=self.ctx)
            else:
                self.conn = http.client.HTTPConnection(self.host, self.port, timeout=RADAR_TIMEOUT)
        return self.conn

    def _close(self) -> None:
        conn, self.conn = self.conn, None
        if conn is not None:
            conn.close()

    def _post(self, body: Message) -> Message:
        """POST one frame and return the decoded answer (an empty dict if it isn't a JSON object)."""
        conn = self._connection()
        conn.request('POST', self.path, body=json.dumps(body).encode(), headers={'Content-Type': 'application/json'})
        response = conn.getresponse()
        data = response.read()  # always drain the body, otherwise the keep-alive connection can't be reused
        if response.status != 200:
            raise RuntimeError(http_error_text(response.status))
        answer = json.loads(data or b'{}')
        return answer if isinstance(answer, dict) else {}

    def _send_frame(self) -> None:
        """Send one frame and extend or end the streaming period according to the answer."""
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
            self.error = log_if_new(f'Live radar: {e}', self.error)
            time.sleep(RADAR_ERROR_PAUSE)

    def _stopped(self) -> None:
        log('Live radar stopped')
        try:
            self.on_idle()
        except Exception as e:
            log(f'Live radar: {e}')

    def _run(self) -> None:
        active = False
        while True:
            if time.monotonic() >= self.until:
                self._close()
                if active:
                    active = False
                    self._stopped()
                self.wakeup.wait()
                self.wakeup.clear()
                continue
            if not active:
                active = True
                log('Live radar started')
            started = time.monotonic()
            self._send_frame()
            time.sleep(max(0.0, self.interval - (time.monotonic() - started)))


# --------------------------------------------------------------------------- agent


class Agent:
    """
    Ties everything together: reads the sensors, controls the display, reports to HomeApp and reacts to its wake
    events and live radar requests (see the module docstring for the threads and the data flow).
    """

    def __init__(self, config: Config):
        self.config = config
        self.url: str = config.get('url') or ''
        self.insecure = config.get('insecure_tls', True)
        self.settings: Settings = dict(DEFAULT_SETTINGS)  # replaced by every report answer
        self.sensors = SensorHub(config)
        self.timer = PresenceTimer()
        self.smoother = BrightnessSmoother()
        self.display: Optional[Display] = None
        self.display_error: Optional[str] = None
        self.last_report = 0.0  # monotonic time of the last report
        self.reported_state: Optional[tuple] = None  # report_state() at the last report
        self.wake_lock = threading.Lock()
        self.wake_seen: collections.deque[str] = collections.deque(maxlen=WAKE_HISTORY)  # ids of handled wake events
        self.radar_stream: Optional[RadarStream] = None
        self.engineering = False  # LD2410 switched to engineering mode for the live radar
        try:
            self.display = Display(config['display'])
            log('Display control:', self.display.method)
        except Exception as e:
            self.display_error = str(e)
            log(e)
        if config.get('touch_wake', True):
            TouchWatcher(self.timer.touched)

    # ----------------------------------------------------------------- events from the server

    def on_event(self, event: Message, age: float) -> None:
        """Event from the server: live radar request or wake event."""
        if event.get('type') == 'radar':
            self.request_radar()
        else:
            self.on_wake(event, age)

    def on_wake(self, event: Message, age: float) -> None:
        """
        Wake event from the server (`age` = seconds since the event). Each event id is handled only once, because
        the event stream and the report answers deliver the same event.
        """
        event_id = event.get('id')
        with self.wake_lock:  # called from the event stream thread and the main loop
            if not event_id or event_id in self.wake_seen:
                return
            self.wake_seen.append(event_id)
        remaining = float(self.settings['wakeSeconds']) - age
        if remaining <= 0:
            return
        what = f'{event.get("reason")} {event.get("title") or ""}'.strip()
        if not should_wake(event, self.settings, self.timer.clock()):
            log('Wake event ignored (quiet hours or settings):', what)
            return
        self.timer.wake(remaining)
        log('Display woken:', what)

    # ----------------------------------------------------------------- live radar

    @property
    def live_radar_supported(self) -> bool:
        """Can this agent stream live radar frames (radar enabled and a report URL to derive the endpoint from)?"""
        return self.sensors.enabled('ld2410') and bool(radar_url(self.url))

    def request_radar(self) -> None:
        """Someone has the radar page open: send live frames (only with a presence radar)."""
        if self.radar_stream is not None and self.sensors.enabled('ld2410'):
            self.radar_stream.request()

    def radar_frame(self) -> Message:
        """Live frame for the radar stream (runs in its thread); switches engineering mode on with the first frame."""
        radar = self.sensors.opened('ld2410')
        if radar is None:
            return {'mode': 'none', 'error': self.sensors.errors.get('ld2410') or 'LD2410: not ready yet'}
        if not self.engineering and radar.serial is not None:
            self.engineering = True  # set first: a failing command must not be retried four times per second
            try:
                radar.set_engineering(True)
            except Exception as e:
                log(f'LD2410: engineering mode not available ({e})')
        try:
            gate_cm = int(self.config.get('ld2410', {}).get('gate_cm', 75))
            return radar.radar(int(self.settings['presenceMaxDistance']), gate_cm)
        except Exception as e:
            return {'mode': 'none', 'error': str(e)}

    def radar_idle(self) -> None:
        """Nobody is watching anymore: switch the radar back to normal mode."""
        radar = self.sensors.opened('ld2410')
        if self.engineering and radar is not None:
            self.engineering = False
            try:
                radar.set_engineering(False)
            except Exception as e:
                log(f'LD2410: engineering mode not switched off ({e})')

    # ----------------------------------------------------------------- measuring and display control

    def measure(self) -> Optional[bool]:
        """Read all due sensors (see SensorHub.measure); returns the presence (None = unknown)."""
        return self.sensors.measure(self.settings)

    def control(self, presence: Optional[bool]) -> None:
        """Apply display power and brightness; errors are recorded in `display_error` and retried next time."""
        if not self.display:
            return
        on = self.timer.screen_on(presence, self.settings)
        try:
            if on:
                target = target_brightness(self.sensors.values.get('lux'), self.settings, self.timer.clock())
                self.display.set_brightness(self.smoother.update(target))
            self.display.set_power(on)
            self.display_error = None
        except Exception as e:
            self.display_error = log_if_new(f'Display ({self.display.method}): {describe_error(e)}', self.display_error)

    # ----------------------------------------------------------------- reporting

    def payload(self) -> Message:
        """Report body for POST …/api/kiosk/report (also printed by --once)."""
        display: Message = {'method': self.display.method if self.display else 'none'}
        if self.display and self.display.on is not None:
            display['on'] = self.display.on
            display['wake'] = self.timer.forced(self.settings)
        if self.display and self.display.brightness is not None and self.display.can_dim:
            display['brightness'] = self.display.brightness
        errors = list(self.sensors.errors.values()) + ([self.display_error] if self.display_error else [])
        return {
            'id': self.config['id'],
            'name': self.config.get('name') or self.config['id'],
            'version': VERSION,
            'features': ['radar'] if self.live_radar_supported else [],
            'sensors': self.sensors.values,
            'display': display,
            'errors': errors,
        }

    def _apply_answer(self, answer: Message) -> None:
        """Take over the settings, a pending wake event and the live radar request from a report answer."""
        if isinstance(answer.get('settings'), dict):
            self.settings = merge(DEFAULT_SETTINGS, answer['settings'])
        wake = answer.get('wake')
        if isinstance(wake, dict):  # fallback if the event stream is interrupted (e.g. by a buffering proxy)
            try:
                age = float(wake.get('ageMs') or 0) / 1000
            except (TypeError, ValueError):
                age = 0.0
            self.on_wake(wake, age)
        if answer.get('radar') is True:  # the same fallback for the live radar
            self.request_radar()

    def report(self) -> None:
        """Send the current values to HomeApp and apply its answer; failures are only logged (the next report retries)."""
        if not self.url:
            return
        body = self.payload()
        try:
            answer = post_json(self.url, body, self.insecure, REPORT_TIMEOUT)
            if isinstance(answer, dict):
                self._apply_answer(answer)
        except urllib.error.HTTPError as e:
            log(f'Report failed: {http_error_text(e.code)}')
        except Exception as e:  # URLError, timeouts, invalid JSON, …
            log(f'Report failed: {getattr(e, "reason", None) or e}')

    def report_state(self) -> tuple:
        """The state whose changes are reported right away: presence, display power and forced-on (wake/always on)."""
        return (self.sensors.values.get('presence'), self.display.on if self.display else None,
                self.timer.forced(self.settings))

    def report_due(self, now: float, state: tuple) -> bool:
        """Is a report due: every `intervalSeconds`, and on a change of `state` (at most every REPORT_MIN_GAP s)?"""
        elapsed = now - self.last_report
        return elapsed >= float(self.settings['intervalSeconds']) or (state != self.reported_state and elapsed >= REPORT_MIN_GAP)

    # ----------------------------------------------------------------- main loop

    def start_streams(self) -> None:
        """Start the live radar stream and the event stream (only if the report URL lets us derive their URLs)."""
        live_url, stream_url = radar_url(self.url), events_url(self.url)
        if live_url:
            self.radar_stream = RadarStream(live_url, self.insecure, self.config['id'], self.radar_frame, self.radar_idle)
        if stream_url:
            WakeStream(stream_url, self.insecure, self.on_event)

    def loop(self) -> None:
        """Run forever: measure and control every LOOP_INTERVAL s, report on changes or every `intervalSeconds`."""
        log(f'HomeApp kiosk agent {VERSION} as "{self.config["id"]}" → {self.url.split("?")[0] or "(no URL)"}')
        self.start_streams()
        fds_checked = time.monotonic()
        while True:
            self.control(self.measure())
            now = time.monotonic()
            state = self.report_state()
            if self.report_due(now, state):
                self.reported_state, self.last_report = state, now
                self.report()
            # safety net: without free descriptors the display can no longer be switched, so let systemd restart us
            if now - fds_checked >= FD_CHECK_INTERVAL:
                fds_checked = now
                if fds_nearly_exhausted():
                    log('Almost all file descriptors are in use (leak?), exiting; systemd restarts the agent')
                    sys.exit(1)
            time.sleep(LOOP_INTERVAL)


# --------------------------------------------------------------------------- command line


def load_config(path: str) -> Config:
    """Read the JSON configuration file and merge it over DEFAULT_CONFIG; raises OSError or ValueError."""
    with open(path, encoding='utf-8') as f:
        data = json.load(f)
    if not isinstance(data, dict):
        raise ValueError('JSON object expected')
    config = merge(DEFAULT_CONFIG, data)
    config['id'] = str(config['id']).strip().lower()
    return config


def run_display_test(agent: Agent) -> None:
    """--test-display: switch the display off for TEST_DISPLAY_SECONDS and back on; exits if there is no control."""
    if not agent.display:
        sys.exit(agent.display_error or 'no display control')
    try:
        agent.display.set_power(False)
        time.sleep(TEST_DISPLAY_SECONDS)
    finally:
        agent.display.set_power(True)  # never leave the screen dark, even on Ctrl+C


def measure_once(agent: Agent) -> Message:
    """--once: measure for ONCE_SECONDS (long enough for the first SCD41 value) and return the report body."""
    deadline = time.monotonic() + ONCE_SECONDS
    while time.monotonic() < deadline:
        agent.measure()
        time.sleep(LOOP_INTERVAL)
    return agent.payload()


def main(argv: Optional[list[str]] = None) -> None:
    """Command line entry point (see the module docstring)."""
    parser = argparse.ArgumentParser(description='HomeApp kiosk agent (LD2410, BH1750, SCD41, display control)')
    parser.add_argument('--config', default=DEFAULT_CONFIG_PATH, help='configuration file (default: %(default)s)')
    parser.add_argument('--once', action='store_true', help='read the sensors once, print the values and exit')
    parser.add_argument('--test-display', action='store_true', help='switch the display off for 5 s and back on')
    args = parser.parse_args(argv)
    try:
        config = load_config(args.config)
    except (OSError, ValueError) as e:  # ValueError includes invalid JSON
        sys.exit(f'Configuration {args.config}: {e}')
    agent = Agent(config)
    if args.test_display:
        run_display_test(agent)
    elif args.once:
        print(json.dumps(measure_once(agent), indent=2, ensure_ascii=False))
    else:
        agent.loop()


if __name__ == '__main__':
    try:
        main()
    except KeyboardInterrupt:
        pass
