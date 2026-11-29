// A part's true outline on the bed, and Arrange by it: an L-shaped part
// leaves its corner free, so a cube fits in it, a bar too long for the bed
// fits once it may be turned, and no two arranged parts ever meet.
import {
  BoxGeometry,
  type BufferGeometry,
  TorusGeometry,
  Vector3,
} from 'three';
import { describe, expect, it } from 'vitest';

import { ARRANGE_GAP_MM } from './arrange';
import { cornersOf, geometryOf } from './mesh-cut';
import { grown, outlineOf, outlinesMeet } from './outline';
import { insideBed, type Part, worldMatrix } from './part';
import { Plate } from './plate.svelte';

const boxAt = (
  size: [number, number, number],
  at: [number, number, number],
): Float32Array =>
  cornersOf(new BoxGeometry(...size).toNonIndexed().translate(...at));

/** An L 60 mm across each way, its arms 15 mm wide and 10 mm tall. */
const ell = (): BufferGeometry =>
  geometryOf(
    new Float32Array([
      ...boxAt([60, 15, 10], [30, 7.5, 5]),
      ...boxAt([15, 45, 10], [7.5, 37.5, 5]),
    ]),
  );

const plateWith = (
  bed: { max_x: number; max_y: number },
  ...meshes: BufferGeometry[]
): Plate => {
  const plate = new Plate(() => ({
    min_x: 0,
    min_y: 0,
    height: 100,
    ...bed,
  }));
  for (const geometry of meshes)
    plate.add({ parts: [{ geometry }], preservePlacement: false }, 'part.stl');
  return plate;
};

describe('the outline of a part', () => {
  it('covers the shadow of an L and leaves its corner free', () => {
    const plate = plateWith({ max_x: 200, max_y: 200 }, ell());
    const [part] = plate.parts;
    if (!part) throw new Error('no part');
    const outline = outlineOf(part);
    expect([outline.columns, outline.rows]).toEqual([60, 60]);
    // 60 × 15 and 15 × 45 mm, a cell a square millimetre.
    expect(outline.area).toBe(60 * 15 + 15 * 45);
    // A cube of 20 mm in the corner, 10 mm clear of each arm.
    const cube = plateWith(
      { max_x: 200, max_y: 200 },
      geometryOf(boxAt([20, 20, 10], [0, 0, 5])),
    ).parts[0];
    if (!cube) throw new Error('no cube');
    const corner: [number, number] = [part.x + 10, part.y + 10];
    expect(
      outlinesMeet(outline, [part.x, part.y], outlineOf(cube), corner),
    ).toBe(false);
    expect(
      outlinesMeet(outline, [part.x, part.y], outlineOf(cube), [
        part.x - 20,
        part.y - 20,
      ]),
    ).toBe(true);
  });

  it('grows by whole cells on every side', () => {
    const plate = plateWith(
      { max_x: 200, max_y: 200 },
      geometryOf(boxAt([10, 4, 2], [0, 0, 1])),
    );
    const [part] = plate.parts;
    if (!part) throw new Error('no part');
    const wider = grown(outlineOf(part), 3);
    expect([wider.columns, wider.rows]).toEqual([16, 10]);
    expect(wider.area).toBe(16 * 10);
  });
});

