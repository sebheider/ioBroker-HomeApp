/**
 * Simulated printer of the demo mode.
 *
 * {@link DemoPrinterSource} plays an endless cycle – 40 minutes printing, 5 minutes idle – with heating and
 * cooling curves and a drawn webcam picture. It offers the source interface of the PrinterService
 * (service.js): `read`, `temps`, `snapshot`, `openStream`, `command` and `close`. It plays either an
 * OctoPrint printer or – with `bambu` – a Bambu Lab printer whose state is built by bambu/demo.js and whose
 * light and speed commands work. File and printer names are sample data; labels are localized texts.
 */
import { demoBambu, isSpeedLevel } from '../bambu.js';
import { LocalizedError, getServerLocale, intlTag, tr } from '../i18n/index.js';
import { round1 } from '../util/number.js';
import { defaultWebcam } from './webcam.js';

/** Name of the simulated OctoPrint printer. */
export const DEMO_NAME = 'Prusa MK4 (Demo)';
/** Name of the simulated Bambu Lab printer. */
export const DEMO_BAMBU_NAME = 'Bambu Lab P1S (Demo)';

const MINUTE_MS = 60000;
/** Duration of the simulated print and of the pause after it. */
const DEMO_PRINT_MS = 40 * MINUTE_MS;
const DEMO_IDLE_MS = 5 * MINUTE_MS;
/** The demo starts in the middle of a print. */
const DEMO_START_OFFSET_MS = 12 * MINUTE_MS;
const DEMO_FILE = 'Benchy_0.2mm_PLA_MK4_40m.gcode';

/** Temperatures (°C) and heating / cooling times of the simulation. */
const AMBIENT = 25;
const NOZZLE_TARGET = 215;
const BED_TARGET = 60;
const NOZZLE_HEAT_MS = 90000;
const BED_HEAT_MS = 60000;
/** Time constants of the exponential cooling after the print. */
const NOZZLE_COOL_MS = 90000;
const BED_COOL_MS = 240000;
/** Span and resolution of the simulated temperature history. */
const HISTORY_MS = 30 * MINUTE_MS;
const HISTORY_STEP_MS = 10000;

/** Commands of a running print, which the demo refuses. */
const PRINT_ACTIONS = ['pause', 'resume', 'stop'];

/**
 * Picture of the simulated webcam: a print bed with a boat that grows with the progress.
 *
 * @param {number} completion progress of the print in percent
 * @param {boolean} printing whether the print runs (moves the print head)
 * @param {number} now current time in ms (print head position, clock)
 * @returns {string} SVG document
 */
