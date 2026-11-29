// A part's true outline on the bed, and Arrange by it: an L-shaped part
// leaves its corner free, so a cube fits in it, a bar too long for the bed
// fits once it may be turned, and no two arranged parts ever meet.
import { BoxGeometry, type BufferGeometry } from 'three';
import { describe, expect, it } from 'vitest';

import { ARRANGE_GAP_MM } from './arrange';
import { cornersOf, geometryOf } from './mesh-cut';
import { grown, outlineOf, outlinesMeet } from './outline';
import { insideBed } from './part';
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
