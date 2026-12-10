/**
 * Ventilation advice.
 *
 * Compares every configured room with the outdoor air and tells when opening the window helps:
 *   - CO₂ above `co2Max` (ppm)                         -> ventilate (warning above `co2Warn`)
 *   - relative humidity above `humidityMax` (%) and the outdoor air holds at least `minDifference` g/m³
 *     less water (absolute humidity)                  -> ventilate (dry the room)
 *   - optional cooling: room warmer than `coolAbove` °C and outdoors at least `coolDifference` K cooler
 *     without bringing in more moisture               -> ventilate (cool down)
 *   - window open (contact) while a reason holds       -> "airing" (no hint)
 *   - window open (contact) while the outdoor air is clearly more humid and nothing else requires
 *     airing                                          -> close the window
 * The comparison uses absolute humidity, because 70 % at 5 °C outdoors is much drier air than
 * 55 % at 21 °C indoors. Hystereses (3 % humidity, 100 ppm CO₂, half the humidity difference,
 * 1 K cooling) keep a recommendation from flickering.
 *
 * Outdoor values: datapoints of the section, otherwise the local weather station (weather.states),
 * otherwise the internet weather (Open-Meteo, current conditions, fetched by app/context.js).
 * Rooms: configured list; if it is empty, rooms are derived from the devices (sensors of kind
 * temperature / humidity / co2 / window, thermostats). Wall displays with a CO₂ sensor (kiosk agents)
 * are added automatically unless a room already uses their CO₂ datapoint.
 *
 * Data flow: app/events.js forwards every state change to {@link VentilationService#onState} and pushes
 * {@link VentilationService#data} to the browsers on `change`; the notification fan-out adds
 * {@link VentilationService#hints} (alert shape) to the alerts. The messages are localized texts, so every
 * browser reads them in its language and a push notification in the server language.
 */
import { EventEmitter } from 'node:events';
import { computedText, intlTag, renderValue, tr } from './i18n/index.js';
import { KIOSK_PREFIX, isKioskId } from './kiosk.js';
import { clampNumber, round } from './util/number.js';
import { trimText } from './util/text.js';
import * as timers from './util/timers.js';

/** Severities a ventilation hint may have. */
export const VENT_SEVERITIES = ['warning', 'info'];
/** Rooms outdoors take no part in the rooms derived from the devices (German and English names). */
const OUTSIDE = /außen|aussen|wetter|garten|terrasse|balkon|outdoor|outside|weather|garden|terrace|patio|balcony/i;
/** Periodic re-evaluation (the outdoor air and open windows change without a state change of a room). */
const TICK_MS = 60 * 1000;
/** The internet weather is asked at most this often. */
const OUTDOOR_FETCH_MS = 10 * 60 * 1000;
/** State changes are evaluated after this pause, so a burst of changes costs one evaluation. */
const DEBOUNCE_MS = 2000;
const MAX_ROOMS = 40;
const MAX_ID_LENGTH = 200;
/** A held recommendation ends only this far below its threshold. */
const CO2_HYSTERESIS = 100; // ppm
const HUMIDITY_HYSTERESIS = 3; // % relative humidity
const COOLING_HYSTERESIS = 1; // K

/**
 * A finite number from a number or numeric text, otherwise null.
 *
 * @param {unknown} v value of a datapoint or setting
 */
const toNumber = (v) => {
  const n = typeof v === 'number' ? v : typeof v === 'string' && v.trim() !== '' ? Number(v) : NaN;
  return Number.isFinite(n) ? n : null;
};
/**
 * Whether the value of a window contact means "open".
 *
 * @param {unknown} v value of the window contact
 */
const isOpen = (v) => v === true || v === 1 || v === 'true' || v === 'open' || v === 'opened' || (typeof v === 'number' && v > 0);
/**
 * A setting limited to [min, max]; missing and non-numeric values give `fallback`.
 *
 * @param {unknown} v stored setting
 * @param {number} min lower bound
 * @param {number} max upper bound
 * @param {number} fallback value for missing or non-numeric settings
 */