function demoWebcamSvg(completion, printing, now) {
  const h = Math.round(130 * (completion / 100));
  const top = 282 - h;
  const x = printing ? 320 + Math.sin(now / 650) * 58 : 450;
  const nozzleY = printing ? top - 30 : 90;
  // a picture has no receiver language: the clock follows the server language
  const time = new Date(now).toLocaleTimeString(intlTag(getServerLocale()));
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 640 360">
<defs>
<linearGradient id="bg" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#1d2433"/><stop offset="1" stop-color="#0b0f17"/></linearGradient>
<linearGradient id="pla" x1="0" y1="0" x2="1" y2="0"><stop offset="0" stop-color="#c2410c"/><stop offset=".5" stop-color="#fb923c"/><stop offset="1" stop-color="#c2410c"/></linearGradient>
<pattern id="layers" width="8" height="3" patternUnits="userSpaceOnUse"><rect width="8" height="1" fill="rgba(0,0,0,.18)"/></pattern>
<clipPath id="grow"><rect x="0" y="${top}" width="640" height="${h + 1}"/></clipPath>
</defs>
<rect width="640" height="360" fill="url(#bg)"/>
<rect x="40" y="40" width="10" height="280" fill="#2b3446"/><rect x="590" y="40" width="10" height="280" fill="#2b3446"/>
<rect x="40" y="${nozzleY - 26}" width="560" height="12" rx="3" fill="#3a4458"/>
<path d="M120 282 L520 282 L590 330 L50 330Z" fill="#1f2937" stroke="#4b5563"/>
<path d="M120 282 L520 282 L540 296 L100 296Z" fill="#374151"/>
<g clip-path="url(#grow)">
<path d="M245 282 L395 282 L410 238 L372 226 L362 170 L318 170 L310 226 L232 238Z" fill="url(#pla)"/>
<path d="M245 282 L395 282 L410 238 L372 226 L362 170 L318 170 L310 226 L232 238Z" fill="url(#layers)"/>
</g>
<g><rect x="${x - 26}" y="${nozzleY - 40}" width="52" height="34" rx="5" fill="#f97316"/><rect x="${x - 26}" y="${nozzleY - 40}" width="52" height="8" rx="3" fill="#111827"/>
<path d="M${x - 8} ${nozzleY - 6} L${x + 8} ${nozzleY - 6} L${x + 2} ${nozzleY + 6} L${x - 2} ${nozzleY + 6}Z" fill="#d1d5db"/></g>
<text x="20" y="344" fill="#fff" font-family="monospace" font-size="18" opacity=".75">${time}</text>
<text x="620" y="344" text-anchor="end" fill="#fff" font-family="monospace" font-size="18" opacity=".6">DEMO</text>
</svg>`;
}

/** Simulated printer for the demo mode (see the module comment). */
export class DemoPrinterSource {
  /**
   * @param {number} [now] start of the simulation
   * @param {{bambu?: boolean}} [opts] `bambu`: play a Bambu Lab printer (AMS, fans, light and speed)
   */
  constructor(now = Date.now(), { bambu = false } = {}) {
    this.start = now - DEMO_START_OFFSET_MS;
    /** Light and speed level set by commands (Bambu Lab only). */
    this.bambu = bambu ? { light: true, speed: 2 } : null;
  }

  /**
   * Phase of the endless cycle at `now`: printing or idle, `t` = ms since the phase began.
   *
   * @param {number} now current time in ms
   * @returns {{printing: boolean, t: number}} the phase
   */
  phase(now) {
    const cycle = DEMO_PRINT_MS + DEMO_IDLE_MS;
    const t = (((now - this.start) % cycle) + cycle) % cycle;
    return t < DEMO_PRINT_MS ? { printing: true, t } : { printing: false, t: t - DEMO_PRINT_MS };
  }

  /**
   * Nozzle and bed at `now` as `[actual, target]`: heating up at the start, cooling down afterwards.
   *
   * @param {number} now current time in ms
   * @returns {{tool0: number[], bed: number[]}} temperatures in °C
   */
  tempsAt(now) {
    const p = this.phase(now);
    if (p.printing) {
      const wobble = Math.sin(now / 9000) * 0.6;
      const nozzle = p.t < NOZZLE_HEAT_MS ? AMBIENT + (NOZZLE_TARGET - AMBIENT) * (p.t / NOZZLE_HEAT_MS) : NOZZLE_TARGET + wobble;
      const bed = p.t < BED_HEAT_MS ? AMBIENT + (BED_TARGET - AMBIENT) * (p.t / BED_HEAT_MS) : BED_TARGET + wobble / 3;
      return { tool0: [nozzle, NOZZLE_TARGET], bed: [bed, BED_TARGET] };
    }
    return {
      tool0: [AMBIENT + (NOZZLE_TARGET - AMBIENT) * Math.exp(-p.t / NOZZLE_COOL_MS), 0],
      bed: [AMBIENT + (BED_TARGET - AMBIENT) * Math.exp(-p.t / BED_COOL_MS), 0],
    };
  }

  /**
   * Printer state at `now` (the shape of OctoPrintSource#read, or of BambuSource#read with `bambu`).
   *
   * @param {number} [now]
   */
  async read(now = Date.now()) {
    const p = this.phase(now);
    const t = this.tempsAt(now);
    const total = DEMO_PRINT_MS / 1000;
    const done = p.printing ? p.t / 1000 : total;
    if (this.bambu) {
      return demoBambu({ printing: p.printing, done, total, temps: t, settings: this.bambu, name: DEMO_BAMBU_NAME });
    }
    return {
      // OctoPrint's own state texts are English
      state: p.printing ? 'printing' : 'idle',
      stateText: p.printing ? 'Printing' : 'Operational',
      printerError: null,
      job: { file: DEMO_FILE, path: DEMO_FILE, origin: 'local', size: 2481337, user: 'demo', estimatedPrintTime: total, filament: 3812 },
      progress: {
        completion: Math.round((done / total) * 1000) / 10,
        printTime: Math.round(done),
        printTimeLeft: Math.round(total - done),
        printTimeLeftOrigin: 'estimate',
      },
      temps: [
        { key: 'tool0', label: tr('printer.nozzle'), actual: round1(t.tool0[0]), target: t.tool0[1] },
        { key: 'bed', label: tr('printer.bed'), actual: round1(t.bed[0]), target: t.bed[1] },
      ],
      meta: { version: 'OctoPrint (Demo)', user: 'demo', name: DEMO_NAME, webcam: defaultWebcam() },
    };
  }

  /**
   * Temperature curves of the last 30 minutes in steps of 10 seconds (shape of OctoPrintSource#temps).
   *
   * @param {number} [now] current time in ms (default: `Date.now()`)
   */
  async temps(now = Date.now()) {
    const out = {
      tool0: { label: tr('printer.nozzle'), actual: [], target: [] },
      bed: { label: tr('printer.bed'), actual: [], target: [] },
    };
    for (let ts = now - HISTORY_MS; ts <= now; ts += HISTORY_STEP_MS) {
      const values = this.tempsAt(ts);
      for (const key of ['tool0', 'bed']) {
        out[key].actual.push([ts, round1(values[key][0])]);
        out[key].target.push([ts, values[key][1]]);
      }
    }
    return out;
  }

  /**
   * The drawn webcam picture (SVG).
   *
   * @param {number} [now] current time in ms (default: `Date.now()`)
   */
  async snapshot(now = Date.now()) {
    const p = this.phase(now);
    const completion = p.printing ? (p.t / DEMO_PRINT_MS) * 100 : 100;
    return { body: Buffer.from(demoWebcamSvg(completion, p.printing, now)), type: 'image/svg+xml' };
  }

  /**
   * The demo has no camera stream.
   *
   * @throws {LocalizedError} always (status 404)
   */
  async openStream() {
    throw new LocalizedError('cameras.noLiveStreamInDemo', {}, { status: 404 });
  }

  /**
   * Light and speed are simulated; a demo print cannot be paused or stopped.
   *
   * @param {string} action `light` ({ on }) or `speed` ({ level })
   * @param {{on?: boolean, level?: number}} [params]
   * @throws {LocalizedError} for the OctoPrint demo, print commands and unknown commands (status 400)
   */
  async command(action, params = {}) {
    if (!this.bambu) {
      throw new LocalizedError('printer.controlsOnlyBambu');
    }
    if (action === 'light') {
      this.bambu.light = Boolean(params.on);
    } else if (action === 'speed' && isSpeedLevel(Number(params.level))) {
      this.bambu.speed = Number(params.level);
    } else if (PRINT_ACTIONS.includes(action)) {
      throw new LocalizedError('printer.notPossibleInDemo');
    } else {
      throw new LocalizedError('printer.unknownCommand', {}, { status: 400 });
    }
  }

  /** Nothing to release: the simulation holds no connections or timers. */
  close() {}
}
