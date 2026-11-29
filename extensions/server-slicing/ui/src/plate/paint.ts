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

/** A corner of a split triangle: a corner of the painted triangle, or a midpoint. */
type Corner = string;
type Corners = readonly [Corner, Corner, Corner];

const midOf = (a: Corner, b: Corner): Corner =>
  a < b ? `(${a} ${b})` : `(${b} ${a})`;

/** The children of a split as perform_split makes them, by their corners. */
const childrenOf = (
  corners: Corners,
  sides: number,
  side: number,
): Corners[] => {
  const v = (k: number): Corner => corners[(side + k) % 3] ?? '';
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

const sameSet = (a: Corners, b: Corners): boolean =>
  a.every((corner) => b.includes(corner));

/** The one state of every leaf under a node, or undefined for several. */
const stateOf = (node: PaintNode): number | undefined => {
  let state: number | undefined;
  const pending = [node];
  for (let one = pending.pop(); one; one = pending.pop()) {
    if (one.sides === 0 || !one.children) {
      if (state !== undefined && state !== one.state) return undefined;
      state = one.state;
    } else pending.push(...one.children);
  }
  return state;
};

/**
 * The same subdivision for the triangle's corners in another order, or
 * undefined where no subdivision covers the same painting. `old` and `next`
 * name the corners before and after. A split names its sides by its corners,
 * and its children are the same triangles in either order, but for a split
 * of two sides: it cuts its four-sided rest by a diagonal that depends on the
 * order. That rest maps exactly only when it is painted all one way, and it
 * then becomes two leaves of that state. The tree is walked with a stack of
 * its own, so a deep subdivision needs no deep recursion.
 */
const reorder = (
  root: PaintNode,
  old: Corners,
  next: Corners,
): PaintNode | undefined => {
  const top: PaintNode = { sides: 0, side: 0, state: 0 };
  const pending: [PaintNode, Corners, Corners, PaintNode][] = [
    [root, old, next, top],
  ];
  for (let item = pending.pop(); item; item = pending.pop()) {
    const [node, before, after, out] = item;
    if (node.sides === 0 || !node.children) {
      out.state = node.state;
      continue;
    }
    const pinned = before[node.side] ?? before[0];
    const side = node.sides === 3 ? 0 : after.indexOf(pinned);
    if (side < 0) return undefined;
    const was = childrenOf(before, node.sides, node.side);
    const now = childrenOf(after, node.sides, side);
    out.sides = node.sides;
    out.side = side;
    out.children = [];
    for (const corners of now) {
      const child: PaintNode = { sides: 0, side: 0, state: 0 };
      out.children.push(child);
      const at = was.findIndex((one) => sameSet(one, corners));
      const from = node.children[at];
      const place = was[at];
      if (from && place) {
        pending.push([from, place, corners, child]);
        continue;
      }
      // A child of the rest, which the diagonal cuts another way.
      if (node.sides !== 2) return undefined;
      const rest = node.children.slice(1).map(stateOf);
      if (rest[0] === undefined || rest[0] !== rest[1]) return undefined;
      child.state = rest[0];
    }
  }
  return top;
};

const CORNERS: Corners = ['0', '1', '2'];

/**
 * The painting of a triangle whose corners are written in another order:
 * corner j of the new order is corner `order[j]` of the old one. A mirrored
 * mesh keeps its faces outward by writing its corners as 0, 2, 1. It answers
 * undefined for text that does not read, and for a painting no subdivision
 * in the new order covers exactly.
 */
export const reorderPaint = (
  text: string,
  order: readonly [number, number, number],
): string | undefined => {
  const node = decodePaint(text);
  if (!node) return undefined;
  const next: Corners = [
    CORNERS[order[0]] ?? '0',
    CORNERS[order[1]] ?? '1',
    CORNERS[order[2]] ?? '2',
  ];
  const moved = reorder(node, CORNERS, next);
  return moved ? encodePaint(moved) : undefined;
};

/**
 * Every triangle's painting in a map reordered the same way, or undefined
 * when one triangle's painting cannot be.
 */
export const reorderMap = (
  map: ReadonlyMap<number, string>,
  order: readonly [number, number, number],
): Map<number, string> | undefined => {
  const out = new Map<number, string>();
  for (const [facet, text] of map) {
    const moved = reorderPaint(text, order);
    if (moved === undefined) return undefined;
    out.set(facet, moved);
  }
  return out;
};
