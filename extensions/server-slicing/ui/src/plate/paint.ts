// What the paint tools left on a part: the support and the seam painting of
// each painted triangle of its mesh, as PrusaSlicer writes it into a 3MF
// project. It is kept by the triangle's place in `Part.geometry`, in the
// part's own coordinates, so moving, turning, scaling and laying the part
// flat leave it where it was painted.
/** The two paint tools: supports, and the seam of each layer. */
export const PAINT_TOOLS = ['supports', 'seam'] as const;
export type PaintTool = (typeof PAINT_TOOLS)[number];

/** The painting of one part, one map a tool, by triangle. */
export interface PartPaint {
  readonly supports: ReadonlyMap<number, string>;
  readonly seam: ReadonlyMap<number, string>;
}

export const NO_PAINT: PartPaint = {
  supports: new Map(),
  seam: new Map(),
};

/** True when a tool has painted anything on the part. */
export const painted = (paint: PartPaint | undefined): boolean =>
  paint !== undefined && (paint.supports.size > 0 || paint.seam.size > 0);

/** The painting with one tool's map replaced, or undefined when none is left. */
export const withPaint = (
  paint: PartPaint | undefined,
  tool: PaintTool,
  map: ReadonlyMap<number, string>,
): PartPaint | undefined => {
  const next: PartPaint = { ...(paint ?? NO_PAINT), [tool]: map };
  return painted(next) ? next : undefined;
};
