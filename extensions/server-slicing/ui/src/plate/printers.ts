// The printers the plate can go to, as the host's fleet lists them, and what
// the Print button does for the one chosen.
import {
  activeMaterialOf,
  type Device,
  PRINTER_STATE_LABEL_KEY,
  type PrinterState,
  printerStateOf,
  STATE_PATH,
  textAt,
  toolsOf,
} from '@prusa/connect-ui/domain';

import { START_PRINT_VERB } from '@prusa/connect-ui/data';

import type { STLBed } from '../api';

/** One printer, as the picker draws it. */
export interface PrinterChoice {
  readonly id: string;
  readonly name: string;
  readonly model: string;
  readonly state: PrinterState;
  /** The catalogue key of the state's word. */
  readonly stateKey: string;
  /** How far the print on it is, in whole percent, while one runs. */
  readonly progress: number | undefined;
  /** How long the print on it still takes, while one runs and says. */
  readonly remainingMs: number | undefined;
  /** The material loaded in the tool printing now, such as PETG. */
  readonly material: string | undefined;
  /** The print volume the driver reports, from 0 in X and Y. */
  readonly bed: STLBed | undefined;
  /** The printer takes prints and this person may start one. */
  readonly mayPrint: boolean;
  /**
   * The nozzle of the printer's one tool: its diameter in mm and whether it
   * is a high-flow one, each when the printer says. Undefined for a printer
   * that reports more than one tool, a disabled one too, or no tool 0.
   */
  readonly nozzle: ToolNozzle | undefined;
}

/** What a printer reports about the nozzle of a tool. */
export interface ToolNozzle {
  readonly mm: number | undefined;
  readonly highFlow: boolean | undefined;
}

/** The fleet's rows carry no live telemetry, so material is read from the snapshot. */
const SNAPSHOT_ONLY = { value: (): undefined => undefined };

/** A path of one tool's tree, as `toolsOf` reads it, with the tool's number. */
const TOOL_PATH = /^\/tools\/(0|[1-9]\d*)\//u;

/**
 * The nozzle of a printer of one tool. The tools are counted before the
 * disabled ones are left out, so an XL whose other tools are disabled is
 * still a printer of several tools.
 */
const oneNozzleOf = (device: Device): ToolNozzle | undefined => {
  const reported = new Set(
    Object.keys(device.state).flatMap((path) => {
      const tool = TOOL_PATH.exec(path)?.[1];
      return tool === undefined ? [] : [tool];
    }),
  );
  if (reported.size !== 1 || !reported.has('0')) return undefined;
  const tool = toolsOf(SNAPSHOT_ONLY, device).find((one) => one.index === 0);
  return tool
    ? { mm: tool.features.diameter, highFlow: tool.features.highFlow }
    : undefined;
};

export const printerChoiceOf = (device: Device): PrinterChoice => {
  const state = device.connected
    ? printerStateOf(textAt(device, STATE_PATH) ?? 'UNKNOWN')
    : 'OFFLINE';
  const volume = device.build_volume;
  return {
    id: device.id,
    name: device.name,
    model: device.model,
    state,
    stateKey: PRINTER_STATE_LABEL_KEY[state],
    progress:
      device.job?.running === true
        ? Math.round(device.job.progress)
        : undefined,
    remainingMs:
      device.job?.running === true ? device.job.time_remaining_ms : undefined,
    material: activeMaterialOf(SNAPSHOT_ONLY, device),
    bed:
      volume && volume.x_mm > 0 && volume.y_mm > 0 && volume.z_mm > 0
        ? {
            min_x: 0,
            min_y: 0,
            max_x: volume.x_mm,
            max_y: volume.y_mm,
            height: volume.z_mm,
          }
        : undefined,
    mayPrint:
      (device.capabilities ?? []).includes(START_PRINT_VERB) &&
      (device.verbs ?? []).includes(START_PRINT_VERB),
    nozzle: oneNozzleOf(device),
  };
};

/** The printers, the ones that can print now first, each group by name. */
export const printerChoicesOf = (devices: readonly Device[]): PrinterChoice[] =>
  devices
    .filter((device) => device.retired === undefined)
    .map(printerChoiceOf)
    .sort(
      (a, b) =>
        Number(FREE.has(b.state)) - Number(FREE.has(a.state)) ||
        a.name.localeCompare(b.name),
    );

/** The states a print starts from at once. */
const FREE: ReadonlySet<PrinterState> = new Set(['IDLE', 'READY']);

/**
 * The states a print ended in with the printed part still on the bed. The
 * printer starts the next print from them, so the page first has the person
 * say that the bed is clear.
 */
const OCCUPIED: ReadonlySet<PrinterState> = new Set(['FINISHED', 'STOPPED']);

