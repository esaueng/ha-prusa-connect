// The support and seam painting of one triangle, as PrusaSlicer 2.9 stores it
// in a 3MF project: the attributes slic3rpe:custom_supports and
// slic3rpe:custom_seam of a <triangle>. TriangleSelector::serialize writes one
// nibble, four bits, for each triangle of the subdivision it made, depth
// first. The two low bits are how many sides of the triangle are split. A
// split nibble has the side split, or kept, in its two high bits, and its
// children follow, the last child first. A leaf nibble has its state in the
// two high bits. The nibbles are written as upper-case hexadecimal digits,
// each in front of the one before, so the first nibble is the last digit.

/** What a leaf of the painting says: 0 is not painted. */
export const PAINT_STATES = { none: 0, enforce: 1, block: 2 } as const;
export type PaintState = (typeof PAINT_STATES)[keyof typeof PAINT_STATES];

/**
 * The longest painting of one triangle the server takes, in digits: a safety
 * cap far above any project's, as PrusaSlicer bounds it by nothing.
 * TriangleSelector bounds the depth of a subdivision by nothing but its
 * length either, and nor does this.
 */
export const MAX_PAINT_TEXT = 16 << 20;

/**
 * One triangle of a painted triangle's subdivision. A leaf has `sides` 0 and
 * a state. A split has 1 to 3 sides, the `side` split or kept, and
 * `sides + 1` children in TriangleSelector's order.
 */
export interface PaintNode {
  sides: number;
  side: number;
  state: number;
  children?: PaintNode[];
}

const DIGITS = '0123456789ABCDEF';

/** A digit as PrusaSlicer writes it, or -1. */
const digit = (code: number): number => {
  if (code >= 48 && code <= 57) return code - 48;
  if (code >= 65 && code <= 70) return code - 55;
  return -1;
};

/**
 * Reads the painting of one triangle, or answers undefined for text that
 * PrusaSlicer would misread: a character that is no upper-case digit, a
 * split with a child missing, digits after the last triangle, a side or a
 * state that does not exist, or more digits than the server takes. It reads
 * with a stack of its own, so a deep subdivision needs no deep recursion.
 */
export const decodePaint = (text: string): PaintNode | undefined => {
  if (text.length === 0 || text.length > MAX_PAINT_TEXT) return undefined;
  let root: PaintNode | undefined;
  // Each open split, and the place of the child read next, from the last.
  const open: { node: PaintNode; next: number }[] = [];
  for (let at = text.length - 1; at >= 0; at -= 1) {
    const code = digit(text.charCodeAt(at));
    if (code < 0) return undefined;
    const sides = code & 3;
    const high = code >> 2;
    let node: PaintNode;
    if (sides === 0) {
      if (high > PAINT_STATES.block) return undefined;
      node = { sides: 0, side: 0, state: high };
    } else {
      // set_division takes a side 0 to 2, and 0 for three split sides.
      if (high === 3 || (sides === 3 && high !== 0)) return undefined;
      node = {
        sides,
        side: high,
        state: 0,
        children: new Array<PaintNode>(sides + 1),
      };
    }
    const parent = open.at(-1);
    if (parent) {
      if (parent.node.children) parent.node.children[parent.next] = node;
      parent.next -= 1;
    } else if (root) return undefined;
    else root = node;
    if (sides !== 0) open.push({ node, next: sides });
    while (open.length > 0 && (open.at(-1)?.next ?? 0) < 0) open.pop();
    if (open.length === 0 && at > 0) return undefined;
  }
  return open.length === 0 ? root : undefined;
};

/** Writes a subdivision as PrusaSlicer writes it, with a stack of its own. */
export const encodePaint = (root: PaintNode): string => {
  const nibbles: number[] = [];
  const pending: PaintNode[] = [root];
  for (let node = pending.pop(); node; node = pending.pop()) {
    if (node.sides === 0 || !node.children) {
      nibbles.push(node.state << 2);
      continue;
    }
    nibbles.push((node.side << 2) | node.sides);
    // The last child is written first, so it goes on the stack last.
    for (let child = 0; child <= node.sides; child += 1) {
      const next = node.children[child];
      if (next) pending.push(next);
    }
  }
  const out: string[] = [];
  for (let at = nibbles.length - 1; at >= 0; at -= 1)
    out.push(DIGITS[nibbles[at] ?? 0] ?? '0');
  return out.join('');
};
