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

/** How many times a resampled triangle is split to follow the old painting. */
const RESAMPLE_DEPTH = 6;

/** One leaf of a subdivision: its corners and its state. */
interface Leaf {
  readonly corners: readonly [Bary, Bary, Bary];
  readonly state: number;
}

/** The leaves of a subdivision of the corners. */
const leavesOf = (
  node: PaintNode,
  corners: readonly [Bary, Bary, Bary],
): Leaf[] => {
  const out: Leaf[] = [];
  const pending: [PaintNode, readonly [Bary, Bary, Bary]][] = [[node, corners]];
  for (let pair = pending.pop(); pair; pair = pending.pop()) {
    const [one, at] = pair;
    if (one.sides === 0 || !one.children) {
      out.push({ corners: at, state: one.state });
      continue;
    }
    const children = childrenOf(at, one.sides, one.side);
    one.children.forEach((child, index) => {
      const place = children[index];
      if (place) pending.push([child, place]);
    });
  }
  return out;
};

/** A place in the triangle as a point of the plane, by its last two weights. */
const flat = (point: Bary): readonly [number, number] => [point[1], point[2]];

/** Twice the area of a triangle of places, in the triangle's own measure. */
const area2 = (corners: readonly [Bary, Bary, Bary]): number => {
  const [a, b, c] = corners.map(flat);
  if (!a || !b || !c) return 0;
  return Math.abs(
    (b[0] - a[0]) * (c[1] - a[1]) - (c[0] - a[0]) * (b[1] - a[1]),
  );
};

/**
 * Whether two triangles of places overlap in more than a side or a corner:
 * no side of either separates them.
 */
const overlaps = (
  one: readonly [Bary, Bary, Bary],
  other: readonly [Bary, Bary, Bary],
): boolean => {
  const a = one.map(flat);
  const b = other.map(flat);
  for (const shape of [a, b])
    for (let side = 0; side < 3; side += 1) {
      const p = shape[side];
      const q = shape[(side + 1) % 3];
      if (!p || !q) continue;
      const nx = q[1] - p[1];
      const ny = p[0] - q[0];
      const project = (
        points: (readonly [number, number])[],
      ): [number, number] => {
        const values = points.map(([x, y]) => x * nx + y * ny);
        return [Math.min(...values), Math.max(...values)];
      };
      const [minA, maxA] = project(a);
      const [minB, maxB] = project(b);
      const slack = 1e-12 * (Math.abs(nx) + Math.abs(ny));
      if (maxA <= minB + slack || maxB <= minA + slack) return false;
    }
  return true;
};

/**
 * A subdivision of the corners that follows the leaves of another one, which
 * splits the same triangle another way. A triangle the old leaves cover with
 * one state takes that state. One they cover with several is split on three
 * sides, down to a depth, and the smallest triangles take the painted state
 * of the largest painted leaf over them, so painted area never vanishes.
 */
const resample = (
  corners: readonly [Bary, Bary, Bary],
  leaves: readonly Leaf[],
  depth: number,
): PaintNode => {
  const over = leaves.filter((leaf) => overlaps(leaf.corners, corners));
  const states = new Set(over.map((leaf) => leaf.state));
  if (states.size <= 1)
    return { sides: 0, side: 0, state: [...states][0] ?? 0 };
  if (depth === 0) {
    const painted = over
      .filter((leaf) => leaf.state !== 0)
      .sort((one, other) => area2(other.corners) - area2(one.corners));
    return { sides: 0, side: 0, state: painted[0]?.state ?? 0 };
  }
  return {
    sides: 3,
    side: 0,
    state: 0,
    children: childrenOf(corners, 3, 0).map((one) =>
      resample(one, over, depth - 1),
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
 * and the painting there is laid over the new triangles again.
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
      : resample(corners, leavesOf(node, old), RESAMPLE_DEPTH);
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