const limit = (v, min, max, fallback) => clampNumber(toNumber(v), min, max, fallback);
/**
 * One decimal place without a negative zero; null stays null.
 *
 * @param {number|null} v value to round
 */
const round1 = (v) => (v === null ? null : round(v, 1) || 0);

/**
 * A measured value with one decimal place, in the number format of the receiver ("5,8" / "5.8").
 *
 * @param {number|null} value measured value
 */
const decimal = (value) =>
  computedText((locale) => new Intl.NumberFormat(intlTag(locale), { maximumFractionDigits: 1, useGrouping: false }).format(round1(value)));

/**
 * Localized texts joined with a fixed separator.
 *
 * @param {Array<string|import('./i18n/index.js').I18nText>} items texts to join
 * @param {string} separator text between two items
 */
const joinTexts = (items, separator) => computedText((locale) => items.map((item) => renderValue(item, locale)).join(separator));

/**
 * Absolute humidity from temperature and relative humidity (Magnus formula).
 *
 * @param {number|null} t temperature in °C
 * @param {number|null} rh relative humidity in %
 * @returns {number|null} g/m³, or null if a value is missing
 */
export function absoluteHumidity(t, rh) {
  if (toNumber(t) === null || toNumber(rh) === null) {
    return null;
  }
  const saturation = 6.112 * Math.exp((17.62 * t) / (243.12 + t)); // saturation vapour pressure in hPa
  return (saturation * rh * 2.1674) / (273.15 + t);
}

/**
 * Cleans the `ventilation` config section.
 *
 * @param {unknown} [section] stored section
 * @returns {object} the section with every field in its range (see the module comment for the meaning)
 */
export function sanitizeVentilation(section = {}) {
  const s = section && typeof section === 'object' ? section : {};
  const rooms = (Array.isArray(s.rooms) ? s.rooms : [])
    .filter((r) => r && typeof r === 'object' && (r.humidity || r.co2))
    .slice(0, MAX_ROOMS)
    .map((r, i) => ({
      id: trimText(r.id || `raum_${i + 1}`, 40),
      room: trimText(r.room, 40),
      name: trimText(r.name, 60),
      temperature: trimText(r.temperature, MAX_ID_LENGTH),
      humidity: trimText(r.humidity, MAX_ID_LENGTH),
      co2: trimText(r.co2, MAX_ID_LENGTH),
      window: trimText(r.window, MAX_ID_LENGTH),
    }));
  return {
    enabled: s.enabled === true,
    outdoor: { temperature: trimText(s.outdoor?.temperature, MAX_ID_LENGTH), humidity: trimText(s.outdoor?.humidity, MAX_ID_LENGTH) },
    rooms,
    humidityMax: limit(s.humidityMax, 30, 95, 60),
    minDifference: limit(s.minDifference, 0.2, 10, 1),
    co2Max: limit(s.co2Max, 500, 5000, 1000),
    co2Warn: limit(s.co2Warn, 500, 10000, 1400),
    cooling: s.cooling === true,
    coolAbove: limit(s.coolAbove, 15, 35, 25),
    coolDifference: limit(s.coolDifference, 1, 15, 3),
    closeHints: s.closeHints !== false,
    severity: VENT_SEVERITIES.includes(s.severity) ? s.severity : 'info',
  };
}

/**
 * Rooms derived from the devices: every room with a humidity or CO₂ sensor (outdoor rooms excluded);
 * the temperature comes from a sensor or the current value of a thermostat.
 *
 * @param {{rooms?: object[], devices?: object[]}} cfg effective configuration
 * @returns {{id: string, room: string, name: string, temperature: string, humidity: string, co2: string, window: string}[]}
 */
