/**
 * Simulated Bambu Lab printer of the demo mode: a P1S with one AMS. Its state is built as a report and
 * normalised like a real one, so the browser sees exactly what a real printer would produce. The
 * DemoPrinterSource (octoprint/demo.js) drives the simulation; file and spool names are sample data.
 */
import { defaultWebcam } from '../octoprint/webcam.js';
import { normalizeBambu } from './state.js';

/** Layers of the simulated print. */
const LAYERS = 250;
/** Speed in percent per speed level, as the printer reports it in `spd_mag`. */
const SPEED_PERCENT = { 1: 50, 2: 100, 3: 124, 4: 166 };
/** Print stages of the first minutes (seconds since the start -> stage), then stage 0 (printing). */
const START_STAGES = [
  [60, 2], // preheating the bed
  [90, 7], // heating the nozzle
  [150, 1], // bed levelling
];
const FIRMWARE = '01.08.00.00';

/**
 * Print stage after `done` seconds of the print.
 *
 * @param {boolean} printing whether a print is running
 * @param {number} done seconds since the start of the print
 * @returns {number} stage number (0 = printing)
 */
const stageAt = (printing, done) => (printing ? (START_STAGES.find(([until]) => done < until)?.[1] ?? 0) : 0);

/**
 * State of the simulated printer.
 *
 * @param {{printing: boolean, done: number, total: number, temps: {tool0: number[], bed: number[]},
 *   settings: {light: boolean, speed: number}, name: string}} sim seconds printed of `total`, nozzle and
 *   bed as `[actual, target]`, light and speed set by commands, display name
 * @returns {object} normalised state plus `meta` (like BambuSource#read)
 */
export function demoBambu({ printing, done, total, temps, settings, name }) {
  const completion = Math.round((done / total) * 100);
  const stage = stageAt(printing, done);
  const report = {
    gcode_state: printing ? 'RUNNING' : 'FINISH',
    subtask_name: 'Benchy_PLA_0.2mm',
    gcode_file: '/data/Metadata/plate_1.gcode',
    print_type: 'local',
    mc_percent: completion,
    mc_remaining_time: Math.round((total - done) / 60),
    layer_num: Math.round((LAYERS * done) / total),
    total_layer_num: LAYERS,
    stg_cur: stage,
    nozzle_temper: temps.tool0[0],
    nozzle_target_temper: temps.tool0[1],
    bed_temper: temps.bed[0],
    bed_target_temper: temps.bed[1],
    cooling_fan_speed: printing && stage === 0 ? '15' : '0',
    big_fan1_speed: printing ? '10' : '0',
    big_fan2_speed: printing ? '6' : '0',
    heatbreak_fan_speed: printing ? '15' : '0',
    spd_lvl: settings.speed,
    spd_mag: SPEED_PERCENT[settings.speed],
    lights_report: [{ node: 'chamber_light', mode: settings.light ? 'on' : 'off' }],
    wifi_signal: '-52dBm',
    nozzle_diameter: '0.4',
    nozzle_type: 'stainless_steel',
    sdcard: true,
    ipcam: { timelapse: 'disable' },
    hms: [],
    ams: {
      tray_now: printing ? '1' : '255',
      ams: [
        {
          id: '0',
          humidity: '4',
          humidity_raw: '23',
          temp: '26.4',
          tray: [
            { id: '0', tray_type: 'PLA', tray_sub_brands: 'PLA Basic', tray_color: 'FFFFFFFF', remain: 82 },
            { id: '1', tray_type: 'PLA', tray_sub_brands: 'PLA Matte', tray_color: 'F98C36FF', remain: Math.round(64 - completion / 10) },
            { id: '2', tray_type: 'PETG', tray_sub_brands: 'PETG HF', tray_color: '164B35FF', remain: 35 },
            { id: '3' },
          ],
        },
      ],
    },
  };
  const status = normalizeBambu(report, {
    model: 'P1S',
    firmware: FIRMWARE,
    printTime: Math.round(done),
    camera: 'jpeg',
    serial: '01P00A000000000',
  });
  return { ...status, meta: { version: `Firmware ${FIRMWARE} (Demo)`, user: null, name, webcam: defaultWebcam() } };
}
