/**
 * Daikin cloud (adapter `daikin-cloud`): air conditioners and Altherma heat pumps. The labels of the
 * operation modes and fan speeds are worded in the language of the discovery run.
 */
import { deviceOf, slug } from './names.js';

/** Daikin operation modes: catalog key of the label and icon per mode key. */
const MODES = {
  fanOnly: ['names.modeFan', 'fan'],
  heating: ['names.modeHeat', 'flame'],
  cooling: ['names.modeCool', 'snowflake'],
  auto: ['names.modeAuto', 'sparkles'],
  dry: ['names.modeDry', 'droplets'],
};
/** Daikin fan speeds: catalog key of the label per speed key. */
const FAN_SPEEDS = { auto: 'names.fanAuto', quiet: 'names.fanQuiet', fixed: 'discovery.fanFixed' };

/**
 * Mode buttons for a Daikin unit from the `states` list of its operationMode object; unknown modes keep
 * their key as label.
 * @param {object|undefined} modeObj ioBroker object of the operationMode datapoint
 * @param {(key: string) => string} t translation of the discovery language
 * @param {Record<string, string>} [targets] mode key -> setpoint key of the device (air conditioner only)
 */
function modeOptions(modeObj, t, targets = {}) {
  return Object.entries(modeObj?.states || {}).map(([value, key]) => {
    const [label, icon] = MODES[key] ? [t(MODES[key][0]), MODES[key][1]] : [key, 'sparkles'];
    const target = Object.hasOwn(targets, key) ? targets[key] : undefined;
    return { value, label, icon, ...(target ? { target } : {}) };
  });
}

/** Room air conditioner of a unit: one setpoint per operating mode, fan speeds. */
async function airConditioner(unit, { byId, rooms, add, read, t }) {
  const name = String((await read(`${unit}.climateControl.name`)) || t('names.airConditioner'));
  const modes = modeOptions(byId.get(`${unit}.climateControl.operationMode`), t, { heating: 'targetHeat', cooling: 'targetCool', auto: 'targetAuto' });
  const fanObj = byId.get(`${unit}.climateControl.fanControl.operationModes.cooling.fanSpeed.currentMode`);
  const fanModes = Object.entries(fanObj?.states || {}).map(([value, key]) => ({ value, label: FAN_SPEEDS[key] ? t(FAN_SPEEDS[key]) : key }));
  const states = {
    power: `${unit}.climateControl.onOffMode`,
    mode: `${unit}.climateControl.operationMode`,
    current: `${unit}.climateControl.sensoryData.roomTemperature`,
  };
  for (const [key, mode] of [['targetHeat', 'heating'], ['targetCool', 'cooling'], ['targetAuto', 'auto']]) {
    const setpoint = `${unit}.climateControl.temperatureControl.operationModes.${mode}.setpoints.roomTemperature`;
    if (byId.has(setpoint)) states[key] = setpoint;
  }
  if (fanObj) states.fan = fanObj.id;
  add(
    { id: `daikin_${slug(unit.split('.').pop())}`, type: 'climate', name: t('discovery.airConditionerNamed', { name }), states, options: { min: 16, max: 30, step: 1, modes, fanModes } },
    // the unit's name is usually its room
    rooms.key(name),
  );
}

/** Altherma heat pump of a unit: heating circuit and hot water tank. */
function heatPump(unit, { byId, rooms, add, t }) {
  const modes = modeOptions(byId.get(`${unit}.climateControlMainZone.operationMode`), t);
  const dhw = byId.get(`${unit}.domesticHotWaterTank.temperatureControl.operationModes.heating.setpoints.domesticHotWaterTemperature`);
  add(
    {
      id: `daikin_${slug(unit.split('.').pop())}`,
      type: 'heatpump',
      name: t('names.heatPump'),
      states: {
        power: `${unit}.climateControlMainZone.onOffMode`,
        mode: `${unit}.climateControlMainZone.operationMode`,
        flowTemp: `${unit}.climateControlMainZone.sensoryData.leavingWaterTemperature`,
        outsideTemp: `${unit}.climateControlMainZone.sensoryData.outdoorTemperature`,
        dhwTemp: `${unit}.domesticHotWaterTank.sensoryData.tankTemperature`,
        ...(dhw ? { dhwTarget: dhw.id } : {}),
      },
      options: { dhwMin: dhw?.min ?? 30, dhwMax: dhw?.max ?? 65, modes },
    },
    rooms.named('names.utilityRoom'),
  );
}

/**
 * Adds the air conditioners and heat pumps of every unit; the names of air conditioners are read from
 * the units.
 * @param {import('../discovery.js').DiscoveryContext} ctx
 */
export async function discoverDaikin(ctx) {
  // every unit lives under daikin-cloud.<instance>.<uuid>
  const units = new Set(ctx.matching(/^daikin-cloud\.\d+\.[0-9a-f-]{36}\./).map((o) => deviceOf(o.id)));
  for (const unit of units) {
    if (ctx.byId.has(`${unit}.climateControl.onOffMode`)) await airConditioner(unit, ctx);
    if (ctx.byId.has(`${unit}.climateControlMainZone.onOffMode`) && ctx.byId.has(`${unit}.domesticHotWaterTank.onOffMode`)) heatPump(unit, ctx);
  }
}
