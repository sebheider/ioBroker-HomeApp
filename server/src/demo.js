/**
 * Demo source: a simulated ioBroker installation.
 *
 * It mimics the interface of the real IoBrokerSource (iobroker.js: states, set, search, events) and runs
 * a small physics model every two seconds: room temperatures approach their setpoint, the PV output
 * follows the sun, the battery charges/discharges, blinds travel gradually, motion events appear at
 * random and a robotic mower mows the lawn (demo-mower.js).
 *
 * Used while the demo mode is switched on (app/apply-config.js makes it the active source) and by the
 * development server scripts/dev-server.mjs. The installation itself comes from demo-content.js; it is
 * rebuilt on every {@link DemoSource#start}, so its names follow the server language.
 */
import { EventEmitter } from 'node:events';
import { demoContent, demoInitialStates } from './demo-content.js';
import { DemoMower, MOWER_COMMANDS } from './demo-mower.js';
import { getServerLocale, intlTag } from './i18n/index.js';
import { coerce } from './iobroker.js';
import { clamp, round } from './util/number.js';
import { searchObjects } from './util/states.js';
import * as timers from './util/timers.js';

/** Interval of the simulation. */
const TICK_MS = 2000;
/** Travel step of a blind (percent per step) and the time between steps. */
const BLIND_STEP = 10;
const BLIND_STEP_MS = 400;
/** Probabilities per tick of the random events and how long they last. */
const CAMERA_MOTION_CHANCE = 0.04;
const CAMERA_PEOPLE_SHARE = 0.4;
const CAMERA_MOTION_MS = 8000;
const HALLWAY_MOTION_CHANCE = 0.05;
const HALLWAY_MOTION_MS = 12000;
/** About every 10 minutes the front door opens for 20 s -> sample alarm that needs an acknowledgement. */
const DOOR_CHANCE = 0.0035;
const DOOR_OPEN_MS = 20000;
/** Thermostats of the demo installation. */
const THERMOSTATS = ['wz_heizung', 'sz_heizung', 'bu_heizung', 'bad_heizung'];
/** Total yield of the PV system before today (kWh). */
const TOTAL_YIELD_BEFORE = 8421;
/** Battery: largest charging / discharging power (W) and lowest charge (%). */
const BATTERY_MAX_W = 3000;
const BATTERY_MIN_SOC = 10;

/**
 * Hour of the day as a fraction (14.5 = 14:30).
 *
 * @param {Date} date point in time
 * @returns {number} hour of the day (0 … 24)
 */
const hourOf = (date) => date.getHours() + date.getMinutes() / 60;
/**
 * Brightness of the sun: 0 at night, 1 at noon (sunrise 6:00, sunset 20:00).
 *
 * @param {number} hour hour of the day as a fraction (see hourOf)
 * @returns {number} brightness (0 … 1)
 */
const sunAt = (hour) => Math.max(0, Math.sin(((hour - 6) / 14) * Math.PI));

/** Simulated ioBroker with a believable installation, used for the demo mode. */
export class DemoSource extends EventEmitter {
  /** Creates the source with the installation in the server language; the simulation starts with {@link start}. */
  constructor() {
    super();
    this.kind = 'demo';
    /** @type {Map<string, {val: unknown, ts: number, ack: boolean}>} */
    this.states = new Map();
    this.connected = false;
    this.error = null;
    this.timer = null;
    /** Pending one-shot timers (motion / door resets); cleared on {@link stop}. */
    this.timers = new Set();
    /** state id of a blind -> its travel interval */
    this.travel = new Map();
    this.content = demoContent();
    /** Objects for the datapoint search, built on {@link start}. */
    this.objects = new Map();
    /** Simulated robotic mower (demo-mower.js), created on {@link start}. */
    this.mower = null;
  }

  /**
   * Loads the installation in the server language and its start values, builds the object list for the
   * datapoint search and starts the simulation.
   *
   * @param {{mower?: boolean}} [opts] `mower`: whether the mower module is switched on
   */
  start({ mower: mowerEnabled = true } = {}) {
    this.stop();
    this.content = demoContent();
    this.states.clear();
    this.objects.clear();
    const now = Date.now();
    for (const [id, val] of Object.entries(demoInitialStates())) {
      this.states.set(id, { val, ts: now, ack: true });
    }
    this.startMower(mowerEnabled, now);
    for (const d of this.content.devices) {
      if (!mowerEnabled && d.type === 'mower') {
        continue;
      }
      for (const [key, id] of Object.entries(d.states)) {
        this.objects.set(id, { id, name: `${d.name} ${key}`, type: typeof this.states.get(id)?.val, role: key, write: true });
      }
    }
    this.states.set(this.energyId('dailyYield'), { val: round(this.yieldSoFarToday(new Date()), 2), ts: now, ack: true });
    this.connected = true;
    this.emit('connection');
    this.timer = timers.setInterval(() => this.tick(), TICK_MS);
  }

