// The true outline of a part on the bed: the shadow its mesh casts straight
// down, as cells of a grid. A part shaped like an L has an L of cells, so a
// second part can stand in the corner of the L where its bounding box would
// not. A cell is marked when the shadow covers any of it, and two outlines
// laid on each other off the grid count each cell with its neighbours, so
// the grid never hides an overlap and Arrange's gap is never short. The
// overlap warning reads the shadow's own triangles, so it is exact.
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

/** The shadow of a part's mesh round its own middle: six numbers a triangle. */
interface Shadow {
  /** The triangles that cast an area, standing ones left out. */
  readonly corners: Float64Array;
  readonly minX: number;
  readonly minY: number;
  readonly maxX: number;
  readonly maxY: number;
}

const shadows = new WeakMap<Part['geometry'], Map<string, Shadow>>();
const known = new WeakMap<Part['geometry'], Map<string, Outline>>();

/** How much area two shapes must share to overlap, in mm². */
const TOUCH = 1e-9;

/**
 * The shadow a part's mesh casts straight down, round the middle of its
 * footprint. A triangle standing upright casts a line, which the faces
 * above and below it cover, so it is left out.
 */
const shadowOf = (part: Pick<Part, 'geometry' | 'local'>): Shadow => {
  const key = part.local.elements.join(',');
  let byTurn = shadows.get(part.geometry);
  if (!byTurn) {
    byTurn = new Map();
    shadows.set(part.geometry, byTurn);
  }
  const cached = byTurn.get(key);
  if (cached) return cached;
  // Without its place on the bed, the part stands round its own middle.
  const matrix = part.local;
  const position = part.geometry.getAttribute('position');
  const index = part.geometry.index;
  const count = index?.count ?? position.count;
  const point = new Vector3();
  const kept: number[] = [];
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  const xy: number[] = [];
  for (let at = 0; at + 2 < count; at += 3) {
    xy.length = 0;
    for (let corner = 0; corner < 3; corner += 1) {
      point
        .fromBufferAttribute(position, index?.getX(at + corner) ?? at + corner)
        .applyMatrix4(matrix);
      xy.push(point.x, point.y);
    }
    const [ax = 0, ay = 0, bx = 0, by = 0, cx = 0, cy = 0] = xy;
    if (Math.abs((bx - ax) * (cy - ay) - (cx - ax) * (by - ay)) < TOUCH)
      continue;
    kept.push(ax, ay, bx, by, cx, cy);
    minX = Math.min(minX, ax, bx, cx);
    minY = Math.min(minY, ay, by, cy);
    maxX = Math.max(maxX, ax, bx, cx);
    maxY = Math.max(maxY, ay, by, cy);
  }
  const shadow: Shadow = {
    corners: Float64Array.from(kept),
    minX: Number.isFinite(minX) ? minX : 0,
    minY: Number.isFinite(minY) ? minY : 0,
    maxX: Number.isFinite(maxX) ? maxX : 0,
    maxY: Number.isFinite(maxY) ? maxY : 0,
  };
  byTurn.set(key, shadow);
  return shadow;
};

/**
 * True when a triangle and a box share some area: no side of either keeps
 * them apart (the separating axis test).
 */
const triangleMeetsBox = (
  t: ArrayLike<number>,
  at: number,
  minX: number,
  minY: number,
  maxX: number,
  maxY: number,
): boolean => {
  const box = [minX, minY, maxX, minY, maxX, maxY, minX, maxY];
  const tri = [
    t[at] ?? 0,
    t[at + 1] ?? 0,
    t[at + 2] ?? 0,
    t[at + 3] ?? 0,
    t[at + 4] ?? 0,
    t[at + 5] ?? 0,
  ];
  if (
    Math.max(tri[0] ?? 0, tri[2] ?? 0, tri[4] ?? 0) <= minX ||
    Math.min(tri[0] ?? 0, tri[2] ?? 0, tri[4] ?? 0) >= maxX ||
    Math.max(tri[1] ?? 0, tri[3] ?? 0, tri[5] ?? 0) <= minY ||
    Math.min(tri[1] ?? 0, tri[3] ?? 0, tri[5] ?? 0) >= maxY
  )
    return false;
  return !separates(tri, box);
};

/**
 * True when some side of either convex shape, given as X and Y of each
 * corner in turn, has the other wholly on its outside or on the side itself.
 */
