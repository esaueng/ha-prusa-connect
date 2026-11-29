// What the paint tools left on a part: the support and the seam painting of
// each painted triangle of its mesh, as PrusaSlicer writes it into a 3MF
// project. It is kept by the triangle's place in `Part.geometry`, in the
// part's own coordinates, so moving, turning, scaling and laying the part
// flat leave it where it was painted.
import { decodePaint, encodePaint, type PaintNode } from './paint-codec';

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

type Bary = readonly [number, number, number];

const midOf = (a: Bary, b: Bary): Bary => [
  (a[0] + b[0]) / 2,
  (a[1] + b[1]) / 2,
  (a[2] + b[2]) / 2,
];

/** The children of a split as perform_split makes them, by their corners. */
const childrenOf = (
  corners: readonly [Bary, Bary, Bary],
  sides: number,
  side: number,
): (readonly [Bary, Bary, Bary])[] => {
  const v = (k: number): Bary => corners[(side + k) % 3] ?? [0, 0, 0];
  if (sides === 1) {
    const m = midOf(v(2), v(1));
    return [
      [v(0), v(1), m],
      [m, v(2), v(0)],
    ];
  }
  const m01 = midOf(v(1), v(0));
  const m20 = midOf(v(0), v(2));
  if (sides === 2)
    return [
      [v(0), m01, m20],
      [m01, v(1), m20],
      [v(1), v(2), m20],
    ];
  const m12 = midOf(v(2), v(1));
  return [
    [v(0), m01, m20],
    [m01, v(1), m12],
    [m12, v(2), m20],
    [m01, m12, m20],
  ];
};

const same = (a: Bary, b: Bary): boolean =>
  Math.abs(a[0] - b[0]) + Math.abs(a[1] - b[1]) + Math.abs(a[2] - b[2]) < 1e-12;

const centre = (corners: readonly [Bary, Bary, Bary]): Bary => [
  (corners[0][0] + corners[1][0] + corners[2][0]) / 3,
  (corners[0][1] + corners[1][1] + corners[2][1]) / 3,
  (corners[0][2] + corners[1][2] + corners[2][2]) / 3,
];

/** Whether a place inside the triangle is inside the corners, to a margin. */
const contains = (
  corners: readonly [Bary, Bary, Bary],
  point: Bary,
): boolean => {
  // The corners are places inside one triangle, so the point's weights over
  // them solve a 3 by 3 system; Cramer's rule is enough at this size.
  const [a, b, c] = corners;
  const det = (x: Bary, y: Bary, z: Bary): number =>
    x[0] * (y[1] * z[2] - y[2] * z[1]) -
    x[1] * (y[0] * z[2] - y[2] * z[0]) +
    x[2] * (y[0] * z[1] - y[1] * z[0]);
  const whole = det(a, b, c);
  if (whole === 0) return false;
  const weights = [det(point, b, c), det(a, point, c), det(a, b, point)].map(
    (one) => one / whole,
  );
  return weights.every((one) => one >= -1e-9);
};

/** The state the subdivision paints at a place inside it. */
const stateAt = (
  node: PaintNode,
  corners: readonly [Bary, Bary, Bary],
  point: Bary,
): number => {
  if (node.sides === 0 || !node.children) return node.state;
  const children = childrenOf(corners, node.sides, node.side);
  const at = children.findIndex((one) => contains(one, point));
  const child = node.children[at];
  const inside = children[at];
  return child && inside ? stateAt(child, inside, point) : 0;
};

/** How many times a resampled triangle is split to follow the old painting. */
const RESAMPLE_DEPTH = 4;

/**
 * A subdivision of the corners that follows another one, which splits the
 * same triangle another way: the state at the middle and near each corner,
 * split on three sides where they differ.
 */
const resample = (
  corners: readonly [Bary, Bary, Bary],
  sample: (point: Bary) => number,
  depth: number,
): PaintNode => {
  const middle = centre(corners);
  const near = corners.map((corner): Bary => [
    (corner[0] * 2 + middle[0]) / 3,
    (corner[1] * 2 + middle[1]) / 3,
    (corner[2] * 2 + middle[2]) / 3,
  ]);
  const states = [middle, ...near].map(sample);
  const [first = 0] = states;
  if (depth === 0 || states.every((one) => one === first))
    return { sides: 0, side: 0, state: first };
  return {
    sides: 3,
    side: 0,
    state: 0,
    children: childrenOf(corners, 3, 0).map((one) =>
      resample(one, sample, depth - 1),
    ),
  };
};

/**
 * The same subdivision for the triangle's corners in another order: `old`
 * and `next` are the corners before and after, as places inside the
 * triangle. A split names its sides by its corners, so a triangle written
 * with its corners in another order needs its subdivision written again.
 * Most splits cover the same triangles in either order. A split of two
 * sides cuts the four-sided rest by a diagonal that depends on the order,
 * and the painting there is sampled again.
 */
const reorder = (
  node: PaintNode,
  old: readonly [Bary, Bary, Bary],
  next: readonly [Bary, Bary, Bary],
): PaintNode => {
  if (node.sides === 0 || !node.children) return { ...node };
  const pinned = old[node.side] ?? old[0];
  const side =
    node.sides === 3
      ? 0
      : Math.max(
          0,
          next.findIndex((one) => same(one, pinned)),
        );
  const before = childrenOf(old, node.sides, node.side);
  const after = childrenOf(next, node.sides, side);
  const children = after.map((corners) => {
    const middle = centre(corners);
    const at = before.findIndex((one) => same(centre(one), middle));
    const child = node.children?.[at];
    const was = before[at];
    return child && was
      ? reorder(child, was, corners)
      : resample(corners, (point) => stateAt(node, old, point), RESAMPLE_DEPTH);
  });
  return { sides: node.sides, side, state: 0, children };
};

const CORNERS: readonly [Bary, Bary, Bary] = [
  [1, 0, 0],
  [0, 1, 0],
  [0, 0, 1],
];

/**
 * The painting of a triangle whose corners are written in another order:
 * corner j of the new order is corner `order[j]` of the old one. A mirrored
 * mesh keeps its faces outward by writing its corners as 0, 2, 1, and so
 * does PrusaSlicer for a mesh that it reads inside out.
 */
export const reorderPaint = (
  text: string,
  order: readonly [number, number, number],
): string | undefined => {
  const node = decodePaint(text);
  if (!node) return undefined;
  const next: [Bary, Bary, Bary] = [
    CORNERS[order[0]] ?? CORNERS[0],
    CORNERS[order[1]] ?? CORNERS[1],
    CORNERS[order[2]] ?? CORNERS[2],
  ];
  return encodePaint(reorder(node, CORNERS, next));
};

/** Every triangle's painting in a map reordered the same way. */
export const reorderMap = (
  map: ReadonlyMap<number, string>,
  order: readonly [number, number, number],
): Map<number, string> => {
  const out = new Map<number, string>();
  for (const [facet, text] of map) {
    const moved = reorderPaint(text, order);
    if (moved !== undefined) out.set(facet, moved);
  }
  return out;
};