  /**
   * Creates the simulated mower with its start values, or removes its datapoints when the mower module is
   * switched off. Its buttons are booleans like those of the navimow adapter.
   *
   * @param {boolean} enabled whether the mower module is switched on
   * @param {number} now time of the start values (ms)
   */
  startMower(enabled, now) {
    const mower = this.content.devices.find((d) => d.type === 'mower');
    this.mower = enabled && mower ? new DemoMower(mower.states) : null;
    if (!mower) {
      return;
    }
    if (!this.mower) {
      for (const id of Object.values(mower.states)) {
        this.states.delete(id);
      }
      return;
    }
    for (const [id, val] of this.mower.entries(now)) {
      this.states.set(id, { val, ts: now, ack: true });
    }
    for (const key of MOWER_COMMANDS) {
      if (key !== 'station' && mower.states[key]) {
        this.states.set(mower.states[key], { val: false, ts: now, ack: true });
      }
    }
  }

  /**
   * PV yield so far today (kWh): integral of the simulated sun curve from 6:00 until `date`.
   *
   * @param {Date} date point in time of today
   * @returns {number} yield (kWh)
   */
  yieldSoFarToday(date) {
    const hours = Math.min(Math.max(hourOf(date) - 6, 0), 14);
    return Math.max(0, (14 / Math.PI) * (1 - Math.cos((hours * Math.PI) / 14)) * 5.4);
  }

  /** Stops the simulation, including pending motion resets and travelling blinds, so nothing is emitted afterwards. */
  stop() {
    timers.clearInterval(this.timer);
    this.timer = null;
    timers.clearTimeouts(this.timers);
    for (const t of this.travel.values()) {
      timers.clearInterval(t);
    }
    this.travel.clear();
    this.connected = false;
  }

  /**
   * Runs `fn` once after `ms` unless the simulation is stopped first.
   *
   * @param {() => void} fn function to run
   * @param {number} ms delay (ms)
   */
  later(fn, ms) {
    timers.addTimeout(this.timers, fn, ms);
  }

  /** The demo always provides all of its states; nothing to subscribe. */
  setIds() {}

  /**
   * Current value of a state.
   *
   * @param {string} id state id
   * @returns {unknown} the value, undefined for unknown states
   */
  val(id) {
    return this.states.get(id)?.val;
  }

  /**
   * Sets a state and emits `state` – but only if the value really changed.
   *
   * @param {string} id state id
   * @param {unknown} val new value
   * @param {boolean} [ack] acknowledged flag of the state (default true)
   */
  put(id, val, ack = true) {
    const prev = this.states.get(id);
    if (prev && prev.val === val) {
      return;
    }
    const entry = { val, ts: Date.now(), ack };
    this.states.set(id, entry);
    this.emit('state', id, entry);
  }

  /**
   * Demo device by id.
   *
   * @param {string} id device id
   * @returns {object|undefined} the device, undefined if unknown
   */
  dev(id) {
    return this.content.devices.find((d) => d.id === id);
  }

  /**
   * State id of `key` of a demo device.
   *
   * @param {string} devId device id
   * @param {string} key datapoint key (power, brightness, ...)
   * @returns {string|undefined} the state id
   */
  sid(devId, key) {
    return this.dev(devId)?.states[key];
  }

  /**
   * Current value of `key` of a demo device.
   *
   * @param {string} devId device id
   * @param {string} key datapoint key (power, brightness, ...)
   * @returns {unknown} the value
   */
  devVal(devId, key) {
    return this.val(this.sid(devId, key));
  }

  /**
   * Sets `key` of a demo device.
   *
   * @param {string} devId device id
   * @param {string} key datapoint key (power, brightness, ...)
   * @param {unknown} val new value
   */
  putDev(devId, key, val) {
    this.put(this.sid(devId, key), val);
  }

  /**
   * State id of an energy datapoint (production, grid, batterySoc, ...).
   *
   * @param {string} key energy datapoint key
   * @returns {string} the state id
   */
  energyId(key) {
    return this.content.energy.states[key];
  }

