// The arithmetic of the transform tools, checked against values worked out
// by hand and against the mesh's own corners, read back through the part's
// placement.
import { BoxGeometry, Matrix4, Quaternion, Vector3 } from 'three';
import { describe, expect, it } from 'vitest';

import { orient, type Part, worldMatrix } from './part';
import {
  axisTurn,
  gizmoFrame,
  keepsUp,
  sizeAlongAxes,
  stretchedTo,
  stretchScales,
  turnedBy,
  validScales,
} from './transforms';

/** A part of a box `x` by `y` by `z` mm standing at (100, 100). */
const boxPart = (x: number, y: number, z: number, lift = 0): Part => {
  const geometry = new BoxGeometry(x, y, z).toNonIndexed();
  const rotation = new Matrix4();
  const { local, size } = orient(geometry, rotation);
  return {
    id: 'part-1',
    name: 'box',
    geometry,
    rotation,
    local,
    size,
    x: 100,
    y: 100,
    z: lift,
    scales: [100, 100, 100],
    settings: {},
    modifiers: [],
  };
};

/** The part's box on the bed, read from its mesh's corners. */
const bounds = (part: Part): { min: Vector3; max: Vector3 } => {
  const position = part.geometry.getAttribute('position');
  const matrix = worldMatrix(part);
  const min = new Vector3(Infinity, Infinity, Infinity);
  const max = new Vector3(-Infinity, -Infinity, -Infinity);
  const point = new Vector3();
  for (let i = 0; i < position.count; i += 1) {
    point.fromBufferAttribute(position, i).applyMatrix4(matrix);
    min.min(point);
    max.max(point);
  }
  return { min, max };
};

/** A turn from a seed, so a failing case can be run again. */
const seededTurn = (seed: number): Matrix4 => {
  let state = seed;
  const next = (): number => {
    state = (state * 1103515245 + 12345) % 2 ** 31;
    return state / 2 ** 31;
  };
  return new Matrix4().makeRotationFromQuaternion(
    new Quaternion(
      next() - 0.5,
      next() - 0.5,
      next() - 0.5,
      next() - 0.5,
    ).normalize(),
  );
};

describe('a turn of a part', () => {
  it('keeps the height of a turn about Z and drops a turn about X or Y', () => {
    const part = boxPart(10, 20, 30, 12);
    expect(keepsUp(axisTurn('z', 33))).toBe(true);
    expect(keepsUp(axisTurn('x', 33))).toBe(false);

    const aboutZ = turnedBy(part, axisTurn('z', 90));
    expect(aboutZ.z).toBe(12);
    expect(bounds(aboutZ).min.z).toBeCloseTo(12, 9);
    expect([aboutZ.size.halfX, aboutZ.size.halfY]).toEqual([
      expect.closeTo(10, 9),
      expect.closeTo(5, 9),
    ]);

    for (const axis of ['x', 'y'] as const) {
      const dropped = turnedBy(part, axisTurn(axis, 37));
      expect(dropped.z).toBe(0);
      expect(bounds(dropped).min.z).toBeCloseTo(0, 9);
      // The middle of the footprint stays where it was.
      const { min, max } = bounds(dropped);
      expect((min.x + max.x) / 2).toBeCloseTo(100, 9);
      expect((min.y + max.y) / 2).toBeCloseTo(100, 9);
    }
  });

  it('stands on the bed after any turn, the footprint kept in its place', () => {
    const part = boxPart(12, 7, 31);
    for (let seed = 1; seed <= 200; seed += 1) {
      const turned = turnedBy(part, seededTurn(seed));
      const { min, max } = bounds(turned);
      expect(min.z).toBeCloseTo(0, 6);
      expect((min.x + max.x) / 2).toBeCloseTo(100, 6);
      expect((min.y + max.y) / 2).toBeCloseTo(100, 6);
      expect(max.z - min.z).toBeCloseTo(turned.size.height, 6);
      // A turn scales nothing.
      expect(Math.abs(turned.rotation.determinant())).toBeCloseTo(1, 9);
    }
  });
});

