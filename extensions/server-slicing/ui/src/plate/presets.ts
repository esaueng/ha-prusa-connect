// What the plate is sliced with: a printer, a print and a filament preset,
// a person's own presets over them, and the settings changed for this plate.
// The values are PrusaSlicer's config text, such as `15%` or `1`, by key.
import type {
  CompatiblePresets,
  FilamentPreset,
  PresetSelection,
  PrinterPreset,
  PrintPreset,
} from '../api';
import { SETTINGS } from '../settings/catalog';
import type { SettingSection } from '../settings/types';
import type { PrinterChoice } from './printers';
import type { PrintSettings, Supports } from './print-settings';

/** Settings by PrusaSlicer key, each as PrusaSlicer's config text. */
export type Values = Readonly<Record<string, string>>;

/** The longest value the server takes for one setting. */
const MAX_VALUE = 128;

/** The values whose key is a setting a job may change, and nothing else. */
export const checkedValues = (value: unknown): Record<string, string> => {
  const out: Record<string, string> = {};
  if (typeof value !== 'object' || value === null) return out;
  for (const [key, text] of Object.entries(value)) {
    if (
      Object.hasOwn(SETTINGS, key) &&
      typeof text === 'string' &&
      text.length <= MAX_VALUE
    )
      out[key] = text;
  }
  return out;
};

/** The values of one section of the catalog. */
export const sectionOf = (
  values: Values,
  section: SettingSection,
): Record<string, string> =>
  Object.fromEntries(
    Object.entries(values).filter(
      ([key]) => SETTINGS[key]?.section === section,
    ),
  );

const normal = (model: string): string =>
  model.toUpperCase().replace(/[^A-Z0-9]/gu, '');

const nearly = (a: number, b: number): boolean => Math.abs(a - b) < 0.001;

/**
 * The printer preset of a printer of the fleet, when one is certain: a vendor
 * preset of its model, `XL` matching `XLIS` and `XL5IS`, with as many
 * extruders as the printer reports tools, and the nozzle of each tool on the
 * extruder of the same number. A printer that does not report the diameter
 * of every tool's nozzle is not matched. Where several presets remain that
 * differ in more than the input shaper, nothing is certain and the person
 * chooses. Between a model and its input-shaper model the input-shaper one is
 * taken, as current firmware runs it.
 */
export const autoPrinterPreset = (
  printer: PrinterChoice | undefined,
  presets: readonly PrinterPreset[],
): string | undefined => {
  if (!printer) return undefined;
  const model = normal(printer.model);
  const nozzles = printer.nozzles;
  if (
    model === '' ||
    nozzles.length === 0 ||
    nozzles.some((one) => one.mm === undefined)
  )
    return undefined;
  // XL2IS is an XL of two tools. MK35 is another printer than an MK3.
  const family = new RegExp(`^${model}(\\d+IS|IS)?$`, 'u');
  const fits = presets.filter(
    (one) =>
      one.source === 'vendor' &&
      one.model !== undefined &&
      family.test(normal(one.model)) &&
      one.extruders === nozzles.length &&
      nozzles.every((tool, at) => {
        const mm = one.nozzles_mm[at];
        return (
          mm !== undefined &&
          tool.mm !== undefined &&
          nearly(mm, tool.mm) &&
          (tool.highFlow === undefined ||
            (one.high_flows[at] ?? false) === tool.highFlow)
        );
      }),
  );
  // What tells the remaining presets apart besides the input shaper.
  const hardware = new Set(
    fits.map((one) =>
      JSON.stringify([
        one.nozzles_mm,
        one.high_flows,
        normal(one.model ?? '').replace(/IS$/u, ''),
      ]),
    ),
  );
  if (hardware.size !== 1) return undefined;
  return (fits.find((one) => normal(one.model ?? '').endsWith('IS')) ?? fits[0])
    ?.id;
};

/** A person's own print or filament preset: a base preset and values over it. */
export interface UserPreset {
  readonly id: string;
  readonly kind: SettingSection;
  readonly name: string;
  /** The id of the vendor or saved preset it is made over. */
  readonly base: string;
  readonly values: Values;
}

/** The prefix of a person's own preset's id, as the pickers name it. */
export const USER_PREFIX = 'user:';

/** One choice of a print or filament picker. */
export interface PresetChoice {
  readonly id: string;
  readonly name: string;
  /** The vendor or saved preset this choice slices with. */
  readonly base: string;
  readonly source: 'vendor' | 'profile' | 'user';
  /** A second line: the material of a filament, or the layer of a print. */
  readonly detail?: string | undefined;
}

const fromServer = (
  preset: PrintPreset | FilamentPreset,
  detail: string | undefined,
): PresetChoice => ({
  id: preset.id,
  name: preset.alias ?? preset.name,
  base: preset.id,
  source: preset.source,
  detail,
});