  /** One simulation step (every TICK_MS). */
  tick() {
    const now = Date.now();
    const hour = hourOf(new Date(now));
    // passing clouds modulate the PV output
    const cloud = 0.75 + 0.25 * Math.sin(now / 60000);
    const pv = Math.round(sunAt(hour) ** 1.3 * 6800 * cloud);
    const outside = this.simulateWeather(hour, now);
    const heating = this.simulateThermostats();
    const heatPump = this.simulateHeatPump(heating, outside, now);
    this.simulateAirConditioner();
    this.simulateAirQuality();
    const plugs = this.simulatePlugs();
    this.simulateEnergy(pv, heatPump + plugs);
    this.simulateEvents();
    if (this.mower) {
      this.mower.tick(now);
      this.publishMower();
    }
  }

  /**
   * Outdoor temperature (warmest in the afternoon) and wind; returns the temperature.
   *
   * @param {number} hour hour of the day as a fraction (see hourOf)
   * @param {number} now current time (ms)
   * @returns {number} outdoor temperature (°C)
   */
  simulateWeather(hour, now) {
    const outside = round(6 + 9 * Math.max(0, Math.sin(((hour - 8) / 14) * Math.PI)) + Math.sin(now / 90000), 1);
    this.putDev('aussen_temp', 'value', outside);
    this.putDev('te_wp', 'outsideTemp', outside);
    this.putDev('aussen_wind', 'value', Math.round(10 + 6 * Math.sin(now / 45000)));
    return outside;
  }

  /**
   * Thermostats: the room temperature approaches the setpoint, the valve opens proportionally to the gap.
   *
   * @returns {number} sum of the valve openings (heat demand)
   */
  simulateThermostats() {
    let demand = 0;
    for (const id of THERMOSTATS) {
      const cur = this.devVal(id, 'current');
      const tgt = this.devVal(id, 'target');
      const next = round(cur + clamp((tgt - cur) * 0.08, -0.15, 0.15) - 0.01 * (cur - 19) * 0.1, 2);
      this.putDev(id, 'current', next);
      const valve = clamp(Math.round((tgt - next) * 40), 0, 100);
      this.putDev(id, 'valve', valve);
      demand += valve;
    }
    this.putDev('wz_temp', 'value', this.devVal('wz_heizung', 'current'));
    return demand;
  }

  /**
   * Heat pump: the load follows the heat demand of the thermostats, the COP improves with the outside
   * temperature.
   *
   * @param {number} demand heat demand: sum of the valve openings (see simulateThermostats)
   * @param {number} outside outdoor temperature (°C)
   * @param {number} now current time (ms)
   * @returns {number} its electric power (W) for the house consumption
   */
  simulateHeatPump(demand, outside, now) {
    const on = this.devVal('te_wp', 'power');
    const load = on ? clamp(demand / 200, 0.15, 1) : 0;
    const power = Math.round(load * 1400 + (on ? 100 : 0) + Math.sin(now / 5000) * 30);
    const cop = on ? round(3.4 + outside / 20 + Math.sin(now / 20000) * 0.2, 1) : 0;
    this.putDev('te_wp', 'compressor', Boolean(on && load > 0.1));
    this.putDev('te_wp', 'electricPower', on ? power : 0);
    this.putDev('te_wp', 'heatPower', on ? Math.round(power * cop) : 0);
    this.putDev('te_wp', 'cop', cop);
    this.putDev('te_wp', 'flowTemp', on ? round(30 + load * 8 + Math.sin(now / 30000), 1) : round(outside + 12, 1));
    this.putDev('te_wp', 'returnTemp', on ? round(27 + load * 5, 1) : round(outside + 10, 1));
    return on ? power : 0;
  }

  /** Air conditioner: moves towards the setpoint while on, drifts back to 22.5 °C while off. */
  simulateAirConditioner() {
    const ac = this.dev('wz_klima');
    if (!ac) {
      return;
    }
    const cur = this.val(ac.states.current);
    const drift = this.val(ac.states.power) ? clamp((this.val(ac.states.target) - cur) * 0.15, -0.2, 0.2) : (22.5 - cur) * 0.01;
    this.put(ac.states.current, round(cur + drift, 2));
  }

  /** Random walk of the air quality sensors. */
  simulateAirQuality() {
    this.putDev('bu_co2', 'value', Math.round(clamp(this.devVal('bu_co2', 'value') + (Math.random() - 0.48) * 40, 450, 1500)));
    this.putDev('wz_hum', 'value', Math.round(clamp(this.devVal('wz_hum', 'value') + (Math.random() - 0.5) * 2, 30, 65)));
  }

  /**
   * Smart plugs report their consumption while switched on.
   *
   * @returns {number} their share of the house consumption (W)
   */
  simulatePlugs() {
    const washer = this.devVal('te_waschm', 'power');
    this.putDev('te_waschm', 'consumption', washer ? Math.round(380 + Math.random() * 90) : 0);
    const coffee = this.devVal('ku_kaffee', 'power');
    this.putDev('ku_kaffee', 'consumption', coffee ? Math.round(1150 + Math.random() * 100) : 0);
    return (washer ? 430 : 0) + (coffee ? 1180 : 0);
  }

