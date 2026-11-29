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

/** The longest painting of one triangle the server takes, in digits. */
export const MAX_PAINT_TEXT = 1 << 20;

/** How often the server lets one triangle be split inside itself. */
export const MAX_PAINT_DEPTH = 64;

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
 * state that does not exist, or a subdivision too long or too deep.
 */
export const decodePaint = (text: string): PaintNode | undefined => {
  if (text.length === 0 || text.length > MAX_PAINT_TEXT) return undefined;
  let at = text.length;
  const status = { failed: false };
  const read = (depth: number): PaintNode => {
    at -= 1;
    const code = at >= 0 ? digit(text.charCodeAt(at)) : -1;
    const sides = code & 3;
    const high = code >> 2;
    if (code < 0) {
      status.failed = true;
      return { sides: 0, side: 0, state: 0 };
    }
    if (sides === 0) {
      if (high > PAINT_STATES.block) status.failed = true;
      return { sides: 0, side: 0, state: high };
    }
    if (high === 3 || (sides === 3 && high !== 0) || depth >= MAX_PAINT_DEPTH) {
      status.failed = true;
      return { sides: 0, side: 0, state: 0 };
    }
    const children = new Array<PaintNode>(sides + 1);
    for (let child = sides; child >= 0 && !status.failed; child -= 1)
      children[child] = read(depth + 1);
    return { sides, side: high, state: 0, children };
  };
  const root = read(0);
  return status.failed || at !== 0 ? undefined : root;
};

/** Writes a subdivision as PrusaSlicer writes it. */
export const encodePaint = (root: PaintNode): string => {
  const nibbles: number[] = [];
  const write = (node: PaintNode): void => {
    if (node.sides === 0 || !node.children) {
      nibbles.push(node.state << 2);
      return;
    }
    nibbles.push((node.side << 2) | node.sides);
    for (let child = node.sides; child >= 0; child -= 1) {
      const next = node.children[child];
      if (next) write(next);
    }
  };
  write(root);
  let out = '';
  for (let at = nibbles.length - 1; at >= 0; at -= 1)
    out += DIGITS[nibbles[at] ?? 0] ?? '0';
  return out;
};