/** The print presets that fit the printer, with the person's own over them. */
export const printChoices = (
  fits: CompatiblePresets | undefined,
  own: readonly UserPreset[],
): PresetChoice[] => {
  if (!fits) return [];
  const bases = new Set(fits.prints.map((one) => one.id));
  return [
    ...own
      .filter((one) => one.kind === 'print' && bases.has(one.base))
      .map((one): PresetChoice => ({
        id: USER_PREFIX + one.id,
        name: one.name,
        base: one.base,
        source: 'user',
      })),
    ...fits.prints.map((one) => fromServer(one, undefined)),
  ];
};

/**
 * The filament presets that fit the printer and the print, with the person's
 * own over them.
 */
export const filamentChoices = (
  fits: CompatiblePresets | undefined,
  print: string | undefined,
  own: readonly UserPreset[],
): PresetChoice[] => {
  if (!fits) return [];
  const fitting = fits.filaments.filter(
    (one) => print === undefined || !(one.not_with ?? []).includes(print),
  );
  const bases = new Set(fitting.map((one) => one.id));
  return [
    ...own
      .filter((one) => one.kind === 'filament' && bases.has(one.base))
      .map((one): PresetChoice => ({
        id: USER_PREFIX + one.id,
        name: one.name,
        base: one.base,
        source: 'user',
      })),
    ...fitting.map((one) => fromServer(one, one.type)),
  ];
};

/** The vendor or saved preset a choice slices with, by its id. */
export const baseOf = (
  id: string | undefined,
  choices: readonly PresetChoice[],
): string | undefined => choices.find((one) => one.id === id)?.base;

/** What the job slices with, when every preset is known. */
export const selectionOf = (
  printer: string | undefined,
  print: string | undefined,
  filament: string | undefined,
): PresetSelection | undefined =>
  printer && print && filament ? { printer, print, filament } : undefined;

/**
 * The values each setting has: the vendor's or saved preset's, then the
 * person's own preset's, then this plate's changes.
 */
export const effectiveValues = (
  base: Values,
  own: Values,
  changed: Values,
): Values => ({ ...base, ...own, ...changed });

/**
 * The changes after one setting is set. A value the preset holds already is
 * no change, so setting it back removes it.
 */
export const withChange = (
  changed: Values,
  preset: Values,
  key: string,
  value: string | undefined,
): Record<string, string> => {
  const rest = Object.fromEntries(
    Object.entries(changed).filter(([one]) => one !== key),
  );
  return value === undefined || preset[key] === value
    ? rest
    : { ...rest, [key]: value };
};

/** The keys whose value differs from the preset's. */
export const modifiedKeys = (changed: Values, preset: Values): Set<string> =>
  new Set(Object.keys(changed).filter((key) => changed[key] !== preset[key]));

const number = (text: string | undefined): number | undefined => {
  if (text === undefined) return undefined;
  const value = Number.parseFloat(text);
  return Number.isFinite(value) ? value : undefined;
};

/** The five settings of the Simple mode, read from the values. */
export const simpleOf = (values: Values): PrintSettings => {
  const out: PrintSettings = {};
  const layer = number(values.layer_height);
  if (layer !== undefined) out.layer_height_mm = layer;
  const infill = number(values.fill_density);
  if (infill !== undefined) out.infill_percent = Math.round(infill);
  const walls = number(values.perimeters);
  if (walls !== undefined) out.walls = Math.round(walls);
  if (values.support_material === '0') out.supports = 'off';
  else if (values.support_material === '1')
    out.supports =
      values.support_material_buildplate_only === '1'
        ? 'build_plate'
        : 'everywhere';
  const brim = number(values.brim_width);
  if (values.brim_type === 'no_brim') out.brim_width_mm = 0;
  else if (brim !== undefined) out.brim_width_mm = brim;
  return out;
};

const SUPPORT_VALUES: Record<Supports, Values> = {
  off: { support_material: '0', support_material_buildplate_only: '0' },
  build_plate: {
    support_material: '1',
    support_material_auto: '1',
    support_material_buildplate_only: '1',
  },
  everywhere: {
    support_material: '1',
    support_material_auto: '1',
    support_material_buildplate_only: '0',
  },
};

/** The settings one change of the Simple mode writes. */
export const simpleValues = (settings: PrintSettings): Values => {
  const out: Record<string, string> = {};
  if (settings.layer_height_mm !== undefined)
    out.layer_height = String(settings.layer_height_mm);
  if (settings.infill_percent !== undefined)
    out.fill_density = `${String(settings.infill_percent)}%`;
  if (settings.walls !== undefined) out.perimeters = String(settings.walls);
  if (settings.supports !== undefined)
    Object.assign(out, SUPPORT_VALUES[settings.supports]);
  if (settings.brim_width_mm !== undefined) {
    out.brim_width = String(settings.brim_width_mm);
    // PrusaSlicer reads no width while brim_type is no_brim.
    out.brim_type = settings.brim_width_mm > 0 ? 'outer_only' : 'no_brim';
  }
  return out;
};
