// The true outline of a part on the bed: the shadow its mesh casts straight
// down, as cells of a grid. A part shaped like an L has an L of cells, so a
// second part can stand in the corner of the L where its bounding box would
// not. The grid is fine enough for the gap Arrange keeps between parts and
// coarse enough that a whole plate is arranged at once.
import { Vector3 } from 'three';

import type { Part } from './part';

/** The side of one cell of an outline, in mm. */
export const OUTLINE_CELL_MM = 1;

/**
 * The cells a part's shadow covers, around the middle of its footprint: the
 * cell at column `c` and row `r` covers X from `left + c` cells and Y from
 * `bottom + r` cells, in mm from the part's `x` and `y`.
 */
export interface Outline {
  readonly left: number;
  readonly bottom: number;
  readonly columns: number;
  readonly rows: number;
  /** One for each covered cell, row by row. */
  readonly cells: Uint8Array;
  /** How many cells are covered. */
  readonly area: number;
}

const known = new WeakMap<Part['geometry'], Map<string, Outline>>();

/**
 * The outline of a part as it stands: each triangle's shadow is filled, and
 * its corners and edges marked, so a thin wall a cell wide still shows.
 */
export const outlineOf = (part: Pick<Part, 'geometry' | 'local'>): Outline => {
  const key = part.local.elements.join(',');
  let byTurn = known.get(part.geometry);
  if (!byTurn) {
    byTurn = new Map();
    known.set(part.geometry, byTurn);
  }
  const cached = byTurn.get(key);
  if (cached) return cached;

  // Without its place on the bed, the part stands round its own middle.
  const matrix = part.local;
  const position = part.geometry.getAttribute('position');
  const index = part.geometry.index;
  const count = index?.count ?? position.count;
  const xs = new Float64Array(count);
  const ys = new Float64Array(count);
  const point = new Vector3();
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (let at = 0; at < count; at += 1) {
    point
      .fromBufferAttribute(position, index?.getX(at) ?? at)
      .applyMatrix4(matrix);
    xs[at] = point.x;
    ys[at] = point.y;
    minX = Math.min(minX, point.x);
    minY = Math.min(minY, point.y);
    maxX = Math.max(maxX, point.x);
    maxY = Math.max(maxY, point.y);
  }
  const cell = OUTLINE_CELL_MM;
  const left = Math.floor(minX / cell);
  const bottom = Math.floor(minY / cell);
  const columns = Math.max(1, Math.ceil(maxX / cell) - left);
  const rows = Math.max(1, Math.ceil(maxY / cell) - bottom);
  const cells = new Uint8Array(columns * rows);
  // A point on the line between two cells goes to the cell toward the middle
  // of its triangle, so a side that lies along a grid line marks no cell past
  // the part.
  const mark = (x: number, y: number, mx: number, my: number): void => {
    const nudge = 1e-6 * cell;
    const column = Math.min(
      columns - 1,
      Math.max(0, Math.floor((x + Math.sign(mx - x) * nudge) / cell) - left),
    );
    const row = Math.min(
      rows - 1,
      Math.max(0, Math.floor((y + Math.sign(my - y) * nudge) / cell) - bottom),
    );
    cells[row * columns + column] = 1;
  };

  for (let at = 0; at + 2 < count; at += 3) {
    const ax = xs[at] ?? 0;
    const ay = ys[at] ?? 0;
    const bx = xs[at + 1] ?? 0;
    const by = ys[at + 1] ?? 0;
    const cx = xs[at + 2] ?? 0;
    const cy = ys[at + 2] ?? 0;
    // A triangle standing upright casts a line, which the faces above and
    // below it cover; it marks nothing.
    const area = (bx - ax) * (cy - ay) - (cx - ax) * (by - ay);
    if (Math.abs(area) < 1e-9 * cell * cell) continue;
    // The edges, a half cell a step, so no cell an edge crosses is missed.
    for (const [fx, fy, tx, ty] of [
      [ax, ay, bx, by],
      [bx, by, cx, cy],
      [cx, cy, ax, ay],
    ] as const) {
      const steps = Math.ceil(Math.hypot(tx - fx, ty - fy) / (cell / 2)) + 1;
      for (let step = 0; step <= steps; step += 1)
        mark(
          fx + ((tx - fx) * step) / steps,
          fy + ((ty - fy) * step) / steps,
          (ax + bx + cx) / 3,
          (ay + by + cy) / 3,
        );
    }
    // The inside: every cell whose middle the shadow covers.
    const low = Math.max(0, Math.floor(Math.min(ay, by, cy) / cell) - bottom);
    const high = Math.min(
      rows - 1,
      Math.floor(Math.max(ay, by, cy) / cell) - bottom,
    );
    const first = Math.max(0, Math.floor(Math.min(ax, bx, cx) / cell) - left);
    const last = Math.min(
      columns - 1,
      Math.floor(Math.max(ax, bx, cx) / cell) - left,
    );
    for (let row = low; row <= high; row += 1) {
      const y = (bottom + row + 0.5) * cell;
      for (let column = first; column <= last; column += 1) {
        const x = (left + column + 0.5) * cell;
        const w0 = (bx - ax) * (y - ay) - (x - ax) * (by - ay);
        const w1 = (cx - bx) * (y - by) - (x - bx) * (cy - by);
        const w2 = (ax - cx) * (y - cy) - (x - cx) * (ay - cy);
        if ((w0 >= 0 && w1 >= 0 && w2 >= 0) || (w0 <= 0 && w1 <= 0 && w2 <= 0))
          cells[row * columns + column] = 1;
      }
    }
  }
  const outline: Outline = {
    left,
    bottom,
    columns,
    rows,
    cells,
    area: cells.reduce((sum, one) => sum + one, 0),
  };
  byTurn.set(key, outline);
  return outline;
};

