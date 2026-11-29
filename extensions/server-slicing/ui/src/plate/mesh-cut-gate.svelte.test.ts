// The cut's last gate and the cases that reached it: a saddle the plane cuts
// through its middle, a cut along the ceiling and the floor of a sealed
// cavity, and corners a hair off the plane. Whatever the cut answers must be
// two sound solids at the places written, holding the whole volume, or a
// refusal.
import { BoxGeometry } from 'three';
import { mergeVertices } from 'three/addons/utils/BufferGeometryUtils.js';
import { describe, expect, it } from 'vitest';

import {
  cornersOf,
  cutMesh,
  isSoundSolid,
  type MeshPlane,
  volumeOf,
} from './mesh-cut';

const level = (z: number): MeshPlane => ({ normal: [0, 0, 1], offset: z });

/** Corners from a list of points and the triangles that use them. */
const meshOf = (
  points: readonly (readonly [number, number, number])[],
  triangles: readonly (readonly [number, number, number])[],
): Float32Array =>
  Float32Array.from(
    triangles.flatMap((triangle) =>
      triangle.flatMap((index) => [...(points[index] ?? [0, 0, 0])]),
    ),
  );

/**
 * A block 20 mm across whose top is a saddle: on a 3 by 3 grid the middle
 * and the four corners stand at Z 5, the middles of the X sides at 8 and of
 * the Y sides at 2. The bottom is at Z 0.
 */
const saddle = (): Float32Array => {
  const height = (x: number, y: number): number => {
    if (Math.abs(x) === Math.abs(y)) return 5;
    return x === 0 ? 2 : 8;
  };
  const steps = [-10, 0, 10];
  const points: [number, number, number][] = [];
  const top = (i: number, j: number): number => i * 3 + j;
  for (const x of steps)
    for (const y of steps) points.push([x, y, height(x, y)]);
  const bottom = (i: number, j: number): number => 9 + i * 3 + j;
  for (const x of steps) for (const y of steps) points.push([x, y, 0]);
  const triangles: [number, number, number][] = [];
  for (let i = 0; i < 2; i += 1)
    for (let j = 0; j < 2; j += 1) {
      // Each square of the top split on the diagonal through the middle.
      const [a, b, c, d] = [
        top(i, j),
        top(i + 1, j),
        top(i + 1, j + 1),
        top(i, j + 1),
      ];
      const towardMiddle = (i === 0) === (j === 0);
      if (towardMiddle) triangles.push([a, b, c], [a, c, d]);
      else triangles.push([a, b, d], [b, c, d]);
      const [e, f, g, h] = [
        bottom(i, j),
        bottom(i + 1, j),
        bottom(i + 1, j + 1),
        bottom(i, j + 1),
      ];
      triangles.push([e, g, f], [e, h, g]);
    }
  // The four walls, round the edge of the grid.
  const ring: [number, number][] = [
    [0, 0],
    [1, 0],
    [2, 0],
    [2, 1],
    [2, 2],
    [1, 2],
    [0, 2],
    [0, 1],
  ];
  ring.forEach(([i, j], at) => {
    const [ni, nj] = ring[(at + 1) % ring.length] ?? [0, 0];
    triangles.push(
      [top(i, j), bottom(i, j), bottom(ni, nj)],
      [top(i, j), bottom(ni, nj), top(ni, nj)],
    );
  });
  return meshOf(points, triangles);
};

/** A cube of 20 mm at the origin's corner with a sealed cavity from Z 5 to 15. */
const hollow = (): Float32Array => {
  const solid = (size: number, at: number, inward: boolean): Float32Array => {
    const box = new BoxGeometry(size, size, size).translate(at, at, at);
    for (const name of Object.keys(box.attributes))
      if (name !== 'position') box.deleteAttribute(name);
    const corners = cornersOf(mergeVertices(box, 1e-5).toNonIndexed());
    if (inward)
      for (let k = 0; k < corners.length; k += 9)
        for (let axis = 0; axis < 3; axis += 1) {
          const second = corners[k + 3 + axis] ?? 0;
          corners[k + 3 + axis] = corners[k + 6 + axis] ?? 0;
          corners[k + 6 + axis] = second;
        }
    return corners;
  };
  return new Float32Array([...solid(20, 10, false), ...solid(10, 10, true)]);
};

