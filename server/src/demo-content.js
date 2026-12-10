/**
 * Sample installation for the demo mode: rooms, devices, energy system, scenes, cameras and sample
 * notifications, plus believable start values. The datapoint ids look like `demo.0.<device>.<key>`.
 *
 * config/effective.js puts this content into the effective configuration while `demo` is switched on;
 * demo.js (DemoSource) simulates the datapoints. Names and texts are worded in the server language when the
 * content is built: the effective configuration is cached per server language, so it is rebuilt when the
 * language changes. Ids (rooms, devices, scenes, cameras, alerts) and datapoint ids never change.
 *
 * A device always has the same shape as in the real configuration:
 *   { id, type, name, room, icon?, states: { <key>: <ioBroker state id> }, options: {...} }
 */
import { getServerLocale, translate } from './i18n/index.js';

/** Adapter name and instance of the simulated datapoints. */
const DEMO_ADAPTER = 'demo';
const P = `${DEMO_ADAPTER}.0`;

/** Values of the simulated local weather station (key = weather datapoint key). */
const DEMO_WEATHER = {
  temperature: 9.4,
  feelsLike: 7.6,
  dewPoint: 5.1,
  humidity: 71,
  pressure: 1016.4,
  windSpeed: 12,
  windGust: 24,
  windDir: 225,
  rainToday: 0.4,
  rainLastHour: 0,
  lux: 18400,
};

/** Datapoint keys of the simulated robotic mower (those of the navimow adapter, see demo-mower.js). */
const MOWER_KEYS = [
  'state',
  'battery',
  'progress',
  'area',
  'weekArea',
  'x',
  'y',
  'heading',
  'positionTime',
  'track',
  'frame',
  'station',
  'updated',
  'online',
  'model',
  'firmware',
  'start',
  'pause',
  'resume',
  'home',
  'refresh',
  'resetMap',
];
const HEAT_PUMP_KEYS = [
  'power',
  'compressor',
  'flowTemp',
  'returnTemp',
  'outsideTemp',
  'dhwTemp',
  'dhwTarget',
  'electricPower',
  'heatPower',
  'cop',
];
const THERMOSTAT_OPTIONS = { min: 5, max: 30, step: 0.5 };

/**
 * Builds a demo device whose datapoints are named `demo.0.<id>.<key>`.
 *
 * @param {string} id device id
 * @param {string} type device type (light, thermostat, blind, ...)
 * @param {string} name display name
 * @param {string} room room id
 * @param {string[]} keys datapoint keys of the device type (power, brightness, ...)
 * @param {object} [options] type specific options (ranges, modes, ...)
 * @param {object} [extra] further fields such as `icon`
 */
const dev = (id, type, name, room, keys, options = {}, extra = {}) => ({
  id,
  type,
  name,
  room,
  states: Object.fromEntries(keys.map((k) => [k, `${P}.${id}.${k}`])),
  options,
  ...extra,
});

/**
 * Rooms of the demo installation.
 *
 * @param {(key: string) => string} t catalog text in the language of the demo
 * @returns {Array<{id: string, name: string, icon: string, floor: number}>} the rooms
 */
function demoRooms(t) {
  return [
    { id: 'wohnzimmer', name: t('names.livingRoom'), icon: 'sofa', floor: 0 },
    { id: 'kueche', name: t('names.kitchen'), icon: 'cooking', floor: 0 },
    { id: 'schlafzimmer', name: t('names.bedroom'), icon: 'bed', floor: 1 },
    { id: 'buero', name: t('names.office'), icon: 'desk', floor: 1 },
    { id: 'bad', name: t('demo.bathroom'), icon: 'bath', floor: 1 },
    { id: 'aussen', name: t('names.outdoor'), icon: 'trees', floor: 0 },
    { id: 'technik', name: t('names.utilityRoom'), icon: 'cpu', floor: -1 },
  ];
}

/**
 * Devices of the demo installation.
 *
 * @param {(key: string) => string} t catalog text in the language of the demo
 * @returns {object[]} the devices
 */
