// What a person picks for each printer: the presets the plate is sliced
// with, the settings changed over them, and the storage. The page keeps them
// for each printer. The bounds of the five Simple settings are the module's
// own, which `internal/settings/print.go` holds on the server too.
import type { components } from 'server-slicing-client';

import { checkedValues, simpleValues, type Values } from './presets';

export type PrintSettings = components['schemas']['PrintSettings'];
export type ProfileSettings = components['schemas']['ProfileSettings'];
export type Supports = NonNullable<PrintSettings['supports']>;

/**
 * The layer heights the Simple mode offers for each nozzle, in mm. The
 * highest is the one Prusa's own presets of that nozzle use, which is under
 * the 75 % of the nozzle that PrusaSlicer takes as the limit.
 */
const LAYER_HEIGHTS_MM: readonly (readonly [number, readonly number[]])[] = [
  [0.25, [0.05, 0.07, 0.12, 0.15]],
  [0.3, [0.08, 0.12, 0.16, 0.2]],
  [0.4, [0.1, 0.15, 0.2, 0.28]],
  [0.5, [0.15, 0.2, 0.25, 0.3]],
  [0.6, [0.15, 0.2, 0.3, 0.4]],
  [0.8, [0.2, 0.3, 0.4, 0.55]],
];

/** The layer heights for a nozzle: the ones of the nearest size, or 0.4 mm's. */
export const layerHeightsFor = (nozzleMM = 0.4): readonly number[] =>
  LAYER_HEIGHTS_MM.reduce((best, one) =>
    Math.abs(one[0] - nozzleMM) < Math.abs(best[0] - nozzleMM) ? one : best,
  )[1];

export const SUPPORTS: readonly Supports[] = [
  'off',
  'build_plate',
  'everywhere',
];
/** The brim the switch turns on, when the profile prints none of its own. */
export const BRIM_MM = 5;

const LAYER_MM = { low: 0.05, high: 0.6 };
const WALLS = { low: 1, high: 20 };
const BRIM_LIMIT_MM = 50;

/**
 * What one printer remembers: the storage, the printer preset chosen by hand,
 * the print and filament presets, and the settings changed over them.
 */
export interface PlateChoices {
  readonly storage?: string | undefined;
  /** A printer preset chosen by hand. Without one the page maps the printer. */
  readonly printer?: string | undefined;
  readonly print?: string | undefined;
  readonly filament?: string | undefined;
  /** The settings changed for this printer over its presets. */
  readonly changes: Values;
}

const within = (value: unknown, low: number, high: number): value is number =>
  typeof value === 'number' &&
  Number.isFinite(value) &&
  value >= low &&
  value <= high;

const whole = (value: unknown, low: number, high: number): value is number =>
  within(value, low, high) && Number.isInteger(value);

/** One field of a value read back from the store. `in` narrows a literal key only, hence the cast. */
const fieldOf = (value: unknown, key: string): unknown =>
  typeof value === 'object' && value !== null && key in value
    ? (value as Record<string, unknown>)[key]
    : undefined;

/** The settings with every value the server would refuse left out. */
export const checkedSettings = (value: unknown): PrintSettings => {
  const out: PrintSettings = {};
  const layer = fieldOf(value, 'layer_height_mm');
  if (within(layer, LAYER_MM.low, LAYER_MM.high)) out.layer_height_mm = layer;
  const infill = fieldOf(value, 'infill_percent');
  if (whole(infill, 0, 100)) out.infill_percent = infill;
  const walls = fieldOf(value, 'walls');
  if (whole(walls, WALLS.low, WALLS.high)) out.walls = walls;
  const supports = fieldOf(value, 'supports');
  const known = SUPPORTS.find((one) => one === supports);
  if (known) out.supports = known;
  const brim = fieldOf(value, 'brim_width_mm');
  if (within(brim, 0, BRIM_LIMIT_MM)) out.brim_width_mm = brim;
  return out;
};

/**
 * The choices a stored text names. Anything unreadable is the empty choice.
 *
 * Choices kept before presets name a saved profile and its five settings.
 * The profile is the same three presets now, `profile:<name>`, and the
 * settings are the same changes, so nothing kept is lost.
 */
export const readChoices = (text: string | null | undefined): PlateChoices => {
  if (!text) return { changes: {} };
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return { changes: {} };
  }
  const name = (key: string): string | undefined => {
    const field = fieldOf(value, key);
    return typeof field === 'string' && field !== '' ? field : undefined;
  };
  const profile = name('profile');
  const kept = fieldOf(value, 'changes');
  if (kept === undefined && fieldOf(value, 'settings') !== undefined) {
    const preset = profile === undefined ? undefined : `profile:${profile}`;
    return {
      storage: name('storage'),
      printer: preset,
      print: preset,
      filament: preset,
      changes: simpleValues(checkedSettings(fieldOf(value, 'settings'))),
    };
  }
  return {
    storage: name('storage'),
    printer: name('printer'),
    print: name('print'),
    filament: name('filament'),
    changes: checkedValues(kept),
  };
};

export const writeChoices = (choices: PlateChoices): string =>
  JSON.stringify({
    storage: choices.storage,
    printer: choices.printer,
    print: choices.print,
    filament: choices.filament,
    changes: checkedValues(choices.changes),
  });

/**
 * What one person's edit changed, as a change to make on any choices: each
 * field that differs between `before` and `after` takes its value from
 * `after`, and every other field keeps the value it has. So an edit made
 * before the stored choices were read changes only what it touched.
 */
export const changeOf =
  (before: PlateChoices, after: PlateChoices) =>
  (base: PlateChoices): PlateChoices => {
    const was = before.changes;
    const now = after.changes;
    const touched = new Set(
      [...Object.keys(was), ...Object.keys(now)].filter(
        (key) => was[key] !== now[key],
      ),
    );
    // A setting given back to the preset is gone from the changes.
    const changes: Record<string, string> = Object.fromEntries([
      ...Object.entries(base.changes).filter(([key]) => !touched.has(key)),
      ...Object.entries(now).filter(([key]) => touched.has(key)),
    ]);
    const field = <K extends 'storage' | 'printer' | 'print' | 'filament'>(
      key: K,
    ): PlateChoices[K] => (before[key] === after[key] ? base[key] : after[key]);
    return {
      storage: field('storage'),
      printer: field('printer'),
      print: field('print'),
      filament: field('filament'),
      changes,
    };
  };

/**
 * The name one printer's choices are kept under. The id may hold any
 * character: `storeKey` in remembered.svelte.ts encodes the whole name into a
 * key the store accepts. No printer is a name of its own, so a printer whose id
 * is `none` keeps its own choices.
 */
export const choicesKey = (printer: string | undefined): string =>
  printer === undefined ? 'plate.choices' : `plate.choices.${printer}`;

/** The name the printer chosen last is kept under. */
export const PRINTER_KEY = 'plate.printer';
