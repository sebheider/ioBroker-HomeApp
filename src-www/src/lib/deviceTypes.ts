/**
 * Description of the supported device types.
 *
 * `fields` lists the ioBroker datapoints a device of that type can use (the settings editor
 * renders one datapoint picker per field); `options` are additional device settings
 * (ranges, units, mode lists). The cards in components/device-cards/ implement the behaviour.
 */
import type { ChoiceOption, DeviceType } from './types';

/** An ioBroker datapoint a device type can use. */
export interface StateField {
  key: string;
  label: string;
  required?: boolean;
  hint?: string;
}

/** An additional device setting and the input used to edit it. */
export interface OptionField {
  key: string;
  label: string;
  kind: 'number' | 'bool' | 'text' | 'select' | 'list';
  choices?: ChoiceOption[];
  hint?: string;
  placeholder?: string;
}

/** Label, default icon, datapoints and options of a device type. */
export interface DeviceTypeInfo {
  label: string;
  icon: string;
  fields: StateField[];
  options: OptionField[];
}

/** Presentation of a sensor kind; `boolean` sensors show a state text instead of a number. */
export interface SensorKind {
  label: string;
  icon: string;
  unit: string;
  boolean?: boolean;
  /** Colour theme of the card (`tone-*` CSS class). */
  tone: string;
}

/** Sensor kinds selectable for devices of type "sensor" (option `kind`). */
export const SENSOR_KINDS: Record<string, SensorKind> = {
  temperature: { label: 'common.temperature', icon: 'thermometer', unit: '°C', tone: 'heat' },
  humidity: { label: 'common.humidity', icon: 'droplets', unit: '%', tone: 'cool' },
  co2: { label: 'common.co', icon: 'wind', unit: 'ppm', tone: 'green' },
  power: { label: 'devices.power2', icon: 'zap', unit: 'W', tone: 'energy' },
  energy: { label: 'common.energy', icon: 'battery', unit: 'kWh', tone: 'energy' },
  lux: { label: 'common.brightness', icon: 'sun', unit: 'lx', tone: 'light' },
  pressure: { label: 'common.airPressure', icon: 'gauge', unit: 'hPa', tone: 'cool' },
  wind: { label: 'common.wind', icon: 'wind', unit: 'km/h', tone: 'cool' },
  rain: { label: 'common.rain', icon: 'rain', unit: 'mm', tone: 'cool' },
  battery: { label: 'common.battery', icon: 'battery', unit: '%', tone: 'green' },
  generic: { label: 'devices.reading', icon: 'activity', unit: '', tone: 'cool' },
  motion: { label: 'common.motion', icon: 'activity', unit: '', boolean: true, tone: 'alert' },
  presence: { label: 'common.presence', icon: 'home', unit: '', boolean: true, tone: 'green' },
  door: { label: 'devices.door', icon: 'doorclosed', unit: '', boolean: true, tone: 'alert' },
  window: { label: 'common.window', icon: 'blinds', unit: '', boolean: true, tone: 'alert' },
  smoke: { label: 'devices.smokeDetector', icon: 'siren', unit: '', boolean: true, tone: 'alert' },
  water: { label: 'devices.waterLeakDetector', icon: 'droplets', unit: '', boolean: true, tone: 'alert' },
};

