// How the settings drawer reads and writes one PrusaSlicer setting.
import type { SettingDefinition } from './types';

const WHOLE = /^-?\d+$/u;
const REAL = /^-?(\d+\.?\d*|\.\d+)$/u;

/**
 * The first value of a setting that holds one for each extruder. The drawer
 * shows and changes that one, and the server writes it for every extruder.
 */
export const firstItem = (value: string | undefined): string | undefined =>
  value?.split(',')[0]?.trim();

/**
 * Typed text as PrusaSlicer's config writes it, or undefined when the
 * setting does not take it. A nullable setting left empty keeps the printer's
 * value, which PrusaSlicer writes as nil.
 */
export const checkedField = (
  definition: SettingDefinition,
  typed: string,
): string | undefined => {
  const text = typed.trim().replace(',', '.');
  if (text === '') return definition.nullable ? 'nil' : undefined;
  const percent = text.endsWith('%');
  const number = percent ? text.slice(0, -1).trim() : text;
  switch (definition.kind) {
    case 'bool':
      return text === '1' || text === '0' ? text : undefined;
    case 'enum':
      return definition.choices?.includes(text) ? text : undefined;
    case 'int':
      if (percent || !WHOLE.test(number)) return undefined;
      break;
    case 'float':
      if (percent || !REAL.test(number)) return undefined;
      break;
    case 'percent':
    case 'floatOrPercent':
      if (!REAL.test(number)) return undefined;
      break;
  }
  const value = Number(number);
  if (
    (definition.min !== undefined && value < definition.min) ||
    (definition.max !== undefined && value > definition.max)
  )
    return undefined;
  if (definition.kind === 'percent') return `${number}%`;
  return percent ? `${number}%` : number;
};

/**
 * One segment of a catalogue key made from a name, as generate.go writes it:
 * `outer_only` is `outerOnly` and `FFF` is `fFF`.
 */
export const slug = (name: string): string => {
  let out = '';
  let upper = false;
  for (const char of name) {
    if (/[a-z0-9]/u.test(char)) {
      out += upper ? char.toUpperCase() : char;
      upper = false;
    } else if (/[A-Z]/u.test(char)) {
      out += out === '' ? char.toLowerCase() : char;
      upper = false;
    } else upper = out !== '';
  }
  return out;
};

/** The catalogue key of one choice of an enum setting. */
export const choiceKey = (key: string, choice: string): string =>
  `slicer.ps.setting.${key}.choice.${slug(choice)}`;
