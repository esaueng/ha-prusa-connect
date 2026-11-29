// What a colour scheme reads off each segment. The feature scheme colours by
// kind and the tool scheme by tool; the others place a number on PrusaSlicer's
// ten-step range, from the lowest extrusion in the print to the highest.
import { TRAVEL, type Toolpath } from './toolpath';

export const SCHEMES = [
  'feature',
  'speed',
  'height',
  'width',
  'fan',
  'temperature',
  'flow',
  'tool',
] as const;

export type Scheme = (typeof SCHEMES)[number];

export const isScheme = (value: unknown): value is Scheme =>
  SCHEMES.some((one) => one === value);

/** The schemes that place a number on the range. */
export const isRange = (scheme: Scheme): boolean =>
  scheme !== 'feature' && scheme !== 'tool';

/** The unit each range scheme's number is in, as Intl names it. */
export const UNITS: Readonly<Partial<Record<Scheme, string>>> = {
  speed: 'millimeter-per-second',
  height: 'millimeter',
  width: 'millimeter',
  fan: 'percent',
  temperature: 'celsius',
};

/** A filament's diameter when the G-code does not say, in millimetres. */
const FILAMENT_MM = 1.75;

/** The number each segment has in `scheme`. */
export const valuesFor = (path: Toolpath, scheme: Scheme): Float32Array => {
  const count = path.kinds.length;
  switch (scheme) {
    case 'feature':
      return new Float32Array(count);
    case 'speed':
      return path.speeds;
    case 'height':
      return path.heights;
    case 'width':
      return path.widths;
    case 'temperature':
      return Float32Array.from(path.temperatures);
    case 'tool':
      return Float32Array.from(path.tools);
    case 'fan':
      return Float32Array.from(path.fans, (fan) => (fan * 100) / 255);
    case 'flow': {
      // Cubic millimetres a second: filament per millimetre, times its
      // cross section, times the speed.
      const diameter = path.summary.filamentDiameterMM ?? FILAMENT_MM;
      const area = Math.PI * (diameter / 2) ** 2;
      const flow = new Float32Array(count);
      for (let at = 0; at < count; at += 1)
        flow[at] =
          (path.filamentPerMM[at] ?? 0) * area * (path.speeds[at] ?? 0);
      return flow;
    }
  }
};

export interface Range {
  readonly min: number;
  readonly max: number;
}

/** The lowest and highest number of the extrusions; travel is left out. */
export const rangeOf = (path: Toolpath, values: Float32Array): Range => {
  let min = Infinity;
  let max = -Infinity;
  for (let at = 0; at < values.length; at += 1) {
    if (path.kinds[at] === TRAVEL) continue;
    const value = values[at] ?? 0;
    if (value < min) min = value;
    if (value > max) max = value;
  }
  return min === Infinity ? { min: 0, max: 0 } : { min, max };
};
