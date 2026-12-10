/**
 * Display texts of a Bambu Lab printer: printer states, print stages, speed levels, fans, nozzles and
 * external spools.
 *
 * Every label is a localized text (see i18n/index.js) that is rendered in the language of the browser
 * receiving the printer state; the texts live in i18n/<lang>/server.printer.json. The maps hold catalog
 * keys, the functions turn raw report values into texts. Identifiers the browser compares – a spool's
 * `nozzle: 'left' | 'right'`, the `key` of fans and temperatures – are never localized; only the texts
 * shown next to them are.
 */
import { tr } from '../i18n/index.js';
import { trimText } from '../util/text.js';

/**
 * Own-property lookup, so report values like `constructor` never hit the prototype.
 *
 * @param {Record<string|number, string>} map catalog keys by report value
 * @param {string|number} value raw report value
 * @returns {string|undefined} the catalog key, undefined if unknown
 */
const lookup = (map, value) => (Object.hasOwn(map, value) ? map[value] : undefined);

/**
 * Catalog key of each `gcode_state`. RUNNING shares its key with print stage 0, so stage and state show
 * the same text and the browser can leave out a stage that only repeats the state.
 */
export const GCODE_STATE_KEYS = Object.freeze({
  IDLE: 'printer.stateIdle',
  PREPARE: 'printer.statePreparing',
  SLICING: 'printer.stateSlicing',
  RUNNING: 'printer.statePrinting',
  PAUSE: 'printer.statePaused',
  FINISH: 'printer.stateFinished',
  FAILED: 'printer.stateFailed',
  INIT: 'printer.stateStarting',
  OFFLINE: 'printer.stateOffline',
});

/** Catalog keys of the print stages (`stg_cur` / `stage._id`); missing numbers have no known meaning. */
export const STAGE_KEYS = Object.freeze({
  0: 'printer.statePrinting',
  1: 'printer.stageBedLeveling',
  2: 'printer.stagePreheatingBed',
  3: 'printer.stageVibrationCompensation',
  4: 'printer.stageChangingFilament',
  5: 'printer.stagePausedM400',
  6: 'printer.stagePausedFilamentRunout',
  7: 'printer.stageHeatingNozzle',
  8: 'printer.stageCalibratingExtrusion',
  9: 'printer.stageScanningBed',
  10: 'printer.stageInspectingFirstLayer',
  11: 'printer.stageIdentifyingBuildPlate',
  12: 'printer.stageCalibratingMicroLidar',
  13: 'printer.stageHomingToolhead',
  14: 'printer.stageCleaningNozzleTip',
  15: 'printer.stageCheckingExtruderTemperature',
  16: 'printer.stagePausedByUser',
  17: 'printer.stagePausedFrontCover',
  18: 'printer.stageCalibratingMicroLidar',
  19: 'printer.stageCalibratingFlowRate',
  20: 'printer.stagePausedNozzleTemperature',
  21: 'printer.stagePausedBedTemperature',
  22: 'printer.stageUnloadingFilament',
  23: 'printer.stagePausedSkippedStep',
  24: 'printer.stageLoadingFilament',
  25: 'printer.stageCalibratingMotorNoise',
  26: 'printer.stagePausedAmsLost',
  27: 'printer.stagePausedHotendFan',
  28: 'printer.stagePausedChamberTemperature',
  29: 'printer.stageCoolingChamber',
  30: 'printer.stagePausedByGcode',
  31: 'printer.stageMotorNoiseShowoff',
  32: 'printer.stagePausedNozzleClumping',
  33: 'printer.stagePausedCutterError',
  34: 'printer.stagePausedFirstLayerError',
  35: 'printer.stagePausedNozzleClog',
  39: 'printer.stageCalibratingNozzleOffset',
  40: 'printer.stageBedLevelingHot',
  41: 'printer.stageCheckingQuickRelease',
  42: 'printer.stageCheckingDoorAndCover',
  47: 'printer.stageBedLevelingPhase1',
  48: 'printer.stageBedLevelingPhase2',
  49: 'printer.stageHeatingChamber',
  50: 'printer.stageCoolingBed',
  51: 'printer.stagePrintingCalibrationLines',
  52: 'printer.stageCheckingMaterial',
  54: 'printer.stageWaitingForBedTemperature',
  55: 'printer.stageCheckingMaterialPosition',
  64: 'printer.stagePreparingHotend',
  69: 'printer.stageCoolingNozzle',
  76: 'printer.stagePreExtrusion',
  77: 'printer.stagePreparingAms',
});

/** Catalog keys of the speed levels of the `print_speed` command. */
export const SPEED_LEVEL_KEYS = Object.freeze({
  1: 'printer.speedSilent',
  2: 'printer.speedStandard',
  3: 'printer.speedSport',
  4: 'printer.speedLudicrous',
});

/** Catalog keys of the fan names by fan identifier. */
const FAN_KEYS = Object.freeze({
  part: 'printer.fanPartCooling',
  aux: 'printer.fanAux',
  aux2: 'printer.fanAux2',
  chamber: 'printer.fanChamber',
  heatbreak: 'printer.fanHotend',
});