  /**
   * Energy flow: house consumption = base load + lights + `appliances`; the battery charges from surplus
   * and discharges on deficit, the grid covers the rest; the daily and total yield add up the PV output.
   *
   * @param {number} pv PV output (W)
   * @param {number} appliances heat pump and plugs (W)
   */
  simulateEnergy(pv, appliances) {
    const lights = this.content.devices
      .filter((d) => d.type === 'light' && this.val(d.states.power))
      .reduce((sum, d) => sum + 8 + (this.val(d.states.brightness) ?? 100) * 0.12, 0);
    const consumption = Math.round(180 + lights + appliances + Math.random() * 40);
    const soc = this.val(this.energyId('batterySoc'));
    let battery = 0; // > 0 discharges into the house, < 0 charges
    const surplus = pv - consumption;
    if (surplus > 100 && soc < 100) {
      battery = -Math.min(surplus, BATTERY_MAX_W);
    } else if (surplus < -100 && soc > BATTERY_MIN_SOC) {
      battery = Math.min(-surplus, BATTERY_MAX_W);
    }
    this.put(this.energyId('production'), pv);
    this.put(this.energyId('consumption'), consumption);
    this.put(this.energyId('battery'), battery);
    this.put(this.energyId('grid'), Math.round(consumption - pv - battery));
    this.put(this.energyId('batterySoc'), round(clamp(soc - (battery / BATTERY_MAX_W) * 0.05, 5, 100), 1));
    // kWh produced during this tick: W * tick seconds / 3 600 000
    const daily = round((this.val(this.energyId('dailyYield')) || 0) + (pv * (TICK_MS / 1000)) / 3600000, 3);
    this.put(this.energyId('dailyYield'), daily);
    this.put(this.energyId('totalYield'), round(TOTAL_YIELD_BEFORE + daily, 1));
  }

  /** Occasional camera motion (normal or people), hallway motion and an opening front door. */
  simulateEvents() {
    if (Math.random() < CAMERA_MOTION_CHANCE) {
      const cam = this.content.cameras[Math.floor(Math.random() * this.content.cameras.length)];
      this.pulse(Math.random() < CAMERA_PEOPLE_SHARE ? cam.peopleState : cam.motionState, CAMERA_MOTION_MS);
    }
    if (Math.random() < HALLWAY_MOTION_CHANCE) {
      this.pulse(this.sid('flur_motion', 'value'), HALLWAY_MOTION_MS);
    }
    const door = this.sid('haustuer', 'value');
    if (Math.random() < DOOR_CHANCE && !this.val(door)) {
      this.pulse(door, DOOR_OPEN_MS);
    }
  }

  /**
   * Sets a boolean state for `ms`.
   *
   * @param {string} id state id
   * @param {number} ms how long the state stays true (ms)
   */
  pulse(id, ms) {
    this.put(id, true);
    this.later(() => this.put(id, false), ms);
  }

  /** Emits the changed datapoints of the simulated mower. */
  publishMower() {
    for (const [id, val] of this.mower.entries(Date.now())) {
      this.put(id, val);
    }
  }