export function autoRooms(cfg) {
  const rooms = [];
  for (const room of cfg.rooms || []) {
    if (OUTSIDE.test(`${room.id} ${room.name}`)) {
      continue;
    }
    const devices = (cfg.devices || []).filter((d) => d.room === room.id);
    const sensor = (kind) => devices.find((d) => d.type === 'sensor' && d.options?.kind === kind)?.states?.value || '';
    const humidity = sensor('humidity');
    const co2 = sensor('co2');
    if (!humidity && !co2) {
      continue;
    }
    const thermostat = devices.find((d) => ['thermostat', 'climate'].includes(d.type) && d.states?.current)?.states.current;
    rooms.push({
      id: room.id,
      room: room.id,
      name: '',
      temperature: sensor('temperature') || thermostat || '',
      humidity,
      co2,
      window: sensor('window'),
    });
  }
  return rooms;
}

/**
 * Wall displays with a CO₂ sensor that no room uses yet. They take part with the CO₂ of their latest
 * report – null while offline or without a valid reading, like the CO₂ traffic light of the browser.
 *
 * @param {{id: string, name?: string, online?: boolean, values?: Record<string, unknown>}[]} agents
 * @param {{co2?: string}[]} [rooms] rooms of the advice
 * @returns {{id: string, room: string, name: string, kioskCo2: number|null}[]}
 */
export function kioskRooms(agents, rooms = []) {
  const used = new Set(rooms.map((r) => r.co2).filter(Boolean));
  return (Array.isArray(agents) ? agents : [])
    .filter((a) => a?.id && !used.has(`${KIOSK_PREFIX}${a.id}.co2`))
    .map((a) => {
      const co2 = a.values?.co2;
      const valid = a.online === true && typeof co2 === 'number' && Number.isFinite(co2) && co2 > 0;
      return { id: `kiosk_${a.id}`, room: '', name: a.name || a.id, kioskCo2: valid ? co2 : null };
    });
}

/**
 * Readings of a wall display that change its share of the advice.
 *
 * @param {string} id state id
 */
const isKioskReading = (id) => isKioskId(id) && /\.(co2|online)$/.test(id);

/**
 * Outdoor datapoints: those of the section, otherwise the local weather station.
 *
 * @param {object} cfg effective configuration
 * @returns {{temperature: string, humidity: string}}
 */
export function outdoorIds(cfg) {
  const v = cfg.ventilation || {};
  return {
    temperature: v.outdoor?.temperature || cfg.weather?.states?.temperature || '',
    humidity: v.outdoor?.humidity || cfg.weather?.states?.humidity || '',
  };
}

/**
 * Every datapoint the ventilation advice reads (to subscribe them).
 *
 * @param {object} cfg effective configuration
 * @returns {string[]}
 */
export function ventilationStateIds(cfg) {
  const v = sanitizeVentilation(cfg.ventilation);
  if (!v.enabled) {
    return [];
  }
  const rooms = v.rooms.length ? v.rooms : autoRooms(cfg);
  const outdoor = outdoorIds({ ...cfg, ventilation: v });
  return [outdoor.temperature, outdoor.humidity, ...rooms.flatMap((r) => [r.temperature, r.humidity, r.co2, r.window])].filter(Boolean);
}

/**
 * Whether airing cools the room down without bringing in noticeably more moisture.
 *
 * @param {{temperature: number|null}} room current values of the room
 * @param {{temperature: number|null}} outdoor current outdoor values
 * @param {number|null} drier how much less water the outdoor air holds (g/m³), null if unknown
 * @param {ReturnType<typeof sanitizeVentilation>} cfg sanitized `ventilation` section
 * @param {boolean} held whether cooling was already a reason before (applies the hysteresis)
 */
function coolingHelps(room, outdoor, drier, cfg, held) {
  const slack = held ? COOLING_HYSTERESIS : 0;
  return (
    room.temperature !== null &&
    outdoor.temperature !== null &&
    room.temperature >= cfg.coolAbove - slack &&
    room.temperature - outdoor.temperature >= cfg.coolDifference - slack &&
    (drier === null || drier >= -cfg.minDifference)
  );
}

