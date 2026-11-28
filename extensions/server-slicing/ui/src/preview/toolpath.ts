// What a sliced plate's G-code holds, in the shape the preview draws it from.
// Every move is one segment from the point before it to its own point, so the
// points form one path and segment `i` runs from point `i` to point `i + 1`.
// The columns are typed arrays the worker moves to the page without a copy.

/** The features PrusaSlicer names in its `;TYPE:` comments, in its own order. */
export const FEATURES = [
  'perimeter',
  'externalPerimeter',
  'overhangPerimeter',
  'internalInfill',
  'solidInfill',
  'topSolidInfill',
  'ironing',
  'bridgeInfill',
  'gapFill',
  'skirt',
  'supportMaterial',
  'supportMaterialInterface',
  'wipeTower',
  'custom',
] as const;

export type Feature = (typeof FEATURES)[number];

/**
 * The kind of a segment: 0 is a travel move, and a feature is its place in
 * FEATURES plus one.
 */
export const TRAVEL = 0;

export const kindOf = (feature: Feature): number =>
  FEATURES.indexOf(feature) + 1;

/** The kind number of every `;TYPE:` name PrusaSlicer 2.x writes. */
export const TYPE_NAMES: Readonly<Record<string, number>> = {
  Perimeter: kindOf('perimeter'),
  'External perimeter': kindOf('externalPerimeter'),
  'Overhang perimeter': kindOf('overhangPerimeter'),
  'Internal infill': kindOf('internalInfill'),
  'Solid infill': kindOf('solidInfill'),
  'Top solid infill': kindOf('topSolidInfill'),
  Ironing: kindOf('ironing'),
  'Bridge infill': kindOf('bridgeInfill'),
  'Gap fill': kindOf('gapFill'),
  Skirt: kindOf('skirt'),
  'Skirt/Brim': kindOf('skirt'),
  'Support material': kindOf('supportMaterial'),
  'Support material interface': kindOf('supportMaterialInterface'),
  'Wipe tower': kindOf('wipeTower'),
  Custom: kindOf('custom'),
};

/** What the G-code's own comments say about the print, where it says it. */
export interface PrintSummary {
  /** The slicer's estimate in normal mode, in seconds. */
  readonly estimatedSeconds: number | undefined;
  readonly filamentGrams: number | undefined;
  readonly filamentMM: number | undefined;
  /** The filament's cost, when the profile gives the filament a price. */
  readonly cost: number | undefined;
  readonly filamentDiameterMM: number | undefined;
  /** The colour of each filament, as `#rrggbb`, in tool order. */
  readonly colours: readonly string[];
}

export interface Toolpath {
  /** x, y and z of every point, in millimetres. */
  readonly points: Float32Array<ArrayBuffer>;
  /** The kind of each segment. */
  readonly kinds: Uint8Array<ArrayBuffer>;
  readonly tools: Uint8Array<ArrayBuffer>;
  /** The extrusion's width and height, in millimetres. */
  readonly widths: Float32Array<ArrayBuffer>;
  readonly heights: Float32Array<ArrayBuffer>;
  /** The feed rate, in millimetres a second. */
  readonly speeds: Float32Array<ArrayBuffer>;
  /** The part-cooling fan, from 0 to 255. */
  readonly fans: Uint8Array<ArrayBuffer>;
  /** The nozzle's target temperature, in °C. */
  readonly temperatures: Uint16Array<ArrayBuffer>;
  /** Filament pushed per millimetre of travel, for the volumetric flow. */
  readonly filamentPerMM: Float32Array<ArrayBuffer>;
  /** The first segment of each layer; one more entry ends the last layer. */
  readonly layerStarts: Uint32Array<ArrayBuffer>;
  /** The height each layer prints at, in millimetres. */
  readonly layerZ: Float32Array<ArrayBuffer>;
  /** The travel segments, in order. */
  readonly travels: Uint32Array<ArrayBuffer>;
  /** Where the filament was pulled back, as the point the nozzle stood at. */
  readonly retractions: Uint32Array<ArrayBuffer>;
  /** Where the filament was pushed out again, as the point. */
  readonly unretractions: Uint32Array<ArrayBuffer>;
  /** Where an outer wall starts, as its first segment. */
  readonly seams: Uint32Array<ArrayBuffer>;
  /**
   * The time each kind takes at its feed rate, in seconds, index by kind.
   * Acceleration is left out, so the sum is less than the slicer's estimate.
   */
  readonly kindSeconds: Float64Array<ArrayBuffer>;
  /** How many tools the print uses: the highest tool number plus one. */
  readonly toolCount: number;
  readonly summary: PrintSummary;
}

export const segmentCount = (path: Toolpath): number => path.kinds.length;

export const layerCount = (path: Toolpath): number => path.layerZ.length;

/** The buffers of a toolpath, for a transfer list. */
export const buffersOf = (path: Toolpath): ArrayBuffer[] => [
  path.points.buffer,
  path.kinds.buffer,
  path.tools.buffer,
  path.widths.buffer,
  path.heights.buffer,
  path.speeds.buffer,
  path.fans.buffer,
  path.temperatures.buffer,
  path.filamentPerMM.buffer,
  path.layerStarts.buffer,
  path.layerZ.buffer,
  path.travels.buffer,
  path.retractions.buffer,
  path.unretractions.buffer,
  path.seams.buffer,
  path.kindSeconds.buffer,
];

/** The first index in a sorted list whose value is at least `value`. */
export const lowerBound = (
  sorted: ArrayLike<number>,
  value: number,
): number => {
  let low = 0;
  let high = sorted.length;
  while (low < high) {
    const middle = (low + high) >>> 1;
    if ((sorted[middle] ?? 0) < value) low = middle + 1;
    else high = middle;
  }
  return low;
};