  /**
   * Demo cameras: an animated SVG instead of a real picture, with the time in the server language.
   *
   * @param {string} camId
   * @returns {string|null} SVG document, null for unknown cameras
   */
  cameraSvg(camId) {
    const cam = this.content.cameras.find((c) => c.id === camId);
    if (!cam) {
      return null;
    }
    const t = Date.now() / 1000;
    const hue = 200 + Number(camId) * 28;
    const x = 160 + Math.sin(t / 3 + Number(camId)) * 110;
    const motion = this.val(cam.motionState) || this.val(cam.peopleState);
    const time = new Date().toLocaleTimeString(intlTag(getServerLocale()));
    return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 640 360">
<defs><linearGradient id="g" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="hsl(${hue},45%,26%)"/><stop offset="1" stop-color="hsl(${hue},35%,10%)"/></linearGradient></defs>
<rect width="640" height="360" fill="url(#g)"/>
<path d="M0 250 L640 220 L640 360 L0 360Z" fill="hsl(${hue},25%,14%)"/>
<rect x="${x + 120}" y="150" width="60" height="110" rx="6" fill="hsl(${hue},20%,20%)"/>
<rect x="${x + 330}" y="110" width="90" height="150" rx="6" fill="hsl(${hue},20%,18%)"/>
${motion ? `<g><circle cx="${x + 230}" cy="190" r="16" fill="#e8d5c0"/><rect x="${x + 212}" y="208" width="36" height="62" rx="12" fill="#d96b4a"/></g><rect x="${x + 190}" y="165" width="82" height="118" fill="none" stroke="#ff5d5d" stroke-width="3" stroke-dasharray="8 5"/>` : ''}
<rect width="640" height="360" fill="none" stroke="rgba(255,255,255,.08)"/>
<text x="620" y="344" text-anchor="end" fill="#fff" font-family="monospace" font-size="18" opacity=".6">DEMO</text>
<text x="20" y="344" fill="#fff" font-family="monospace" font-size="18" opacity=".75">${time}</text>
<circle cx="610" cy="26" r="7" fill="#ff3b3b"><animate attributeName="opacity" values="1;.2;1" dur="1.6s" repeatCount="indefinite"/></circle>
</svg>`;
  }

  /**
   * Sets a state like ioBroker would (value coerced to the object type). Buttons of the mower go to its
   * simulation, blinds travel gradually.
   *
   * @param {string} id
   * @param {unknown} value
   */
  async set(id, value) {
    const val = coerce(value, this.objects.get(id)?.type);
    // buttons of the mower (and its charging station position) go to the mower simulation
    const mowerKey = this.mower?.keyOf(id);
    if (mowerKey && this.mower.command(mowerKey, val)) {
      this.publishMower();
      return;
    }
    const blind = this.content.devices.find((d) => d.type === 'blind' && d.states.position === id);
    if (!blind) {
      return this.put(id, val);
    }
    this.moveBlind(id, clamp(Number(val) || 0, 0, 100));
  }

  /**
   * Moves a blind towards `target` in steps; the position state reports the actual value.
   *
   * @param {string} id state id of the blind position
   * @param {number} target target position (0 … 100 %)
   */
  moveBlind(id, target) {
    timers.clearInterval(this.travel.get(id));
    const step = () => {
      const cur = Number(this.val(id)) || 0;
      const next = cur + clamp(target - cur, -BLIND_STEP, BLIND_STEP);
      this.put(id, next);
      if (next === target) {
        timers.clearInterval(this.travel.get(id));
        this.travel.delete(id);
      }
    };
    this.travel.set(id, timers.setInterval(step, BLIND_STEP_MS));
  }

  /**
   * Datapoint search for the settings page (same semantics as IoBrokerSource#search).
   *
   * @param {string} q search words
   * @param {number} [limit]
   */
  search(q, limit = 30) {
    return searchObjects(this.objects.values(), q, limit);
  }

  /**
   * Synthetic past values for the demo charts: daily curves for the energy datapoints, a gentle wave
   * around the current value for everything else.
   *
   * @param {string} id
   * @param {number} [hours]
   * @param {number} [points]
   * @returns {[number, number][]} [timestamp, value] pairs, oldest first
   */
  history(id, hours = 24, points = 144) {
    const now = Date.now();
    const cur = Number(this.val(id)) || 0;
    const e = this.content.energy.states;
    const out = [];
    for (let i = points; i >= 0; i--) {
      const t = now - (i * hours * 3600000) / points;
      const h = hourOf(new Date(t));
      const sun = sunAt(h);
      const wobble = Math.sin(t / 700000) * 0.5 + Math.sin(t / 150000) * 0.5;
      let v;
      if (id === e.production) {
        v = sun ** 1.3 * 6800 * (0.8 + 0.2 * wobble);
      } else if (id === e.consumption) {
        v =
          500 +
          900 * Math.max(0, Math.sin(((h - 5) / 6) * Math.PI)) +
          1200 * Math.max(0, Math.sin(((h - 16) / 6) * Math.PI)) +
          150 * wobble;
      } else if (id === e.grid) {
        v = 300 + 700 * Math.sin(h / 3.5) - sun * 3500;
      } else if (id === e.battery) {
        v = sun > 0.2 ? -2000 * sun : 900 * (1 - sun);
      } else if (id === e.batterySoc) {
        v = 30 + 65 * Math.max(0, Math.min(1, (h - 7) / 8)) * (h < 17 ? 1 : Math.max(0.35, 1 - (h - 17) / 8));
      } else {
        v = cur + Math.sin(h / 3.8 + id.length) * Math.max(1, Math.abs(cur) * 0.06) + wobble * 0.3;
      }
      out.push([Math.round(t), round(v, 2)]);
    }
    return out;
  }

  /** Connection info for the status display (the demo is always connected). */
  status() {
    return { connected: this.connected, error: null, objects: this.objects.size, demo: true };
  }
}