describe('Arrange by outline', () => {
  it('stands a cube in the corner of an L, where its box would not fit', () => {
    // The bed is 66 mm square: the L and the gap, and no room beside it.
    const plate = plateWith(
      { max_x: 66, max_y: 66 },
      ell(),
      geometryOf(boxAt([20, 20, 10], [0, 0, 5])),
    );
    expect(plate.arrange('all')).toBe(0);
    for (const part of plate.parts)
      expect(
        insideBed(part, {
          min_x: 0,
          min_y: 0,
          max_x: 66,
          max_y: 66,
          height: 100,
        }),
      ).toBe(true);
    expect(plate.overlapping).toEqual([]);
    const [l, cube] = plate.parts;
    if (!l || !cube) throw new Error('no parts');
    expect(
      outlinesMeet(grown(outlineOf(l), 2), [l.x, l.y], outlineOf(cube), [
        cube.x,
        cube.y,
      ]),
    ).toBe(false);
  });

  it('turns a bar too long for the bed when it may, and moves nothing when it may not', () => {
    const plate = plateWith(
      { max_x: 80, max_y: 120 },
      geometryOf(boxAt([90, 10, 10], [0, 0, 5])),
    );
    const before = plate.parts;
    expect(plate.arrange('all')).toBe(1);
    expect(plate.parts).toBe(before);
    expect(plate.arrange('all', true)).toBe(0);
    const [bar] = plate.parts;
    expect(bar?.size.halfY).toBeCloseTo(45, 6);
    expect(plate.outside).toEqual([]);
    plate.undo();
    expect(plate.parts).toBe(before);
  });

  it('leaves no two arranged parts meeting, whatever their shapes', () => {
    const meshes = [
      ell(),
      ell(),
      geometryOf(boxAt([30, 12, 8], [0, 0, 4])),
      geometryOf(boxAt([14, 14, 30], [0, 0, 15])),
      ell(),
      geometryOf(boxAt([40, 6, 6], [0, 0, 3])),
    ];
    const plate = plateWith({ max_x: 250, max_y: 210 }, ...meshes);
    for (const turn of [false, true]) {
      expect(plate.arrange('all', turn)).toBe(0);
      const parts = plate.parts;
      for (const [at, one] of parts.entries())
        for (const other of parts.slice(at + 1))
          expect(
            outlinesMeet(
              grown(outlineOf(one), Math.floor(ARRANGE_GAP_MM / 2) - 1),
              [one.x, one.y],
              outlineOf(other),
              [other.x, other.y],
            ),
          ).toBe(false);
      expect(plate.outside).toEqual([]);
    }
  });
});

describe('an outline never hides an overlap', () => {
  /** A plate of boxes, each `size` across, placed with the file's place. */
  const boxes = (...placed: [number, number, number][]): Plate => {
    const plate = new Plate(() => ({
      min_x: 0,
      min_y: 0,
      max_x: 250,
      max_y: 210,
      height: 100,
    }));
    for (const [size, x, y] of placed)
      plate.add(
        {
          parts: [{ geometry: geometryOf(boxAt([size, size, 10], [x, y, 5])) }],
          preservePlacement: true,
        },
        'box.stl',
      );
    return plate;
  };

  it('finds an overlap of 0.2 mm between parts placed off the grid', () => {
    // Two boxes of 10 mm whose sides overlap by 0.2 mm at X 110.2 to 110.4.
    const plate = boxes([10, 105.4, 100.3], [10, 115.2, 100.3]);
    const [one, two] = plate.parts;
    if (!one || !two) throw new Error('no parts');
    expect(
      outlinesMeet(outlineOf(one), [one.x, one.y], outlineOf(two), [
        two.x,
        two.y,
      ]),
    ).toBe(true);
    expect(plate.overlapping).toHaveLength(2);
  });

  it('warns of no overlap between parts 0.2 mm apart', () => {
    const plate = boxes([10, 105.4, 100.3], [10, 115.6, 100.3]);
    expect(plate.overlapping).toEqual([]);
  });

  it('keeps the whole gap between parts arranged round one that stands off the grid', () => {
    for (let seed = 30; seed <= 55; seed += 1) {
      let state = seed;
      const next = (): number => {
        state = (state * 1103515245 + 12345) % 2 ** 31;
        return state / 2 ** 31;
      };
      const plate = boxes();
      for (let k = 0; k < 8; k += 1)
        plate.add(
          {
            parts: [
              {
                geometry: geometryOf(
                  boxAt(
                    [5 + next() * 30, 5 + next() * 30, 10],
                    [20 + k * 25, 100, 5],
                  ),
                ),
              },
            ],
            preservePlacement: true,
          },
          'box.stl',
        );
      const fixed = plate.parts[0]?.id ?? '';
      plate.place(fixed, { x: 125.37 + next() * 3, y: 105.21 + next() * 3 });
      plate.selectAll();
      plate.press(fixed, true);
      for (const turn of [false, true]) {
        if (plate.arrange('selection', turn) !== 0) continue;
        expect(
          nearestGap(plate.parts),
          `seed ${String(seed)}`,
        ).toBeGreaterThanOrEqual(ARRANGE_GAP_MM - 1e-6);
      }
    }
  });
});