/**
 * Evaluates one room.
 *
 * @param {{temperature: number|null, humidity: number|null, co2: number|null, windowOpen: boolean|null}} room
 * @param {{temperature: number|null, humidity: number|null}} outdoor
 * @param {ReturnType<typeof sanitizeVentilation>} cfg
 * @param {{status?: string, reasons?: string[]}|null} [prev] previous result (hysteresis)
 * @returns {{status: 'ventilate'|'airing'|'ok'|'close'|'unknown', reasons: string[], severity: string,
 *   absHumidity: number|null, outdoorAbs: number|null, humidOutside: boolean}}
 */
export function evaluateRoom(room, outdoor, cfg, prev = null) {
  const recommended = prev?.status === 'ventilate' || prev?.status === 'airing';
  const held = (reason) => recommended && Boolean(prev.reasons?.includes(reason));
  const indoorAbs = absoluteHumidity(room.temperature, room.humidity);
  const outdoorAbs = absoluteHumidity(outdoor.temperature, outdoor.humidity);
  // how much less water the outdoor air holds (g/m³); negative: more humid outside
  const drier = indoorAbs !== null && outdoorAbs !== null ? indoorAbs - outdoorAbs : null;
  const humid = room.humidity !== null && room.humidity >= cfg.humidityMax - (held('humidity') ? HUMIDITY_HYSTERESIS : 0);

  const reasons = [];
  if (room.co2 !== null && room.co2 >= cfg.co2Max - (held('co2') ? CO2_HYSTERESIS : 0)) {
    reasons.push('co2');
  }
  if (humid && drier !== null && drier >= cfg.minDifference / (held('humidity') ? 2 : 1)) {
    reasons.push('humidity');
  }
  if (cfg.cooling && coolingHelps(room, outdoor, drier, cfg, held('cooling'))) {
    reasons.push('cooling');
  }

  const result = {
    reasons,
    severity: room.co2 !== null && room.co2 >= cfg.co2Warn ? 'warning' : cfg.severity,
    absHumidity: indoorAbs === null ? null : round(indoorAbs, 1),
    outdoorAbs: outdoorAbs === null ? null : round(outdoorAbs, 1),
    humidOutside: humid && drier !== null && drier < cfg.minDifference,
  };
  // window already open: nothing to recommend, the room is being aired
  if (reasons.length) {
    return { status: room.windowOpen ? 'airing' : 'ventilate', ...result };
  }
  if (room.windowOpen && drier !== null && drier <= -cfg.minDifference) {
    return { status: 'close', ...result, reasons: ['humidOutside'] };
  }
  if (room.co2 === null && indoorAbs === null) {
    return { status: 'unknown', ...result };
  }
  return { status: 'ok', ...result };
}

/**
 * Text of a recommendation ("Wohnzimmer lüften: CO₂ 1200 ppm" / "Ventilate Wohnzimmer: CO₂ 1200 ppm").
 *
 * @param {string} name room name (user data)
 * @param {ReturnType<typeof evaluateRoom>} r result of the room
 * @param {{co2: number|null, humidity: number|null, temperature: number|null, outdoorTemperature: number|null}} values
 * @returns {import('./i18n/index.js').I18nText}
 */
export function adviceText(name, r, values) {
  const moisture = { outdoor: decimal(r.outdoorAbs), indoor: decimal(r.absHumidity) };
  if (r.status === 'close') {
    return tr('ventilation.closeWindowAdvice', { room: name, ...moisture });
  }
  const reasons = r.reasons.map((reason) => {
    if (reason === 'co2') {
      return tr('ventilation.reasonCo2', { co2: Math.round(values.co2) });
    }
    if (reason === 'humidity') {
      return tr('ventilation.reasonHumidity', { humidity: Math.round(values.humidity), ...moisture });
    }
    return tr('ventilation.reasonCooling', { indoor: decimal(values.temperature), outdoor: decimal(values.outdoorTemperature) });
  });
  return tr('ventilation.ventilateAdvice', { room: name, reasons: joinTexts(reasons, ' · ') });
}