/** The outline grown by `by` cells on every side, a square at each corner. */
export const grown = (outline: Outline, by: number): Outline => {
  if (by <= 0) return outline;
  const columns = outline.columns + by * 2;
  const rows = outline.rows + by * 2;
  // Grown along each row, then along each column.
  const wide = new Uint8Array(columns * outline.rows);
  for (let row = 0; row < outline.rows; row += 1)
    for (let column = 0; column < outline.columns; column += 1)
      if (outline.cells[row * outline.columns + column])
        wide.fill(
          1,
          row * columns + column,
          row * columns + column + by * 2 + 1,
        );
  const cells = new Uint8Array(columns * rows);
  for (let row = 0; row < outline.rows; row += 1)
    for (let column = 0; column < columns; column += 1)
      if (wide[row * columns + column])
        for (let up = 0; up <= by * 2; up += 1)
          cells[(row + up) * columns + column] = 1;
  return {
    left: outline.left - by,
    bottom: outline.bottom - by,
    columns,
    rows,
    cells,
    area: cells.reduce((sum, one) => sum + one, 0),
  };
};

/** True when two outlines, their parts at `a` and `b` on the bed, share a cell. */
export const outlinesMeet = (
  one: Outline,
  a: readonly [number, number],
  other: Outline,
  b: readonly [number, number],
): boolean => {
  const cell = OUTLINE_CELL_MM;
  // Where `other`'s grid starts in `one`'s, in whole cells.
  const dx = Math.round((b[0] - a[0]) / cell) + other.left - one.left;
  const dy = Math.round((b[1] - a[1]) / cell) + other.bottom - one.bottom;
  const fromRow = Math.max(0, dy);
  const toRow = Math.min(one.rows, dy + other.rows);
  const fromColumn = Math.max(0, dx);
  const toColumn = Math.min(one.columns, dx + other.columns);
  for (let row = fromRow; row < toRow; row += 1)
    for (let column = fromColumn; column < toColumn; column += 1)
      if (
        one.cells[row * one.columns + column] &&
        other.cells[(row - dy) * other.columns + (column - dx)]
      )
        return true;
  return false;
};