/** The shadow of a part's mesh on the bed, three corners a triangle. */
const shadowOf = (part: Part): [number, number][] => {
  const position = part.geometry.getAttribute('position');
  const matrix = worldMatrix(part);
  const point = new Vector3();
  const out: [number, number][] = [];
  for (let at = 0; at < position.count; at += 1) {
    point.fromBufferAttribute(position, at).applyMatrix4(matrix);
    out.push([point.x, point.y]);
  }
  return out;
};

const toSegment = (
  point: readonly [number, number],
  a: readonly [number, number],
  b: readonly [number, number],
): number => {
  const dx = b[0] - a[0];
  const dy = b[1] - a[1];
  const share = Math.max(
    0,
    Math.min(
      1,
      ((point[0] - a[0]) * dx + (point[1] - a[1]) * dy) /
        (dx * dx + dy * dy || 1),
    ),
  );
  return Math.hypot(point[0] - a[0] - share * dx, point[1] - a[1] - share * dy);
};

/**
 * The least distance between the shadows of two parts that do not overlap,
 * from each corner of one to each side of the other's triangles.
 */
const nearestGap = (parts: readonly Part[]): number => {
  const shadows = parts.map(shadowOf);
  let nearest = Infinity;
  shadows.forEach((one, at) => {
    for (const other of shadows.slice(at + 1))
      for (const [sides, corners] of [
        [one, other],
        [other, one],
      ] as const)
        for (let t = 0; t + 2 < sides.length; t += 3)
          for (let e = 0; e < 3; e += 1) {
            const a = sides[t + e];
            const b = sides[t + ((e + 1) % 3)];
            if (!a || !b) continue;
            for (const corner of corners)
              nearest = Math.min(nearest, toSegment(corner, a, b));
          }
  });
  return nearest;
};

describe('the overlap warning on large parts', () => {
  /** A ring lying flat: 17,408 triangles, `radius` to the middle of its tube. */
  const ring = (radius: number): BufferGeometry => {
    const torus = new TorusGeometry(radius, 5, 64, 136);
    for (const name of Object.keys(torus.attributes))
      if (name !== 'position') torus.deleteAttribute(name);
    return torus.toNonIndexed().translate(125, 105, 5);
  };

  const nested = (): Plate => {
    const plate = new Plate(() => ({
      min_x: 0,
      min_y: 0,
      max_x: 250,
      max_y: 210,
      height: 100,
    }));
    // The inner ring reaches 24.5 mm from the middle and the outer ring's
    // hole 25 mm, so their outlines share cells and their shadows do not.
    for (const geometry of [ring(30), ring(19.5)])
      plate.add({ parts: [{ geometry }], preservePlacement: true }, 'ring.stl');
    return plate;
  };

  it('reads two nested rings of 17,000 triangles quickly, and finds no overlap', () => {
    const plate = nested();
    const id = plate.parts[1]?.id ?? '';
    expect(plate.overlapping).toEqual([]);
    const started = performance.now();
    plate.place(id, { x: 125.3 });
    expect(plate.overlapping).toEqual([]);
    plate.place(id, { x: 126 });
    expect(plate.overlapping).toHaveLength(2);
    expect(performance.now() - started).toBeLessThan(500);
  });

  it('waits for a drag to end before it reads the overlap again', () => {
    const plate = nested();
    const id = plate.parts[1]?.id ?? '';
    plate.press(id, false);
    plate.beginMove();
    const started = performance.now();
    for (let step = 1; step <= 20; step += 1) {
      plate.moveBy(step * 0.1, 0);
      // The warning is the plate's as it was when the drag began.
      expect(plate.overlapping).toEqual([]);
    }
    expect(performance.now() - started).toBeLessThan(200);
    plate.endMove();
    expect(plate.overlapping).toHaveLength(2);
  });
});