/** Computes the advice continuously and emits `change` when it changes. */
export class VentilationService extends EventEmitter {
  /**
   * @param {object} deps
   * @param {() => object} deps.getConfig effective configuration
   * @param {(id: string) => unknown} deps.getValue current value of a datapoint
   * @param {() => Promise<{temperature: number|null, humidity: number|null}|null>} [deps.fetchOutdoor] internet fallback
   * @param {() => object[]} [deps.getKioskAgents] wall displays with a CO₂ sensor (see {@link kioskRooms})
   * @param {() => number} [deps.now]
   */
  constructor({ getConfig, getValue, fetchOutdoor = async () => null, getKioskAgents = () => [], now = () => Date.now() }) {
    super();
    Object.assign(this, { getConfig, getValue, fetchOutdoor, getKioskAgents, now });
    this.cfg = sanitizeVentilation();
    this.rooms = [];
    this.roomNames = new Map();
    this.ids = new Set();
    this.outdoorIds = { temperature: '', humidity: '' };
    /** room id -> {status, reasons, since} of the last evaluation (hysteresis, start time) */
    this.results = new Map();
    /** Last outdoor values of the internet weather and when they were requested. */
    this.internet = null;
    this.internetAt = 0;
    this.timer = null;
    this.debounce = null;
    /** Signature of the last emitted state (see {@link evaluate}). */
    this.signature = '';
    this.state = this.emptyState();
  }

  /** State while disabled or before the first evaluation. */
  emptyState() {
    return { enabled: false, outdoor: null, rooms: [] };
  }

  /** Re-reads the configuration (after saving the settings) and evaluates right away. */
  configure() {
    const full = this.getConfig();
    this.cfg = sanitizeVentilation(full.ventilation);
    this.rooms = this.cfg.rooms.length ? this.cfg.rooms : autoRooms(full);
    this.roomNames = new Map((full.rooms || []).map((r) => [r.id, r.name]));
    this.ids = new Set(ventilationStateIds(full));
    this.outdoorIds = outdoorIds({ ...full, ventilation: this.cfg });
    this.results.clear();
    timers.clearInterval(this.timer);
    this.timer = null;
    if (this.cfg.enabled) {
      this.timer = timers.setInterval(() => this.evaluate(), TICK_MS);
      timers.unref(this.timer);
    }
    this.evaluate(true);
  }

  /**
   * Called for every state change; relevant changes are evaluated after a short pause.
   *
   * @param {string} stateId
   */
  onState(stateId) {
    if (!this.cfg.enabled || !(this.ids.has(stateId) || isKioskReading(stateId)) || this.debounce) {
      return;
    }
    this.debounce = timers.setTimeout(() => {
      this.debounce = null;
      this.evaluate();
    }, DEBOUNCE_MS);
    timers.unref(this.debounce);
  }

  /**
   * Outdoor values: datapoints / weather station, otherwise the internet weather (requested in the
   * background; the evaluation runs again when it arrives).
   *
   * @returns {{temperature: number|null, humidity: number|null, source: 'sensor'|'internet'|null}}
   */
  outdoor() {
    const t = toNumber(this.getValue(this.outdoorIds.temperature));
    const h = toNumber(this.getValue(this.outdoorIds.humidity));
    if (t !== null && h !== null) {
      return { temperature: t, humidity: h, source: 'sensor' };
    }
    if (this.now() - this.internetAt > OUTDOOR_FETCH_MS) {
      this.requestInternetWeather();
    }
    if (this.internet) {
      return { temperature: t ?? this.internet.temperature, humidity: h ?? this.internet.humidity, source: 'internet' };
    }
    return { temperature: t, humidity: h, source: t === null && h === null ? null : 'sensor' };
  }

  /** Asks the internet weather for the outdoor air; a failure keeps the previous values. */
  requestInternetWeather() {
    this.internetAt = this.now();
    this.fetchOutdoor()
      .then((o) => {
        if (o && toNumber(o.temperature) !== null && toNumber(o.humidity) !== null) {
          this.internet = { temperature: toNumber(o.temperature), humidity: toNumber(o.humidity) };
          this.evaluate();
        }
      })
      .catch(() => {});
  }