export const bedOccupied = (printer: PrinterChoice | undefined): boolean =>
  printer !== undefined && OCCUPIED.has(printer.state);

/**
 * The printer the plate opens for while the person has chosen none. A printer
 * whose bed is unknown cannot show whether the parts fit, so one with a bed
 * comes first, then one this person may print on, then one that says its
 * nozzle, which its presets are matched by, and then one that is free now.
 */
export const defaultPrinterOf = (
  printers: readonly PrinterChoice[],
): PrinterChoice | undefined => {
  const rank = (one: PrinterChoice): number =>
    (one.bed ? 8 : 0) +
    (one.mayPrint ? 4 : 0) +
    (one.nozzle?.mm !== undefined ? 2 : 0) +
    (FREE.has(one.state) ? 1 : 0);
  return printers.reduce<PrinterChoice | undefined>(
    (best, one) => (best && rank(best) >= rank(one) ? best : one),
    undefined,
  );
};

/** The states of a printer that is there and will be free later. */
const LATER: ReadonlySet<PrinterState> = new Set([
  'PRINTING',
  'BUSY',
  'PAUSED',
  'MANIPULATING',
  'ATTENTION',
]);

/** Why the Print button cannot run, as a key under `slicer.plate.blocked`. */
export type PrintBlock =
  | 'empty'
  | 'importing'
  | 'reading'
  | 'outside'
  | 'noProfile'
  | 'noSlicer'
  | 'noStorage'
  | 'busy'
  | 'noPrinter'
  | 'offline'
  | 'notAllowed'
  | 'state'
  | QueueBlock;

export type QueueBlock =
  | 'queueChecking'
  | 'queueInstall'
  | 'queueOffline'
  | 'queueApproval'
  | 'queueDenied'
  | 'queuePrinterMissing'
  | 'queuePrinterUnknown'
  | 'queueUnavailable';

export const canRecheckQueue = (block: PrintBlock | undefined): boolean =>
  block === 'queueUnavailable' ||
  block === 'queuePrinterUnknown' ||
  block === 'queueOffline';

/** What the Print button does with this printer: it queues for one at work. */
export const actionFor = (
  printer: PrinterChoice | undefined,
): PrintDecision['action'] =>
  printer && LATER.has(printer.state) ? 'queue' : 'print';

export interface PrintDecision {
  /** Print starts the file now; queue adds it to the printer's queue. */
  readonly action: 'print' | 'queue';
  /** Undefined when the button runs. */
  readonly block: PrintBlock | undefined;
}

export interface PlateReadiness {
  readonly parts: number;
  readonly outside: number;
  readonly profile: boolean;
  readonly slicer: boolean;
  readonly storage: boolean;
  /** Something is being saved, sliced or sent. */
  readonly busy: boolean;
  /** A file is being read onto the plate. */
  readonly importing: boolean;
  /**
   * The person's printer and settings are still being read. Until they are,
   * the printer and the settings drawn are the defaults, so nothing acts on
   * them.
   */
  readonly reading: boolean;
}

/**
 * What the Print button does. A free printer prints the plate now, and so
 * does one that holds a finished or stopped print, once the person says its
 * bed is clear. A printer at work takes the plate into its queue. Neither
 * runs while the plate cannot be sliced.
 *
 * The queue check supplies a reason while the selected printer cannot queue.
 */
export const decidePrint = (
  printer: PrinterChoice | undefined,
  plate: PlateReadiness,
  queueBlock: QueueBlock | undefined,
): PrintDecision => {
  const block = plateBlockOf(plate) ?? printerBlockOf(printer, queueBlock);
  return { action: actionFor(printer), block };
};

/** Why the plate itself cannot be sliced, whatever the printer does. */
export const plateBlockOf = (plate: PlateReadiness): PrintBlock | undefined => {
  if (plate.busy) return 'busy';
  if (plate.importing) return 'importing';
  if (plate.parts === 0) return 'empty';
  if (plate.reading) return 'reading';
  // The presets come from the slicer, so without one there is none to choose.
  if (!plate.slicer) return 'noSlicer';
  if (!plate.profile) return 'noProfile';
  if (plate.outside > 0) return 'outside';
  if (!plate.storage) return 'noStorage';
  return undefined;
};

/** Why the printer cannot take the plate now, whatever the plate is. */
export const printerBlockOf = (
  printer: PrinterChoice | undefined,
  queueBlock: QueueBlock | undefined,
): PrintBlock | undefined => {
  if (!printer) return 'noPrinter';
  if (printer.state === 'OFFLINE') return 'offline';
  if (!printer.mayPrint) return 'notAllowed';
  if (FREE.has(printer.state) || OCCUPIED.has(printer.state)) return undefined;
  if (LATER.has(printer.state)) return queueBlock;
  return 'state';
};
