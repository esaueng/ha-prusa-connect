// The plane cut and the split, checked as properties over many planes and
// shapes: each piece is closed, the two pieces hold the whole volume, and a
// triangle the plane does not cross keeps its corners in their order. The
// shapes are a box, a ring with a hole through it, a star that is not
// convex, a frame cut where its corners stand, a ball and a torus.
import {
  BoxGeometry,
  type BufferGeometry,
  ExtrudeGeometry,
  IcosahedronGeometry,
  Path,
  Shape,
  TorusGeometry,
} from 'three';
import { mergeVertices } from 'three/addons/utils/BufferGeometryUtils.js';
import { describe, expect, it } from 'vitest';

import {
  cornersOf,
  cutMesh,
  isClosed,
  type MeshPlane,
  piecesOf,
  volumeOf,
  weld,
} from './mesh-cut';

/** A mesh with its corners joined and no index, as an STL reader gives it. */
const closed = (geometry: BufferGeometry): Float32Array => {
  for (const name of Object.keys(geometry.attributes))
    if (name !== 'position') geometry.deleteAttribute(name);
  const merged = mergeVertices(geometry, 1e-5);
  const corners = cornersOf(merged.toNonIndexed());
  geometry.dispose();
  merged.dispose();
  return corners;
};

const box = (): Float32Array =>
  closed(new BoxGeometry(20, 30, 40).toNonIndexed());

/** A square frame with a square hole through it, cut into layers of 5 mm. */
const frame = (): Float32Array => {
  const outline = new Shape()
    .moveTo(0, 0)
    .lineTo(40, 0)
    .lineTo(40, 40)
    .lineTo(0, 40)
    .lineTo(0, 0);
  outline.holes.push(
    new Path().moveTo(10, 10).lineTo(10, 30).lineTo(30, 30).lineTo(30, 10),
  );
  return closed(
    new ExtrudeGeometry(outline, { depth: 20, steps: 4, bevelEnabled: false }),
  );
};

/** A five-pointed star, which is not convex, 12 mm tall. */
const star = (): Float32Array => {
  const outline = new Shape();
  for (let at = 0; at < 10; at += 1) {
    const radius = at % 2 === 0 ? 20 : 8;
    const angle = (at * Math.PI) / 5;
    const x = radius * Math.cos(angle);
    const y = radius * Math.sin(angle);
    if (at === 0) outline.moveTo(x, y);
    else outline.lineTo(x, y);
  }
  return closed(
    new ExtrudeGeometry(outline, { depth: 12, steps: 1, bevelEnabled: false }),
  );
};

const ball = (): Float32Array => closed(new IcosahedronGeometry(15, 3));

const torus = (): Float32Array => closed(new TorusGeometry(20, 6, 16, 32));

/** The piece's corners joined again, so its edges can be counted. */
const isClosedPiece = (corners: Float32Array): boolean =>
  isClosed(weld(corners).triangles);

const plane = (
  normal: [number, number, number],
  point: [number, number, number],
): MeshPlane => {
  const length = Math.hypot(...normal);
  const unit = normal.map((one) => one / length) as [number, number, number];
  return {
    normal: unit,
    offset: unit[0] * point[0] + unit[1] * point[1] + unit[2] * point[2],
  };
};

/** A plane through the box of a mesh, from a seed, so a case can be run again. */
const seededPlane = (seed: number, corners: Float32Array): MeshPlane => {
  let state = seed;
  const next = (): number => {
    state = (state * 1103515245 + 12345) % 2 ** 31;
    return state / 2 ** 31;
  };
  const min = [Infinity, Infinity, Infinity];
  const max = [-Infinity, -Infinity, -Infinity];
  for (let at = 0; at < corners.length; at += 1) {
    const axis = at % 3;
    min[axis] = Math.min(min[axis] ?? 0, corners[at] ?? 0);
    max[axis] = Math.max(max[axis] ?? 0, corners[at] ?? 0);
  }
  const point = [0, 1, 2].map(
    (axis) =>
      (min[axis] ?? 0) +
      ((max[axis] ?? 0) - (min[axis] ?? 0)) * (0.15 + 0.7 * next()),
  ) as [number, number, number];
  return plane([next() - 0.5, next() - 0.5, next() - 0.5 + 1e-3], point);
};

const SHAPES: [string, () => Float32Array][] = [
  ['a box', box],
  ['a frame with a hole', frame],
  ['a star', star],
  ['a ball', ball],
  ['a torus', torus],
];