describe('a scale of a part', () => {
  it('scales each axis of its mesh and keeps its lowest point', () => {
    const part = boxPart(10, 20, 30, 4);
    const stretched = stretchedTo(part, [150, 50, 200]);
    expect(stretched.scales).toEqual([150, 50, 200]);
    const { min, max } = bounds(stretched);
    expect([max.x - min.x, max.y - min.y, max.z - min.z]).toEqual([
      expect.closeTo(15, 9),
      expect.closeTo(10, 9),
      expect.closeTo(60, 9),
    ]);
    expect(min.z).toBeCloseTo(4, 9);
    expect(sizeAlongAxes(stretched)).toEqual([
      expect.closeTo(15, 9),
      expect.closeTo(10, 9),
      expect.closeTo(60, 9),
    ]);
  });

  it('scales along the mesh axes of a turned part, not the bed axes', () => {
    // Turned a quarter about Z, the mesh's X axis lies along the bed's Y.
    const part = turnedBy(boxPart(10, 20, 30), axisTurn('z', 90));
    const stretched = stretchedTo(part, [300, 100, 100]);
    const { min, max } = bounds(stretched);
    expect([max.x - min.x, max.y - min.y]).toEqual([
      expect.closeTo(20, 9),
      expect.closeTo(30, 9),
    ]);
    // Each column of the placement is as long as its axis's scale.
    const x = new Vector3();
    const y = new Vector3();
    const z = new Vector3();
    stretched.rotation.extractBasis(x, y, z);
    expect([x.length(), y.length(), z.length()]).toEqual([
      expect.closeTo(3, 9),
      expect.closeTo(1, 9),
      expect.closeTo(1, 9),
    ]);
  });

  it('holds a dragged scale inside the limits and refuses a typed one past them', () => {
    expect(stretchScales([100, 100, 100], [20, 0.001, 1.5])).toEqual([
      1000, 1, 150,
    ]);
    expect(stretchScales([100, 100, 100], [Number.NaN, 1, 1])).toEqual([
      1, 100, 100,
    ]);
    expect(validScales([1, 1000, 50])).toBe(true);
    expect(validScales([0.5, 100, 100])).toBe(false);
    expect(validScales([100, 1001, 100])).toBe(false);
    expect(validScales([100, 100, Number.POSITIVE_INFINITY])).toBe(false);
  });
});

describe('the frame of the transform handles', () => {
  it('stands in the middle of the box and follows the mesh axes', () => {
    const part = stretchedTo(
      turnedBy(boxPart(10, 20, 30, 5), axisTurn('z', 30)),
      [200, 100, 100],
    );
    const { centre, turn } = gizmoFrame(part);
    const { min, max } = bounds(part);
    expect(centre.x).toBeCloseTo((min.x + max.x) / 2, 9);
    expect(centre.y).toBeCloseTo((min.y + max.y) / 2, 9);
    expect(centre.z).toBeCloseTo((min.z + max.z) / 2, 9);
    // The handles' X axis is the mesh's X axis on the bed: 30° round from X.
    const x = new Vector3(1, 0, 0).applyQuaternion(turn);
    expect([x.x, x.y, x.z]).toEqual([
      expect.closeTo(Math.cos(Math.PI / 6), 9),
      expect.closeTo(Math.sin(Math.PI / 6), 9),
      expect.closeTo(0, 9),
    ]);
  });

  it('is a turn for any placement', () => {
    for (let seed = 1; seed <= 100; seed += 1) {
      const part = stretchedTo(
        turnedBy(boxPart(5, 6, 7), seededTurn(seed)),
        [120, 80, 300],
      );
      const { turn } = gizmoFrame(part);
      const columns = [new Vector3(), new Vector3(), new Vector3()] as const;
      part.rotation.extractBasis(...columns);
      for (const [axis, column] of columns.entries()) {
        const along = new Vector3(
          axis === 0 ? 1 : 0,
          axis === 1 ? 1 : 0,
          axis === 2 ? 1 : 0,
        ).applyQuaternion(turn);
        expect(Math.abs(along.dot(column.normalize()))).toBeCloseTo(1, 6);
      }
    }
  });
});