function demoDevices(t) {
  const dimmable = { brightnessMax: 100 };
  const climate = {
    min: 16,
    max: 30,
    step: 1,
    modes: [
      { value: 'cool', label: t('names.modeCool'), icon: 'snowflake' },
      { value: 'heat', label: t('names.modeHeat'), icon: 'flame' },
      { value: 'auto', label: t('names.modeAuto'), icon: 'sparkles' },
      { value: 'dry', label: t('names.modeDry'), icon: 'droplets' },
      { value: 'fan', label: t('names.modeFan'), icon: 'fan' },
    ],
    fanModes: [
      { value: 'auto', label: t('names.fanAuto') },
      { value: 'low', label: t('names.fanQuiet') },
      { value: 'mid', label: t('demo.fanMedium') },
      { value: 'high', label: t('demo.fanHigh') },
    ],
  };
  const thermostat = (id, room) =>
    dev(id, 'thermostat', t('names.heating'), room, ['current', 'target', 'valve'], { ...THERMOSTAT_OPTIONS });
  const sensor = (id, name, room, kind) => dev(id, 'sensor', name, room, ['value'], { kind });
  return [
    dev('wz_decke', 'light', t('demo.ceilingLight'), 'wohnzimmer', ['power', 'brightness'], { ...dimmable }),
    dev('wz_stehlampe', 'light', t('demo.floorLamp'), 'wohnzimmer', ['power', 'brightness', 'color'], { ...dimmable }),
    dev('ku_spots', 'light', t('demo.kitchenSpots'), 'kueche', ['power', 'brightness'], { ...dimmable }),
    dev('sz_nacht', 'light', t('demo.bedsideLamp'), 'schlafzimmer', ['power', 'brightness'], { ...dimmable }),
    dev('bu_tisch', 'light', t('demo.deskLamp'), 'buero', ['power', 'brightness'], { ...dimmable }),
    dev('bad_spiegel', 'light', t('demo.mirrorLight'), 'bad', ['power']),
    dev('gar_weg', 'light', t('demo.gardenLights'), 'aussen', ['power'], {}, { icon: 'trees' }),
    dev('gar_fassade', 'light', t('demo.facadeLight'), 'aussen', ['power', 'brightness'], { ...dimmable }),

    thermostat('wz_heizung', 'wohnzimmer'),
    thermostat('sz_heizung', 'schlafzimmer'),
    thermostat('bu_heizung', 'buero'),
    thermostat('bad_heizung', 'bad'),

    dev('wz_rollo', 'blind', t('demo.patioBlind'), 'wohnzimmer', ['position']),
    dev('ku_rollo', 'blind', t('demo.kitchenBlind'), 'kueche', ['position']),
    dev('sz_rollo', 'blind', t('names.blind'), 'schlafzimmer', ['position']),

    dev('ku_kaffee', 'switch', t('demo.coffeeMachine'), 'kueche', ['power', 'consumption'], {}, { icon: 'coffee' }),
    dev('te_waschm', 'switch', t('demo.washingMachine'), 'technik', ['power', 'consumption'], {}, { icon: 'washing' }),

    dev('wz_klima', 'climate', t('names.airConditioner'), 'wohnzimmer', ['power', 'mode', 'target', 'current', 'fan'], climate),
    dev('te_wp', 'heatpump', t('names.heatPump'), 'technik', HEAT_PUMP_KEYS, { dhwMin: 35, dhwMax: 65 }),

    sensor('aussen_temp', t('names.outdoorTemperature'), 'aussen', 'temperature'),
    sensor('aussen_wind', t('names.wind'), 'aussen', 'wind'),
    sensor('wz_hum', t('names.humidity'), 'wohnzimmer', 'humidity'),
    sensor('wz_temp', t('demo.roomTemperature'), 'wohnzimmer', 'temperature'),
    sensor('bu_co2', t('names.co2'), 'buero', 'co2'),
    sensor('flur_motion', t('demo.hallwayMotion'), 'wohnzimmer', 'motion'),
    sensor('haustuer', t('demo.frontDoor'), 'aussen', 'door'),
    sensor('ku_fenster', t('demo.window'), 'kueche', 'window'),

    // robotic mower with the datapoints of the navimow adapter (simulated by demo-mower.js)
    dev('gar_maeher', 'mower', t('names.mower'), 'aussen', MOWER_KEYS),
  ];
}