describe('a cut by a plane', () => {
  it.each(SHAPES)(
    'closes both pieces of %s and keeps its volume',
    (_, make) => {
      const corners = make();
      expect(isClosedPiece(corners)).toBe(true);
      const whole = volumeOf(corners);
      expect(whole).toBeGreaterThan(0);
      let cuts = 0;
      for (let seed = 1; seed <= 40; seed += 1) {
        const cut = cutMesh(corners, seededPlane(seed, corners));
        // A plane through the box may still miss a shape with a hole.
        if (cut === 'missed') continue;
        expect(cut, `seed ${String(seed)}`).not.toBeTypeOf('string');
        if (typeof cut === 'string') continue;
        cuts += 1;
        expect(isClosedPiece(cut.above.corners), `seed ${String(seed)}`).toBe(
          true,
        );
        expect(isClosedPiece(cut.below.corners), `seed ${String(seed)}`).toBe(
          true,
        );
        expect(cut.above.volume).toBeGreaterThan(0);
        expect(cut.below.volume).toBeGreaterThan(0);
        expect(
          Math.abs(cut.above.volume + cut.below.volume - whole) / whole,
          `seed ${String(seed)}`,
        ).toBeLessThan(1e-5);
      }
      expect(cuts).toBeGreaterThan(30);
    },
  );

  it('cuts a box level into the volumes worked out by hand', () => {
    const corners = box();
    // The box stands from Z -20 to 20; the plane is 8 mm above its middle.
    const cut = cutMesh(corners, plane([0, 0, 1], [0, 0, 8]));
    if (typeof cut === 'string') throw new Error(cut);
    expect(cut.above.volume).toBeCloseTo(20 * 30 * 12, 2);
    expect(cut.below.volume).toBeCloseTo(20 * 30 * 28, 2);
    // Each side face of the box is two triangles and the plane splits all
    // eight; the top and the bottom stay whole on their own sides.
    expect(cut.split.size).toBe(8);
    expect([...cut.above.sources].filter((one) => one >= 0)).toHaveLength(2);
    expect([...cut.below.sources].filter((one) => one >= 0)).toHaveLength(2);
  });

  it('keeps each whole triangle as it was, its corners in their order', () => {
    const corners = ball();
    const cut = cutMesh(corners, plane([0.2, -0.3, 1], [1, 2, 3]));
    if (typeof cut === 'string') throw new Error(cut);
    for (const piece of [cut.above, cut.below])
      piece.sources.forEach((source, at) => {
        if (source < 0) return;
        expect(cut.split.has(source)).toBe(false);
        for (let k = 0; k < 9; k += 1)
          expect(piece.corners[at * 9 + k]).toBe(corners[source * 9 + k]);
      });
    const kept =
      [...cut.above.sources].filter((one) => one >= 0).length +
      [...cut.below.sources].filter((one) => one >= 0).length;
    expect(kept + cut.split.size).toBe(corners.length / 9);
  });

  it('caps a ring cut across its hole with a cap that has a hole', () => {
    const corners = frame();
    // Level, the frame's section is a square with a square hole: 1200 mm².
    const cut = cutMesh(corners, plane([0, 0, 1], [0, 0, 7]));
    if (typeof cut === 'string') throw new Error(cut);
    expect(cut.below.volume).toBeCloseTo(1200 * 7, 1);
    expect(cut.above.volume).toBeCloseTo(1200 * 13, 1);
  });

  it('cuts along a ring of corners without splitting a triangle', () => {
    // The frame has corners at every 5 mm of its height, so a cut at 10 mm
    // runs along a whole ring of its edges.
    const corners = frame();
    const cut = cutMesh(corners, plane([0, 0, 1], [0, 0, 10]));
    if (typeof cut === 'string') throw new Error(cut);
    expect(isClosedPiece(cut.above.corners)).toBe(true);
    expect(isClosedPiece(cut.below.corners)).toBe(true);
    expect(cut.split.size).toBe(0);
    expect(cut.below.volume).toBeCloseTo(1200 * 10, 3);
    expect(cut.above.volume).toBeCloseTo(1200 * 10, 3);
    // Every triangle of the frame is on one side, whole.
    const kept = [...cut.above.sources, ...cut.below.sources].filter(
      (one) => one >= 0,
    );
    expect(kept.sort((a, b) => a - b)).toEqual(
      Array.from({ length: corners.length / 9 }, (_, at) => at),
    );
  });

  it('cuts through a corner of a box on the diagonal and splits only what it crosses', () => {
    const corners = box();
    // The plane x = y runs along two vertical edges of the box.
    const cut = cutMesh(corners, plane([1, -1, 0], [0, 0, 0]));
    if (typeof cut === 'string') throw new Error(cut);
    expect(isClosedPiece(cut.above.corners)).toBe(true);
    expect(isClosedPiece(cut.below.corners)).toBe(true);
    expect(cut.above.volume + cut.below.volume).toBeCloseTo(24000, 2);
  });

  it('cuts every volume of a mesh of several on its own', () => {
    const one = box();
    const two = box().map((value, at) => (at % 3 === 0 ? value + 50 : value));
    const corners = new Float32Array([...one, ...two]);
    const count = one.length / 9;
    const cut = cutMesh(corners, plane([0, 0, 1], [0, 0, 0]), [
      [0, count - 1],
      [count, 2 * count - 1],
    ]);
    if (typeof cut === 'string') throw new Error(cut);
    expect(cut.above.volumes).toHaveLength(2);
    for (const range of [...cut.above.volumes, ...cut.below.volumes]) {
      if (!range) throw new Error('a volume was lost');
      const [first, last] = range;
      const part = cut.above.corners.subarray(first * 9, (last + 1) * 9);
      expect(part.length).toBeGreaterThan(0);
    }
    expect(cut.above.volume).toBeCloseTo(20 * 30 * 20 * 2, 1);
  });

  it('refuses a mesh that is not closed, and a plane that misses it', () => {
    const corners = box();
    expect(cutMesh(corners.subarray(9), plane([0, 0, 1], [0, 0, 0]))).toBe(
      'open',
    );
    expect(cutMesh(corners, plane([0, 0, 1], [0, 0, 25]))).toBe('missed');
    expect(cutMesh(corners, plane([0, 0, 1], [0, 0, -20]))).toBe('missed');
    expect(cutMesh(corners, plane([0, 0, 1], [0, 0, 20]))).toBe('missed');
  });
});