  /**
   * Current values of a room: from its datapoints, or the CO₂ of a wall display.
   *
   * @param {object} room configured or derived room (see {@link autoRooms}) or wall display (see {@link kioskRooms})
   */
  roomValues(room) {
    if ('kioskCo2' in room) {
      return { temperature: null, humidity: null, co2: room.kioskCo2, windowOpen: null };
    }
    return {
      temperature: toNumber(this.getValue(room.temperature)),
      humidity: toNumber(this.getValue(room.humidity)),
      co2: toNumber(this.getValue(room.co2)),
      windowOpen: room.window ? isOpen(this.getValue(room.window)) : null,
    };
  }

  /**
   * Evaluates one room and returns its state for the browser.
   *
   * @param {object} room configured or derived room (see {@link autoRooms}) or wall display (see {@link kioskRooms})
   * @param {{temperature: number|null, humidity: number|null}} outdoor current outdoor values
   */
  roomState(room, outdoor) {
    const values = this.roomValues(room);
    const prev = this.results.get(room.id) ?? null;
    const result = evaluateRoom(values, outdoor, this.cfg, prev);
    const since = prev && prev.status === result.status ? prev.since : this.now();
    this.results.set(room.id, { status: result.status, reasons: result.reasons, since });
    const name = room.name || this.roomNames.get(room.room) || room.room || room.id;
    const advises = result.status === 'ventilate' || result.status === 'close';
    return {
      id: room.id,
      room: room.room || null,
      name,
      ...values,
      temperature: round1(values.temperature),
      absHumidity: result.absHumidity,
      status: result.status,
      reasons: result.reasons,
      humidOutside: result.humidOutside,
      severity: result.severity,
      since,
      message: advises ? adviceText(name, result, { ...values, outdoorTemperature: outdoor.temperature }) : '',
    };
  }

  /**
   * Computes all rooms; emits `change` if a status, a reason, a message or the outdoor air changed.
   *
   * @param {boolean} [force] emit in any case
   */
  evaluate(force = false) {
    if (!this.cfg.enabled) {
      this.state = this.emptyState();
    } else {
      const outdoor = this.outdoor();
      const rooms = [...this.rooms, ...kioskRooms(this.getKioskAgents(), this.rooms)].map((r) => this.roomState(r, outdoor));
      const abs = absoluteHumidity(outdoor.temperature, outdoor.humidity);
      this.state = {
        enabled: true,
        outdoor: {
          temperature: round1(outdoor.temperature),
          humidity: outdoor.humidity === null ? null : Math.round(outdoor.humidity),
          absHumidity: abs === null ? null : round(abs, 1),
          source: outdoor.source,
        },
        rooms,
      };
    }
    const signature = JSON.stringify([
      ...this.state.rooms.map((r) => [r.id, r.status, r.reasons, r.severity, r.message]),
      this.state.enabled,
      this.state.outdoor?.absHumidity ?? null,
    ]);
    if (!force && signature === this.signature) {
      return;
    }
    this.signature = signature;
    this.emit('change');
  }

  /** Current advice for the browser: `{enabled, outdoor, rooms}`. */
  data() {
    return this.state;
  }

  /** Active recommendations as hints in the shape of the alerts. */
  hints() {
    return this.state.rooms
      .filter((r) => r.status === 'ventilate' || (r.status === 'close' && this.cfg.closeHints))
      .map((r) => ({
        id: `ventilation:${r.id}:${r.status}`,
        name: r.status === 'close' ? tr('ventilation.closeWindow') : tr('ventilation.ventilate'),
        severity: r.status === 'close' ? 'info' : r.severity,
        message: r.message,
        value: null,
        since: r.since,
        view: 'rooms',
        room: r.room,
        requireAck: false,
        acked: false,
        ackedAt: null,
        cleared: false,
        clearedAt: null,
        source: 'ventilation',
      }));
  }

  /** Stops the periodic check and a pending debounced evaluation. */
  stop() {
    timers.clearInterval(this.timer);
    timers.clearTimeout(this.debounce);
    // Reset the handles: a stale debounce handle would block onState() forever after a restart.
    this.timer = null;
    this.debounce = null;
  }
}