const separates = (
  one: readonly number[],
  other: readonly number[],
): boolean => {
  for (const [shape, rest] of [
    [one, other],
    [other, one],
  ] as const) {
    const corners = shape.length / 2;
    // Which way round the shape goes, so its inside is known.
    let turn = 0;
    for (let k = 0; k < corners; k += 1) {
      const x1 = shape[k * 2] ?? 0;
      const y1 = shape[k * 2 + 1] ?? 0;
      const x2 = shape[((k + 1) % corners) * 2] ?? 0;
      const y2 = shape[((k + 1) % corners) * 2 + 1] ?? 0;
      turn += x1 * y2 - x2 * y1;
    }
    const sign = turn < 0 ? -1 : 1;
    for (let k = 0; k < corners; k += 1) {
      const x1 = shape[k * 2] ?? 0;
      const y1 = shape[k * 2 + 1] ?? 0;
      const x2 = shape[((k + 1) % corners) * 2] ?? 0;
      const y2 = shape[((k + 1) % corners) * 2 + 1] ?? 0;
      let outside = true;
      for (let j = 0; j < rest.length / 2; j += 1) {
        const side =
          sign *
          ((x2 - x1) * ((rest[j * 2 + 1] ?? 0) - y1) -
            (y2 - y1) * ((rest[j * 2] ?? 0) - x1));
        if (side > TOUCH) {
          outside = false;
          break;
        }
      }
      if (outside) return true;
    }
  }
  return false;
};

/**
 * The outline of a part as it stands: every cell the shadow of its mesh
 * covers any part of, so a part never reaches past its cells.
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

  const shadow = shadowOf(part);
  const cell = OUTLINE_CELL_MM;
  const left = Math.floor(shadow.minX / cell);
  const bottom = Math.floor(shadow.minY / cell);
  const columns = Math.max(1, Math.ceil(shadow.maxX / cell) - left);
  const rows = Math.max(1, Math.ceil(shadow.maxY / cell) - bottom);
  const cells = new Uint8Array(columns * rows);
  const t = shadow.corners;
  for (let at = 0; at + 5 < t.length; at += 6) {
    const xs = [t[at] ?? 0, t[at + 2] ?? 0, t[at + 4] ?? 0];
    const ys = [t[at + 1] ?? 0, t[at + 3] ?? 0, t[at + 5] ?? 0];
    const first = Math.max(0, Math.floor(Math.min(...xs) / cell) - left);
    const last = Math.min(
      columns - 1,
      Math.ceil(Math.max(...xs) / cell) - left - 1,
    );
    const low = Math.max(0, Math.floor(Math.min(...ys) / cell) - bottom);
    const high = Math.min(
      rows - 1,
      Math.ceil(Math.max(...ys) / cell) - bottom - 1,
    );
    for (let row = low; row <= high; row += 1)
      for (let column = first; column <= last; column += 1) {
        if (cells[row * columns + column]) continue;
        const x = (left + column) * cell;
        const y = (bottom + row) * cell;
        if (triangleMeetsBox(t, at, x, y, x + cell, y + cell))
          cells[row * columns + column] = 1;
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

/**
 * True when the shadows of two parts at `a` and `b` on the bed share some
 * area, read from their triangles: the exact test the overlap warning uses.
 */
