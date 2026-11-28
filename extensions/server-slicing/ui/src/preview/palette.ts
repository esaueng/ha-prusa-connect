// The colours of the preview. The feature colours and the ten-step range are
// PrusaSlicer's own, so a sliced plate looks here the way it looks in the
// desktop slicer, in a light and a dark theme alike. They are written as
// OKLCH (frontend-css.md). three.js takes linear RGB, which `linearOf` makes,
// and the legend's swatch takes the OKLCH text, which `cssOf` makes.
import { FEATURES, type Feature } from './toolpath';

/** Lightness from 0 to 1, chroma, and hue in degrees. */
export type Oklch = readonly [number, number, number];

export const FEATURE_COLOURS: Readonly<Record<Feature, Oklch>> = {
  perimeter: [0.919, 0.167, 99.8],
  externalPerimeter: [0.73, 0.177, 45.6],
  overhangPerimeter: [0.472, 0.299, 266.9],
  internalInfill: [0.506, 0.166, 27.8],
  solidInfill: [0.577, 0.183, 306.9],
  topSolidInfill: [0.634, 0.213, 25.7],
  ironing: [0.758, 0.148, 37.7],
  bridgeInfill: [0.59, 0.105, 252.8],
  gapFill: [1, 0, 89.9],
  skirt: [0.556, 0.106, 173.6],
  supportMaterial: [0.866, 0.295, 142.5],
  supportMaterialInterface: [0.52, 0.177, 142.5],
  wipeTower: [0.868, 0.091, 141],
  custom: [0.778, 0.138, 157.7],
};

/** From the lowest value to the highest. */
export const RANGE_COLOURS: readonly Oklch[] = [
  [0.328, 0.138, 263.3],
  [0.445, 0.097, 242.4],
  [0.574, 0.091, 203.7],
  [0.76, 0.256, 142.7],
  [0.88, 0.231, 128.2],
  [0.953, 0.206, 108.9],
  [0.859, 0.175, 95],
  [0.633, 0.149, 46],
  [0.579, 0.149, 32.9],
  [0.443, 0.148, 31.4],
];

/** A tool's colour when the G-code names none for its filament. */
export const TOOL_COLOURS: readonly Oklch[] = [
  [0.732, 0.186, 53],
  [0.59, 0.105, 252.8],
  [0.556, 0.106, 173.6],
  [0.577, 0.183, 306.9],
  [0.919, 0.167, 99.8],
  [0.634, 0.213, 25.7],
  [0.866, 0.295, 142.5],
  [0.472, 0.299, 266.9],
];

export const MARKER_COLOURS = {
  travel: [0.512, 0.165, 265.5],
  retraction: [0.61, 0.267, 325.8],
  unretraction: [0.702, 0.104, 223.8],
  seam: [0.925, 0, 89.9],
  tool: [0.732, 0.186, 53],
} as const satisfies Record<string, Oklch>;

/** The colour as CSS reads it, for a custom property. */
export const cssOf = ([l, c, h]: Oklch): string =>
  `oklch(${String(l)} ${String(c)} ${String(h)})`;

/** OKLCH to linear sRGB, clipped to the sRGB gamut, as three.js wants it. */
export const linearOf = ([l, c, h]: Oklch): [number, number, number] => {
  const hue = (h * Math.PI) / 180;
  const a = c * Math.cos(hue);
  const b = c * Math.sin(hue);
  const l1 = (l + 0.3963377774 * a + 0.2158037573 * b) ** 3;
  const m1 = (l - 0.1055613458 * a - 0.0638541728 * b) ** 3;
  const s1 = (l - 0.0894841775 * a - 1.291485548 * b) ** 3;
  const clip = (value: number): number => Math.min(1, Math.max(0, value));
  return [
    clip(4.0767416621 * l1 - 3.3077115913 * m1 + 0.2309699292 * s1),
    clip(-1.2684380046 * l1 + 2.6097574011 * m1 - 0.3413193965 * s1),
    clip(-0.0041960863 * l1 - 0.7034186147 * m1 + 1.707614701 * s1),
  ];
};

/** The linear RGB of `#rrggbb`, for a filament colour the G-code names. */
export const linearOfHex = (hex: string): [number, number, number] => {
  const channel = (at: number): number => {
    const value = Number.parseInt(hex.slice(at, at + 2), 16) / 255;
    return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
  };
  return [channel(1), channel(3), channel(5)];
};

/** The feature colours in kind order, travel first, for the shader. */
export const featureTable = (): Float32Array => {
  const table = new Float32Array((FEATURES.length + 1) * 3);
  FEATURES.forEach((feature, at) => {
    table.set(linearOf(FEATURE_COLOURS[feature]), (at + 1) * 3);
  });
  return table;
};