/** Fan names of the X2D as on its screen (left / right aux fan, exhaust fan). */
const X2D_FAN_KEYS = Object.freeze({
  aux: 'printer.fanAuxLeft',
  aux2: 'printer.fanAuxRight',
  chamber: 'printer.fanExhaust',
});

/** Catalog keys of the nozzle types reported as words (`hardened_steel`). */
const NOZZLE_TYPE_KEYS = Object.freeze({
  hardened_steel: 'printer.nozzleHardenedSteel',
  hardened: 'printer.nozzleHardenedSteel',
  stainless_steel: 'printer.nozzleStainlessSteel',
  brass: 'printer.nozzleBrass',
  tungsten_carbide: 'printer.nozzleTungstenCarbide',
});

/** Catalog keys of the material digits of the nozzle codes of newer printers (`HS01` -> `01`). */
const NOZZLE_MATERIAL_KEYS = Object.freeze({
  '00': 'printer.nozzleStainlessSteel',
  '01': 'printer.nozzleHardenedSteel',
  '05': 'printer.nozzleTungstenCarbide',
});

/** Flow letters (2nd letter of a nozzle code) of the high flow nozzles; `U` is the TPU high flow nozzle. */
const HIGH_FLOW_LETTERS = new Set(['H', 'E']);
const TPU_HIGH_FLOW_LETTER = 'U';
/** Product name of the TPU nozzle (the same in every language). */
const TPU_HIGH_FLOW = 'TPU High Flow';

/**
 * Text of a `gcode_state`.
 *
 * @param {string} gcodeState upper-case state of the report, e.g. `RUNNING`
 * @returns {import('../i18n/index.js').I18nText|string} the localized text, an unknown state as reported
 */
export function gcodeStateText(gcodeState) {
  const key = lookup(GCODE_STATE_KEYS, gcodeState);
  return key ? tr(key) : gcodeState;
}

/**
 * Text of a print stage.
 *
 * @param {number} id stage number of the report
 * @returns {import('../i18n/index.js').I18nText} its localized text, "Step 42" for an unknown stage
 */
export function stageText(id) {
  const key = lookup(STAGE_KEYS, id);
  return key ? tr(key) : tr('printer.stageNumber', { number: id });
}

/**
 * Whether `level` is a speed level of the `print_speed` command (1 silent … 4 ludicrous).
 *
 * @param {number} level
 */
export const isSpeedLevel = (level) => Boolean(lookup(SPEED_LEVEL_KEYS, level));

/**
 * Text of a speed level.
 *
 * @param {number} level `spd_lvl` of the report
 * @returns {import('../i18n/index.js').I18nText} its localized name, "Level 7" for an unknown one
 */
export function speedLevelText(level) {
  const key = lookup(SPEED_LEVEL_KEYS, level);
  return key ? tr(key) : tr('printer.speedLevelNumber', { level });
}

/**
 * Name of a fan.
 *
 * @param {'part'|'aux'|'aux2'|'chamber'|'heatbreak'} key fan identifier
 * @param {string|null} model model code; the X2D names its fans differently
 * @returns {import('../i18n/index.js').I18nText}
 */
export function fanLabel(key, model) {
  return tr((model === 'X2D' && lookup(X2D_FAN_KEYS, key)) || FAN_KEYS[key]);
}

/**
 * Name of a nozzle and its temperature sensor.
 *
 * @param {'left'|'right'|null} side side on printers with two nozzles, null for the only nozzle
 * @returns {import('../i18n/index.js').I18nText}
 */
export function nozzleLabel(side) {
  if (side === 'left') {
    return tr('printer.nozzleLeft');
  }
  if (side === 'right') {
    return tr('printer.nozzleRight');
  }
  return tr('printer.nozzle');
}

/**
 * Name of an external spool.
 *
 * @param {'left'|'right'|null} side nozzle the spool feeds on printers with two nozzles, else null
 * @returns {import('../i18n/index.js').I18nText}
 */
export function externalSpoolLabel(side) {
  if (side === 'left') {
    return tr('printer.externalSpoolLeft');
  }
  if (side === 'right') {
    return tr('printer.externalSpoolRight');
  }
  return tr('printer.externalSpool');
}

/**
 * Nozzle type from a word (`hardened_steel`) or the code of newer printers (`HS01`: the 2nd letter H/E
 * means high flow, U the TPU high flow nozzle; the digits name the material).
 *
 * @param {unknown} value `nozzle_type` of the report
 * @returns {import('../i18n/index.js').I18nText|string|null} localized type, an unknown code as reported,
 *   null if empty
 */
export function nozzleTypeName(value) {
  const type = trimText(value, 40);
  if (!type) {
    return null;
  }
  const typeKey = lookup(NOZZLE_TYPE_KEYS, type);
  if (typeKey) {
    return tr(typeKey);
  }
  const code = /^[A-Z]([A-Z])(\d\d)/i.exec(type);
  if (!code) {
    return type;
  }
  const flow = code[1].toUpperCase();
  if (flow === TPU_HIGH_FLOW_LETTER) {
    return TPU_HIGH_FLOW;
  }
  const materialKey = lookup(NOZZLE_MATERIAL_KEYS, code[2]);
  if (!materialKey) {
    return type;
  }
  return HIGH_FLOW_LETTERS.has(flow) ? tr('printer.nozzleHighFlow', { material: tr(materialKey) }) : tr(materialKey);
}