/** All supported device types. */
export const DEVICE_TYPES: Record<DeviceType, DeviceTypeInfo> = {
  light: {
    label: 'common.lights',
    icon: 'light',
    fields: [
      { key: 'power', label: 'devices.onOffLeaveBlankFor' },
      { key: 'brightness', label: 'devices.brightnessDimmer' },
      { key: 'color', label: 'devices.colorHexEGFf8800' },
    ],
    options: [
      { key: 'brightnessMax', label: 'devices.maximumBrightnessValue', kind: 'number', hint: 'devices.eG100Or254', placeholder: '100' },
    ],
  },
  switch: {
    label: 'devices.plugSwitch',
    icon: 'plug',
    fields: [
      { key: 'power', label: 'devices.onOff', required: true },
      { key: 'consumption', label: 'devices.consumptionW' },
    ],
    options: [],
  },
  thermostat: {
    label: 'devices.radiatorThermostat',
    icon: 'flame',
    fields: [
      { key: 'target', label: 'devices.targetTemperature', required: true },
      { key: 'current', label: 'devices.currentTemperature' },
      { key: 'valve', label: 'devices.valvePosition' },
    ],
    options: [
      { key: 'min', label: 'devices.minimum', kind: 'number', placeholder: '5' },
      { key: 'max', label: 'devices.maximum', kind: 'number', placeholder: '30' },
      { key: 'step', label: 'devices.stepSize', kind: 'number', placeholder: '0.5' },
    ],
  },
  blind: {
    label: 'devices.shutterBlind',
    icon: 'blinds',
    fields: [{ key: 'position', label: 'devices.position0100', required: true }],
    options: [
      { key: 'invert', label: 'devices.invertPosition0Open', kind: 'bool' },
      { key: 'positionMin', label: 'devices.minimumPositionValue', kind: 'number', placeholder: '0' },
      { key: 'positionMax', label: 'devices.maximumPositionValue', kind: 'number', placeholder: '100' },
    ],
  },
  sensor: {
    label: 'devices.sensor',
    icon: 'activity',
    fields: [{ key: 'value', label: 'devices.value', required: true }],
    options: [
      {
        key: 'kind',
        label: 'common.type',
        kind: 'select',
        choices: Object.entries(SENSOR_KINDS).map(([value, k]) => ({ value, label: k.label })),
      },
      { key: 'unit', label: 'devices.overrideUnit', kind: 'text' },
    ],
  },
  climate: {
    label: 'devices.airConditioner',
    icon: 'snowflake',
    fields: [
      { key: 'power', label: 'devices.onOff', required: true },
      { key: 'mode', label: 'devices.operatingMode' },
      { key: 'target', label: 'devices.targetTemperatureShared' },
      { key: 'targetHeat', label: 'devices.heatingTargetTemperature' },
      { key: 'targetCool', label: 'devices.coolingTargetTemperature' },
      { key: 'targetAuto', label: 'devices.autoTargetTemperature' },
      { key: 'current', label: 'devices.currentTemperature' },
      { key: 'fan', label: 'devices.fanSpeed' },
    ],
    options: [
      { key: 'min', label: 'devices.minimum', kind: 'number', placeholder: '16' },
      { key: 'max', label: 'devices.maximum', kind: 'number', placeholder: '30' },
      { key: 'step', label: 'devices.stepSize', kind: 'number', placeholder: '1' },
      { key: 'modes', label: 'devices.operatingModes', kind: 'list', hint: 'devices.valueNameEGCool' },
      { key: 'fanModes', label: 'devices.fanSpeeds', kind: 'list', hint: 'devices.valueNameEGAuto' },
    ],
  },
  heatpump: {
    label: 'common.heatPump',
    icon: 'heater',
    fields: [
      { key: 'power', label: 'devices.onOff' },
      { key: 'compressor', label: 'devices.compressorRunningSpeed', hint: 'devices.switchTrue1OrSpeed' },
      { key: 'flowTemp', label: 'devices.flowTemperature2' },
      { key: 'returnTemp', label: 'devices.returnTemperature2' },
      { key: 'outsideTemp', label: 'common.outdoorTemperature' },
      { key: 'dhwTemp', label: 'devices.currentHotWaterTemperature' },
      { key: 'dhwTarget', label: 'devices.targetHotWaterTemperature' },
      { key: 'mode', label: 'devices.heatingCircuitMode' },
      { key: 'electricPower', label: 'devices.electricalPowerConsumption' },
      { key: 'heatPower', label: 'devices.heatingPower' },
      { key: 'cop', label: 'devices.copPerformanceFactor' },
    ],
    options: [
      { key: 'dhwMin', label: 'devices.hotWaterMinimum', kind: 'number', placeholder: '35' },
      { key: 'dhwMax', label: 'devices.hotWaterMaximum', kind: 'number', placeholder: '65' },
      {
        key: 'powerUnit',
        label: 'devices.powerUnit',
        kind: 'select',
        choices: [
          { value: 'W', label: 'devices.wattsW' },
          { value: 'kW', label: 'devices.kilowattsKw' },
        ],
        hint: 'devices.howTheDatapointsReportElectrical',
      },
    ],
  },
  mower: {
    label: 'common.lawnMower',
    icon: 'mower',
    fields: [
      { key: 'state', label: 'common.status', required: true, hint: 'devices.navimowStatusVehiclestate' },
      { key: 'battery', label: 'devices.battery', hint: 'devices.navimowStatusBattery' },
      { key: 'progress', label: 'devices.progress', hint: 'devices.navimowLocationMowingpercentage' },
      { key: 'area', label: 'devices.mowedAreaM', hint: 'devices.navimowLocationSubtotalarea' },
      { key: 'weekArea', label: 'devices.mowedThisWeekM', hint: 'devices.navimowLocationMowingweekarea' },
      { key: 'x', label: 'devices.positionXM', hint: 'devices.navimowLocationPosturex' },
      { key: 'y', label: 'devices.positionYM', hint: 'devices.navimowLocationPosturey' },
      { key: 'heading', label: 'devices.headingRad', hint: 'devices.navimowLocationPosturetheta' },
      { key: 'positionTime', label: 'devices.timeOfLastPosition', hint: 'devices.navimowLocationTime' },
      { key: 'track', label: 'devices.trackJson', hint: 'devices.navimowMaptrackRequiresTheMap' },
      { key: 'frame', label: 'devices.mapFrameJson', hint: 'devices.navimowMapframe' },
      { key: 'station', label: 'devices.chargingStationJson', hint: 'devices.navimowDockposition' },
      { key: 'updated', label: 'devices.timeOfLastStatusUpdate', hint: 'devices.navimowStatusTimestamp' },
      { key: 'online', label: 'devices.cloudConnected', hint: 'devices.navimow0InfoConnection' },
      { key: 'model', label: 'common.model', hint: 'devices.navimowGeneralModel' },
      { key: 'firmware', label: 'common.firmware', hint: 'devices.navimowGeneralFirmware' },
      { key: 'start', label: 'devices.startButton', hint: 'devices.navimowRemoteStart' },
      { key: 'pause', label: 'devices.pauseButton', hint: 'devices.navimowRemotePause' },
      { key: 'resume', label: 'devices.resumeButton', hint: 'devices.navimowRemoteResume' },
      { key: 'home', label: 'devices.returnToChargingStationButton', hint: 'devices.navimowRemoteDock' },
      { key: 'refresh', label: 'devices.refreshStatusButton', hint: 'devices.navimowRemoteRefresh' },
      { key: 'resetMap', label: 'devices.resetMapButton', hint: 'devices.navimowRemoteResetmap' },
      // adapters with one datapoint for all commands instead of a button per command (see commandTarget)
      { key: 'command', label: 'devices.commandDatapoint', hint: 'devices.commandDatapointHint' },
    ],
    options: [
      { key: 'stateMap', label: 'devices.ownStateValues', kind: 'list', hint: 'devices.ownStateValuesHint' },
      { key: 'commandValues', label: 'devices.commandValues', kind: 'list', hint: 'devices.commandValuesHint' },
      { key: 'cutWidth', label: 'devices.cuttingWidthCm', kind: 'number', hint: 'devices.widthOfTheMowedPath', placeholder: '20' },
      {
        key: 'rotate',
        label: 'devices.rotateMap',
        kind: 'select',
        choices: [
          { value: '', label: 'devices.doNotRotate' },
          { value: '90', label: 'devices.n90Clockwise' },
          { value: '180', label: 'devices.n180' },
          { value: '270', label: 'devices.n90Counterclockwise' },
        ],
        hint: 'devices.rotateTheMapToMatch',
      },
    ],
  },
};

/** Datapoints of the energy system (PV, battery, grid, wallbox) offered in the settings. */
export const ENERGY_FIELDS: StateField[] = [
  { key: 'production', label: 'devices.solarProductionW' },
  { key: 'consumption', label: 'devices.homeConsumptionW' },
  { key: 'grid', label: 'devices.gridWImport' },
  { key: 'battery', label: 'devices.batteryWDischarging' },
  { key: 'batterySoc', label: 'devices.batteryCharge' },
  { key: 'wallbox', label: 'devices.evChargerW' },
  { key: 'autarky', label: 'devices.selfSufficiency' },
  { key: 'selfConsumption', label: 'devices.selfConsumption' },
  { key: 'dailyYield', label: 'devices.dailyYieldKwh' },
  { key: 'totalYield', label: 'devices.totalYieldKwh' },
];