export const shadowsMeet = (
  one: Pick<Part, 'geometry' | 'local'>,
  a: readonly [number, number],
  other: Pick<Part, 'geometry' | 'local'>,
  b: readonly [number, number],
): boolean => {
  const first = shadowOf(one);
  const second = shadowOf(other);
  // The area both shadows' boxes cover, in each part's own coordinates.
  const minX = Math.max(first.minX + a[0], second.minX + b[0]);
  const minY = Math.max(first.minY + a[1], second.minY + b[1]);
  const maxX = Math.min(first.maxX + a[0], second.maxX + b[0]);
  const maxY = Math.min(first.maxY + a[1], second.maxY + b[1]);
  if (minX >= maxX || minY >= maxY) return false;
  const near = (shadow: Shadow, at: readonly [number, number]): number[][] => {
    const out: number[][] = [];
    const t = shadow.corners;
    for (let k = 0; k + 5 < t.length; k += 6) {
      const tri = [
        (t[k] ?? 0) + at[0],
        (t[k + 1] ?? 0) + at[1],
        (t[k + 2] ?? 0) + at[0],
        (t[k + 3] ?? 0) + at[1],
        (t[k + 4] ?? 0) + at[0],
        (t[k + 5] ?? 0) + at[1],
      ];
      if (triangleMeetsBox(tri, 0, minX, minY, maxX, maxY)) out.push(tri);
    }
    return out;
  };
  const mine = near(first, a);
  const theirs = near(second, b);
  if (mine.length === 0 || theirs.length === 0) return false;
  // The other's triangles in a grid over the shared area, so each triangle
  // is tested only against those in the cells it reaches.
  const across = Math.max(1, Math.ceil(Math.sqrt(theirs.length)));
  const columns = Math.min(BUCKETS, across);
  const rows = Math.min(BUCKETS, across);
  const width = (maxX - minX) / columns;
  const height = (maxY - minY) / rows;
  const cellsOf = (
    tri: readonly number[],
  ): [number, number, number, number] => {
    const xs = [tri[0] ?? 0, tri[2] ?? 0, tri[4] ?? 0];
    const ys = [tri[1] ?? 0, tri[3] ?? 0, tri[5] ?? 0];
    const clamp = (value: number, most: number): number =>
      Math.min(most - 1, Math.max(0, Math.floor(value)));
    return [
      clamp((Math.min(...xs) - minX) / width, columns),
      clamp((Math.max(...xs) - minX) / width, columns),
      clamp((Math.min(...ys) - minY) / height, rows),
      clamp((Math.max(...ys) - minY) / height, rows),
    ];
  };
  const buckets: number[][] = Array.from({ length: columns * rows }, () => []);
  theirs.forEach((tri, index) => {
    const [left, right, low, high] = cellsOf(tri);
    for (let row = low; row <= high; row += 1)
      for (let column = left; column <= right; column += 1)
        buckets[row * columns + column]?.push(index);
  });
  const tested = new Int32Array(theirs.length).fill(-1);
  for (const [index, tri] of mine.entries()) {
    const [left, right, low, high] = cellsOf(tri);
    for (let row = low; row <= high; row += 1)
      for (let column = left; column <= right; column += 1)
        for (const other of buckets[row * columns + column] ?? []) {
          if (tested[other] === index) continue;
          tested[other] = index;
          const that = theirs[other];
          if (that && !separates(tri, that)) return true;
        }
  }
  return false;
};

/** The most cells a side of the grid the overlap test buckets triangles in. */
const BUCKETS = 128;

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

/**
 * True when two outlines, their parts at `a` and `b` on the bed, may share a
 * cell. Two parts stand anywhere, not on one grid, so a cell of one is laid
 * on the grid of the other within half a cell: each cell of `other` counts
 * with its neighbours, and an overlap is never missed.
 */
export const outlinesMeet = (
  one: Outline,
  a: readonly [number, number],
  other: Outline,
  b: readonly [number, number],
): boolean => {
  const cell = OUTLINE_CELL_MM;
  // Where `other`'s grid starts in `one`'s, in cells, and whether the two
  // grids line up.
  const exact = (b[0] - a[0]) / cell;
  const exactY = (b[1] - a[1]) / cell;
  const aligned =
    Math.abs(exact - Math.round(exact)) < 1e-9 &&
    Math.abs(exactY - Math.round(exactY)) < 1e-9;
  const reach = aligned ? 0 : 1;
  const dx = Math.round(exact) + other.left - one.left;
  const dy = Math.round(exactY) + other.bottom - one.bottom;
  const fromRow = Math.max(0, dy - reach);
  const toRow = Math.min(one.rows, dy + other.rows + reach);
  const fromColumn = Math.max(0, dx - reach);
  const toColumn = Math.min(one.columns, dx + other.columns + reach);
  const at = (row: number, column: number): boolean =>
    row >= 0 &&
    column >= 0 &&
    row < other.rows &&
    column < other.columns &&
    other.cells[row * other.columns + column] === 1;
  for (let row = fromRow; row < toRow; row += 1)
    for (let column = fromColumn; column < toColumn; column += 1) {
      if (!one.cells[row * one.columns + column]) continue;
      for (let up = -reach; up <= reach; up += 1)
        for (let side = -reach; side <= reach; side += 1)
          if (at(row - dy + up, column - dx + side)) return true;
    }
  return false;
};
