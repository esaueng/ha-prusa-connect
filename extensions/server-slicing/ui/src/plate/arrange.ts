// Free space on the bed.
//
// A new part or a copy takes the rectangle of its footprint and a gap around
// it, and goes to the free spot nearest the target, on a grid of
// ARRANGE_STEP_MM. Arrange reads each part's true outline instead, the
// shadow its mesh casts on the bed (outline.ts), grown by half the gap: a
// part shaped like an L leaves its corner free, and a second part may stand
// in it. Arrange may also try each part turned in steps about Z, and takes
// the turn whose free spot is nearest.
import type { STLBed } from '../api';
import { type Outline, OUTLINE_CELL_MM, outlinesMeet } from './outline';
import { bedCentre, type PartSize, type Rect } from './part';

/** The grid the search walks. */
export const ARRANGE_STEP_MM = 2;
/** The space kept between two parts. */
export const ARRANGE_GAP_MM = 6;

const overlaps = (a: Rect, b: Rect, gap: number): boolean =>
  a.minX < b.maxX + gap &&
  b.minX < a.maxX + gap &&
  a.minY < b.maxY + gap &&
  b.minY < a.maxY + gap;

/**
 * The centre of the free spot nearest `target` where a part of `size` stands
 * inside the bed and clear of every obstacle, or undefined when there is none.
 */
export const findFree = (
  size: PartSize,
  obstacles: readonly Rect[],
  bed: STLBed,
  target: readonly [number, number] = bedCentre(bed),
): [number, number] | undefined => {
  const lowX = bed.min_x + size.halfX;
  const highX = bed.max_x - size.halfX;
  const lowY = bed.min_y + size.halfY;
  const highY = bed.max_y - size.halfY;
  if (lowX > highX || lowY > highY || size.height > bed.height)
    return undefined;

  // The grid is laid from the target, so a target that is free is taken as
  // it is, and the spots on the edges of the bed are tried too.
  const xs = steps(target[0], lowX, highX);
  const ys = steps(target[1], lowY, highY);
  const spots: [number, number, number][] = [];
  for (const x of xs) {
    for (const y of ys) {
      spots.push([x, y, (x - target[0]) ** 2 + (y - target[1]) ** 2]);
    }
  }
  spots.sort((a, b) => a[2] - b[2]);

  for (const [x, y] of spots) {
    const rect = rectAt([x, y], size);
    if (!obstacles.some((other) => overlaps(rect, other, ARRANGE_GAP_MM)))
      return [x, y];
  }
  return undefined;
};

const steps = (from: number, low: number, high: number): number[] => {
  const start = Math.min(Math.max(from, low), high);
  const out = new Set<number>([low, high, start]);
  for (let at = start - ARRANGE_STEP_MM; at > low; at -= ARRANGE_STEP_MM)
    out.add(at);
  for (let at = start + ARRANGE_STEP_MM; at < high; at += ARRANGE_STEP_MM)
    out.add(at);
  return [...out];
};

/** One way a part may stand: turned by `turn` degrees about Z. */
export interface ArrangeChoice {
  readonly turn: number;
  readonly size: PartSize;
  /** The outline in that turn, grown by half the gap. */
  readonly outline: Outline;
}

export interface ArrangeItem {
  readonly id: string;
  /** The ways the part may stand, the one it stands in now first. */
  readonly choices: readonly ArrangeChoice[];
}

/** A part that stays where it is: its outline, grown by half the gap. */
export interface ArrangeObstacle {
  readonly at: readonly [number, number];
  readonly outline: Outline;
}

/** Where an arranged part goes, and the turn it takes. */
export interface ArrangeSpot {
  readonly at: [number, number];
  readonly turn: number;
}

/** How many cells half the gap is, which each outline grows by. */
export const ARRANGE_GROW = Math.ceil(ARRANGE_GAP_MM / 2 / OUTLINE_CELL_MM);

/** The rectangle an outline covers, its part at `at`. */
const extentOf = (outline: Outline, at: readonly [number, number]): Rect => ({
  minX: at[0] + outline.left * OUTLINE_CELL_MM,
  minY: at[1] + outline.bottom * OUTLINE_CELL_MM,
  maxX: at[0] + (outline.left + outline.columns) * OUTLINE_CELL_MM,
  maxY: at[1] + (outline.bottom + outline.rows) * OUTLINE_CELL_MM,
});