/**
 * Scenes of the demo installation; "all off" and "good night" switch off every light.
 *
 * @param {(key: string) => string} t catalog text in the language of the demo
 * @param {Array<{type: string, states: Record<string, string>}>} devices the demo devices (see demoDevices)
 * @returns {object[]} the scenes
 */
function demoScenes(t, devices) {
  const lightIds = devices.filter((d) => d.type === 'light').map((d) => d.states.power);
  const s = (state, value) => ({ state, value });
  const allLightsOff = lightIds.map((id) => s(id, false));
  const blinds = (position) => ['wz_rollo', 'ku_rollo', 'sz_rollo'].map((id) => s(`${P}.${id}.position`, position));
  return [
    {
      id: 'morgen',
      name: t('demo.sceneGoodMorning'),
      icon: 'sunrise',
      actions: [...blinds(100), s(`${P}.ku_spots.power`, true), s(`${P}.ku_kaffee.power`, true)],
    },
    {
      id: 'film',
      name: t('demo.sceneMovieNight'),
      icon: 'clapperboard',
      actions: [
        s(`${P}.wz_decke.power`, false),
        s(`${P}.wz_stehlampe.power`, true),
        s(`${P}.wz_stehlampe.brightness`, 20),
        s(`${P}.wz_stehlampe.color`, '#ff8a3d'),
        s(`${P}.wz_rollo.position`, 0),
      ],
    },
    { id: 'gehen', name: t('demo.sceneAllOff'), icon: 'power', actions: [...allLightsOff, s(`${P}.ku_kaffee.power`, false)] },
    {
      id: 'nacht',
      name: t('demo.sceneGoodNight'),
      icon: 'moon',
      actions: [...allLightsOff, ...blinds(0), s(`${P}.sz_heizung.target`, 18)],
    },
  ];
}

/**
 * Cameras of the demo installation (pictures are drawn by DemoSource#cameraSvg).
 *
 * @param {(key: string) => string} t catalog text in the language of the demo
 * @returns {object[]} the cameras
 */
function demoCameras(t) {
  const camera = (id, name) => ({
    id,
    name,
    room: 'aussen',
    popup: true,
    motionState: `${P}.cam.${id}.motion`,
    peopleState: `${P}.cam.${id}.people`,
  });
  return [
    camera('1', t('demo.cameraEntrance')),
    camera('2', t('names.garden')),
    camera('3', t('demo.cameraGarage')),
    camera('4', t('demo.cameraPatio')),
  ];
}

/**
 * Sample notifications (same shape as `alerts` in the configuration, see alerts.js). Their messages keep
 * the `{value}` placeholder of the alert rules; it is filled in when the alert fires.
 *
 * @param {(key: string) => string} t catalog text in the language of the demo
 * @returns {object[]} the alert rules
 */
function demoAlerts(t) {
  const alert = (id, name, state, op, value, severity, message, view, room = '', extra = {}) => ({
    id,
    name,
    enabled: true,
    state,
    op,
    value,
    hysteresis: 0,
    delaySeconds: 0,
    severity,
    message,
    view,
    room,
    requireAck: severity === 'alarm',
    ...extra,
  });
  return [
    alert(
      'haustuer',
      t('demo.alertFrontDoorName'),
      `${P}.haustuer.value`,
      'on',
      '',
      'alarm',
      t('demo.alertFrontDoorMessage'),
      'rooms',
      'aussen',
    ),
    alert('co2_buero', t('demo.alertCo2Name'), `${P}.bu_co2.value`, '>', 1000, 'warning', t('demo.alertCo2Message'), 'rooms', 'buero', {
      hysteresis: 100,
    }),
    alert(
      'feuchte_wz',
      t('demo.alertHumidityName'),
      `${P}.wz_hum.value`,
      '>',
      60,
      'warning',
      t('demo.alertHumidityMessage'),
      'climate',
      '',
      { hysteresis: 3 },
    ),
    alert('frost', t('demo.alertFrostName'), `${P}.aussen_temp.value`, '<', 3, 'alarm', t('demo.alertFrostMessage'), 'weather'),
    alert(
      'waschmaschine',
      t('demo.washingMachine'),
      `${P}.te_waschm.power`,
      'on',
      '',
      'info',
      t('demo.alertWasherMessage'),
      'rooms',
      'technik',
    ),
  ];
}