/** A cube split into layers, the middle layer's corners a hair up and down. */
const ruffled = (): Float32Array => {
  const box = new BoxGeometry(20, 20, 20, 4, 4, 4).translate(0, 0, 10);
  for (const name of Object.keys(box.attributes))
    if (name !== 'position') box.deleteAttribute(name);
  const merged = mergeVertices(box, 1e-5);
  const position = merged.getAttribute('position');
  for (let at = 0; at < position.count; at += 1)
    if (Math.abs(position.getZ(at) - 10) < 1e-6)
      position.setZ(at, 10 + (at % 2 === 0 ? 2e-5 : -2e-5));
  return cornersOf(merged.toNonIndexed());
};

const expectSound = (corners: Float32Array, plane: MeshPlane): void => {
  const cut = cutMesh(corners, plane);
  if (typeof cut === 'string') {
    // A refusal is an answer; it is never a broken solid.
    expect(['missed', 'unsound']).toContain(cut);
    return;
  }
  expect(isSoundSolid(cut.above.corners)).toBe(true);
  expect(isSoundSolid(cut.below.corners)).toBe(true);
  const whole = volumeOf(corners);
  expect(
    Math.abs(cut.above.volume + cut.below.volume - whole) / whole,
  ).toBeLessThan(1e-6);
};

describe('the last gate of a cut', () => {
  it('passes the shapes it starts from', () => {
    expect(isSoundSolid(saddle())).toBe(true);
    expect(isSoundSolid(hollow())).toBe(true);
    expect(isSoundSolid(ruffled())).toBe(true);
  });

  it('refuses a corner two fans of triangles share, and a repeated or flat triangle', () => {
    // Two tetrahedra that meet at one corner.
    const points: [number, number, number][] = [
      [0, 0, 0],
      [1, 0, 0],
      [0, 1, 0],
      [0, 0, 1],
      [-1, 0, 0],
      [0, -1, 0],
      [0, 0, -1],
    ];
    const tetra = (a: number, b: number, c: number, d: number) =>
      [
        [a, c, b],
        [a, b, d],
        [b, c, d],
        [c, a, d],
      ] as [number, number, number][];
    const pinched = meshOf(points, [
      ...tetra(0, 1, 2, 3),
      ...tetra(0, 5, 4, 6),
    ]);
    expect(isSoundSolid(pinched)).toBe(false);
    const one = meshOf(points, tetra(0, 1, 2, 3));
    expect(isSoundSolid(one)).toBe(true);
    expect(
      isSoundSolid(new Float32Array([...one, ...one.subarray(0, 9)])),
    ).toBe(false);
    const flat = meshOf(
      [...points, [0.5, 0.5, 0]],
      [...tetra(0, 1, 2, 3), [1, 7, 2]],
    );
    expect(isSoundSolid(flat)).toBe(false);
  });
});

describe('a cut through what reached the gate', () => {
  it('cuts a saddle through its middle into sound solids', () => {
    expectSound(saddle(), level(5));
    const cut = cutMesh(saddle(), level(5));
    expect(cut).not.toBe('unsound');
  });

  it.each([5, 15])('cuts a hollow cube along its cavity at Z %d', (z) => {
    const cut = cutMesh(hollow(), level(z));
    if (typeof cut === 'string') throw new Error(cut);
    expect(isSoundSolid(cut.above.corners)).toBe(true);
    expect(isSoundSolid(cut.below.corners)).toBe(true);
    expect(cut.above.volume + cut.below.volume).toBeCloseTo(7000, 3);
  });

  it('cuts corners a hair off the plane into caps that hold the whole volume', () => {
    const cut = cutMesh(ruffled(), level(10));
    if (typeof cut === 'string') throw new Error(cut);
    expect(isSoundSolid(cut.above.corners)).toBe(true);
    expect(isSoundSolid(cut.below.corners)).toBe(true);
    const whole = volumeOf(ruffled());
    expect(
      Math.abs(cut.above.volume + cut.below.volume - whole) / whole,
    ).toBeLessThan(1e-6);
  });
});