/**
 * The free spot nearest `target` for one way a part may stand, clear of every
 * obstacle's outline, and how far it is from the target.
 */
const freeFor = (
  choice: ArrangeChoice,
  obstacles: readonly ArrangeObstacle[],
  bed: STLBed,
  target: readonly [number, number],
): { at: [number, number]; distance: number } | undefined => {
  const { size } = choice;
  const lowX = bed.min_x + size.halfX;
  const highX = bed.max_x - size.halfX;
  const lowY = bed.min_y + size.halfY;
  const highY = bed.max_y - size.halfY;
  if (lowX > highX || lowY > highY || size.height > bed.height)
    return undefined;
  const spots: [number, number, number][] = [];
  for (const x of steps(target[0], lowX, highX))
    for (const y of steps(target[1], lowY, highY))
      spots.push([x, y, (x - target[0]) ** 2 + (y - target[1]) ** 2]);
  spots.sort((a, b) => a[2] - b[2]);
  const extents = obstacles.map((one) => extentOf(one.outline, one.at));
  for (const [x, y, distance] of spots) {
    const here = extentOf(choice.outline, [x, y]);
    const clear = obstacles.every((one, at) => {
      const other = extents[at];
      if (!other || !overlaps(here, other, 0)) return true;
      return !outlinesMeet(choice.outline, [x, y], one.outline, one.at);
    });
    if (clear) return { at: [x, y], distance };
  }
  return undefined;
};

/**
 * Places each item clear of the fixed outlines and of each other, the
 * largest outline first. With nothing fixed, the items are packed from the
 * front left corner and the group is then moved to the middle of the bed,
 * which leaves more room than packing around the middle. With fixed parts,
 * each item takes the free spot nearest the middle. Of an item's ways to
 * stand, the one whose spot is nearest is taken, and the first of equals. An
 * item with no free spot is named under `unplaced`.
 */
export const arrange = (
  items: readonly ArrangeItem[],
  fixed: readonly ArrangeObstacle[],
  bed: STLBed,
): { placed: Map<string, ArrangeSpot>; unplaced: string[] } => {
  const areaOf = (item: ArrangeItem): number =>
    item.choices[0]?.outline.area ?? 0;
  const order = [...items].sort((a, b) => areaOf(b) - areaOf(a));
  const target: [number, number] =
    fixed.length === 0 ? [bed.min_x, bed.min_y] : bedCentre(bed);
  const taken: ArrangeObstacle[] = [...fixed];
  const placed = new Map<string, ArrangeSpot>();
  const unplaced: string[] = [];
  for (const item of order) {
    let best:
      | { at: [number, number]; distance: number; choice: ArrangeChoice }
      | undefined;
    for (const choice of item.choices) {
      const spot = freeFor(choice, taken, bed, target);
      if (spot && (!best || spot.distance < best.distance))
        best = { ...spot, choice };
    }
    if (!best) {
      unplaced.push(item.id);
      continue;
    }
    placed.set(item.id, { at: best.at, turn: best.choice.turn });
    taken.push({ at: best.at, outline: best.choice.outline });
  }

  if (fixed.length === 0 && placed.size > 0) {
    // The group is centred by the parts' own footprints, so it moves no part
    // off the bed.
    const choices = new Map(
      order.map((item) => [
        item.id,
        item.choices.find((one) => one.turn === placed.get(item.id)?.turn),
      ]),
    );
    let group: Rect | undefined;
    for (const [id, spot] of placed) {
      const size = choices.get(id)?.size;
      if (!size) continue;
      const rect = rectAt(spot.at, size);
      group = group
        ? {
            minX: Math.min(group.minX, rect.minX),
            minY: Math.min(group.minY, rect.minY),
            maxX: Math.max(group.maxX, rect.maxX),
            maxY: Math.max(group.maxY, rect.maxY),
          }
        : rect;
    }
    if (group) {
      const [cx, cy] = bedCentre(bed);
      const dx = cx - (group.minX + group.maxX) / 2;
      const dy = cy - (group.minY + group.maxY) / 2;
      for (const [id, spot] of placed)
        placed.set(id, { ...spot, at: [spot.at[0] + dx, spot.at[1] + dy] });
    }
  }
  return { placed, unplaced };
};

const rectAt = ([x, y]: [number, number], size: PartSize): Rect => ({
  minX: x - size.halfX,
  minY: y - size.halfY,
  maxX: x + size.halfX,
  maxY: y + size.halfY,
});
