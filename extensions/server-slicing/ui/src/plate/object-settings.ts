// The settings a person may give one object or one modifier on the plate,
// over the profile the plate slices with. Each one writes PrusaSlicer's own
// keys and values, which the server checks against PrusaSlicer's definitions
// (`internal/options`), so a value the page writes here is one it accepts.
import type { ProfileSettings } from './print-settings';
import type { Settings } from './part';

/** The infill patterns offered, by PrusaSlicer's names. */
export const PATTERNS = [
  'rectilinear',
  'grid',
  'triangles',
  'cubic',
  'gyroid',
  'honeycomb',
  'adaptivecubic',
  'lightning',
] as const;

/** Where an object may print support. */
export const SUPPORT_CHOICES = ['off', 'everywhere', 'enforcers'] as const;
export type SupportChoice = (typeof SUPPORT_CHOICES)[number];

export type SettingId =
  | 'layerHeight'
  | 'infill'
  | 'pattern'
  | 'walls'
  | 'topLayers'
  | 'bottomLayers'
  | 'supports'
  | 'brim';

export type SettingInput =
  | {
      readonly kind: 'number';
      readonly min: number;
      readonly max: number;
      readonly step: number;
      readonly unit: 'mm' | '%' | '';
    }
  | { readonly kind: 'choice'; readonly values: readonly string[] };

export interface SettingDefinition {
  readonly id: SettingId;
  /** A modifier may change it too. An object always may. */
  readonly modifier: boolean;
  /** The PrusaSlicer keys it writes. */
  readonly keys: readonly string[];
  readonly input: SettingInput;
  /** The value the settings hold, or undefined when they do not set it. */
  read(settings: Settings): number | string | undefined;
  /** The keys and values that set `value`. */
  write(value: number | string): Settings;
  /** The value it starts at when it is added: the profile's, where known. */
  initial(profile: ProfileSettings | undefined): number | string;
}

const decimal = (text: string | undefined): number | undefined => {
  if (text === undefined || !/^-?(?:\d+\.?\d*|\.\d+)$/u.test(text.trim()))
    return undefined;
  return Number(text);
};

const numberSetting = (
  id: SettingId,
  key: string,
  modifier: boolean,
  input: Extract<SettingInput, { kind: 'number' }>,
  initial: (profile: ProfileSettings | undefined) => number,
): SettingDefinition => ({
  id,
  modifier,
  keys: [key],
  input,
  read: (settings) => {
    const value = decimal(settings[key]?.replace(/%$/u, ''));
    return value !== undefined && value >= input.min && value <= input.max
      ? value
      : undefined;
  },
  write: (value) => ({
    [key]: `${String(value)}${input.unit === '%' ? '%' : ''}`,
  }),
  initial,
});

const supportsOf = (settings: Settings): SupportChoice | undefined => {
  if (settings.support_material === '0') return 'off';
  if (settings.support_material !== '1') return undefined;
  return settings.support_material_auto === '0' ? 'enforcers' : 'everywhere';
};

/** The settings offered, in the order the page lists them. */
export const SETTINGS: readonly SettingDefinition[] = [
  numberSetting(
    'layerHeight',
    'layer_height',
    false,
    { kind: 'number', min: 0.05, max: 0.6, step: 0.01, unit: 'mm' },
    (profile) => profile?.layer_height_mm ?? 0.2,
  ),
  numberSetting(
    'infill',
    'fill_density',
    true,
    { kind: 'number', min: 0, max: 100, step: 1, unit: '%' },
    (profile) => profile?.infill_percent ?? 15,
  ),
  {
    id: 'pattern',
    modifier: true,
    keys: ['fill_pattern'],
    input: { kind: 'choice', values: PATTERNS },
    read: (settings) =>
      PATTERNS.find((pattern) => pattern === settings.fill_pattern),
    write: (value) => ({ fill_pattern: String(value) }),
    initial: () => 'gyroid',
  },
  numberSetting(
    'walls',
    'perimeters',
    true,
    { kind: 'number', min: 1, max: 20, step: 1, unit: '' },
    (profile) => profile?.walls ?? 2,
  ),
  numberSetting(
    'topLayers',
    'top_solid_layers',
    true,
    { kind: 'number', min: 0, max: 50, step: 1, unit: '' },
    () => 5,
  ),
  numberSetting(
    'bottomLayers',
    'bottom_solid_layers',
    true,
    { kind: 'number', min: 0, max: 50, step: 1, unit: '' },
    () => 4,
  ),
  {
    id: 'supports',
    modifier: false,
    keys: ['support_material', 'support_material_auto'],
    input: { kind: 'choice', values: SUPPORT_CHOICES },
    read: supportsOf,
    write: (value) =>
      value === 'off'
        ? { support_material: '0' }
        : {
            support_material: '1',
            support_material_auto: value === 'enforcers' ? '0' : '1',
          },
    initial: (profile) =>
      profile?.supports === undefined || profile.supports === 'off'
        ? 'everywhere'
        : 'off',
  },
  {
    id: 'brim',
    modifier: false,
    keys: ['brim_width', 'brim_type'],
    input: { kind: 'number', min: 0, max: 50, step: 0.5, unit: 'mm' },
    read: (settings) => {
      if (settings.brim_type === 'no_brim') return 0;
      const width = decimal(settings.brim_width);
      return width !== undefined && width >= 0 && width <= 50
        ? width
        : undefined;
    },
    // PrusaSlicer ignores the width while brim_type is no_brim.
    write: (value) => ({
      brim_width: String(value),
      brim_type: Number(value) > 0 ? 'outer_only' : 'no_brim',
    }),
    initial: (profile) =>
      profile?.brim_width_mm !== undefined && profile.brim_width_mm > 0 ? 0 : 5,
  },
];

export const settingOf = (id: SettingId): SettingDefinition | undefined =>
  SETTINGS.find((one) => one.id === id);

/** The settings offered where `modifier` says: on a modifier, or on an object. */
export const settingsFor = (modifier: boolean): readonly SettingDefinition[] =>
  SETTINGS.filter((one) => !modifier || one.modifier);

/** A setting the page lists by its own name, with the value it holds. */
export interface ShownSetting {
  readonly definition: SettingDefinition;
  readonly value: number | string;
}

/**
 * Splits settings into the ones the page offers, with their values, and the
 * rest, such as a setting a PrusaSlicer project brought, shown by its key.
 */
export const shownSettings = (
  settings: Settings,
  modifier: boolean,
): { known: readonly ShownSetting[]; other: readonly [string, string][] } => {
  const known: ShownSetting[] = [];
  const claimed = new Set<string>();
  for (const definition of settingsFor(modifier)) {
    const value = definition.read(settings);
    if (value === undefined) continue;
    known.push({ definition, value });
    for (const key of definition.keys) claimed.add(key);
  }
  const other = Object.entries(settings).filter(([key]) => !claimed.has(key));
  return { known, other };
};

/** The settings with one setting's keys taken out. */
export const without = (
  settings: Settings,
  keys: readonly string[],
): Settings =>
  Object.fromEntries(
    Object.entries(settings).filter(([key]) => !keys.includes(key)),
  );

/** True when the value is one the setting takes. */
export const validValue = (
  definition: SettingDefinition,
  value: number | string,
): boolean => {
  const { input } = definition;
  if (input.kind === 'choice')
    return typeof value === 'string' && input.values.includes(value);
  return (
    typeof value === 'number' &&
    Number.isFinite(value) &&
    value >= input.min &&
    value <= input.max &&
    (input.step < 1 || Number.isInteger(value))
  );
};