/**
 * The complete demo installation (fresh objects on every call, so callers may modify them).
 *
 * @param {string} [locale] language of the names and texts (default: the server language)
 * @returns {{rooms: object[], devices: object[], energy: object, scenes: object[], cameras: object[], alerts: object[],
 *   weatherStates: Record<string, string>}}
 */
export function demoContent(locale = getServerLocale()) {
  const t = (key) => translate(locale, key);
  const devices = demoDevices(t);
  const energy = {
    enabled: true,
    gridInvert: false,
    batteryInvert: false,
    states: Object.fromEntries(
      ['production', 'consumption', 'grid', 'battery', 'batterySoc', 'dailyYield', 'totalYield'].map((k) => [k, `${P}.energy.${k}`]),
    ),
  };
  return {
    rooms: demoRooms(t),
    devices,
    energy,
    scenes: demoScenes(t, devices),
    cameras: demoCameras(t),
    alerts: demoAlerts(t),
    weatherStates: Object.fromEntries(Object.keys(DEMO_WEATHER).map((k) => [k, `${P}.weather.${k}`])),
  };
}

/** Start values of the thermostats: device id -> [current temperature, setpoint]. */
const THERMOSTAT_START = { wz_heizung: [21.4, 22], sz_heizung: [18.6, 18], bu_heizung: [20.8, 21], bad_heizung: [22.1, 23] };

/** Start values of single datapoints: device id -> {key: value}. */
const DEVICE_START = {
  wz_decke: { power: true, brightness: 65 },
  ku_spots: { power: true },
  gar_weg: { power: true },
  wz_stehlampe: { color: '#ffb866' },
  wz_rollo: { position: 100 },
  ku_rollo: { position: 100 },
  sz_rollo: { position: 30 },
  ku_kaffee: { power: false, consumption: 0 },
  te_waschm: { power: true, consumption: 412 },
  wz_klima: { power: false, mode: 'cool', target: 23, current: 24.1, fan: 'auto' },
  te_wp: {
    power: true,
    compressor: true,
    flowTemp: 34.5,
    returnTemp: 29.8,
    outsideTemp: 9.4,
    dhwTemp: 49.2,
    dhwTarget: 50,
    electricPower: 780,
    heatPower: 3100,
    cop: 4,
  },
  aussen_temp: { value: 9.4 },
  aussen_wind: { value: 12 },
  wz_hum: { value: 46 },
  wz_temp: { value: 21.4 },
  bu_co2: { value: 720 },
  flur_motion: { value: false },
  haustuer: { value: false },
  ku_fenster: { value: false },
};

/** Start values of the energy system. */
const ENERGY_START = { production: 0, consumption: 800, grid: 800, battery: 0, batterySoc: 62, dailyYield: 0, totalYield: 8421 };

/**
 * Start values of all demo datapoints.
 *
 * @returns {Record<string, unknown>} state id -> value
 */
export function demoInitialStates() {
  const { devices, energy, cameras } = demoContent();
  const values = {};
  const set = (device, key, val) => {
    if (device.states[key]) {
      values[device.states[key]] = val;
    }
  };
  for (const d of devices) {
    // lights start switched off with a warm white
    if (d.type === 'light') {
      Object.entries({ power: false, brightness: 80, color: '#ffd9a0' }).forEach(([k, v]) => set(d, k, v));
    }
    const thermostat = THERMOSTAT_START[d.id];
    if (thermostat) {
      Object.entries({ current: thermostat[0], target: thermostat[1], valve: 20 }).forEach(([k, v]) => set(d, k, v));
    }
    Object.entries(DEVICE_START[d.id] ?? {}).forEach(([k, v]) => set(d, k, v));
  }
  for (const [k, v] of Object.entries(ENERGY_START)) {
    values[energy.states[k]] = v;
  }
  for (const [k, v] of Object.entries(DEMO_WEATHER)) {
    values[`${P}.weather.${k}`] = v;
  }
  for (const c of cameras) {
    values[c.motionState] = false;
    values[c.peopleState] = false;
  }
  return values;
}