describe('a cut far from the origin', () => {
  /** A cube of 20 mm split into 4 by 4 by 4, moved to `at`. */
  const subdivided = (at: readonly [number, number, number]): Float32Array =>
    closed(new BoxGeometry(20, 20, 20, 4, 4, 4).translate(...at));

  it.each([
    [
      [100, 100, 100],
      [0.3, 0.2, 1],
      [100, 100, 100],
    ],
    [
      [137.3, 137.3, 137.3],
      [0.3, 0.2, 1],
      [142.3, 139.8, 137.3],
    ],
    [
      [137.3, 137.3, 137.3],
      [1, 2, 3],
      [137.3, 137.3, 137.3],
    ],
    [
      [137.3, 137.3, 137.3],
      [1, 1, 1],
      [137.3, 137.3, 137.3],
    ],
  ] as const)(
    'closes both halves of a tilted cut through a subdivided cube at %j, at the places written',
    (at, normal, point) => {
      const corners = subdivided(at);
      const cut = cutMesh(corners, plane([...normal], [...point]));
      if (typeof cut === 'string') throw new Error(cut);
      expect(isClosedPiece(cut.above.corners)).toBe(true);
      expect(isClosedPiece(cut.below.corners)).toBe(true);
    },
  );

  it.each(SHAPES)(
    'closes both pieces of %s moved far from the origin, at the places written',
    (_, make) => {
      for (let seed = 1; seed <= 30; seed += 1) {
        const offset = [
          ((seed * 37) % 300) - 150 + 0.123,
          ((seed * 53) % 300) - 150 + 0.456,
          ((seed * 71) % 200) + 0.789,
        ];
        const corners = make().map(
          (value, at) => value + (offset[at % 3] ?? 0),
        );
        // A plane through the box anywhere, and one of the same tilt
        // through a corner, where the rounding of the places written bites.
        const anywhere = seededPlane(seed, corners);
        const at = ((seed * 9) % (corners.length / 3)) * 3;
        const through: MeshPlane = {
          normal: anywhere.normal,
          offset:
            anywhere.normal[0] * (corners[at] ?? 0) +
            anywhere.normal[1] * (corners[at + 1] ?? 0) +
            anywhere.normal[2] * (corners[at + 2] ?? 0),
        };
        for (const one of [anywhere, through]) {
          const cut = cutMesh(corners, one);
          if (cut === 'missed') continue;
          expect(cut, `seed ${String(seed)}`).not.toBeTypeOf('string');
          if (typeof cut === 'string') continue;
          expect(isClosedPiece(cut.above.corners), `seed ${String(seed)}`).toBe(
            true,
          );
          expect(isClosedPiece(cut.below.corners), `seed ${String(seed)}`).toBe(
            true,
          );
          // A plane through a corner may cut outlines that touch there; each
          // is capped, so the two pieces still hold the whole.
          const whole = volumeOf(corners);
          expect(
            Math.abs(cut.above.volume + cut.below.volume - whole) / whole,
            `seed ${String(seed)}`,
          ).toBeLessThan(1e-4);
        }
      }
    },
  );
});

describe('a split into pieces', () => {
  it('finds the pieces that share no edge, in the order of their first triangle', () => {
    const one = box();
    const two = star().map((value, at) => (at % 3 === 0 ? value + 60 : value));
    const corners = new Float32Array([...one, ...two]);
    const pieces = piecesOf(corners);
    expect(pieces).toHaveLength(2);
    expect(pieces[0]?.[0]).toBe(0);
    expect(pieces[0]).toHaveLength(one.length / 9);
    expect(pieces[1]).toHaveLength(two.length / 9);
    expect(piecesOf(torus())).toHaveLength(1);
  });
});
