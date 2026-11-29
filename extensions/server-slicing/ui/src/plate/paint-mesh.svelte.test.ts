import { BufferGeometry, Float32BufferAttribute } from 'three';
import { describe, expect, it } from 'vitest';

import { paintMeshOf } from './paint-selector';

/**
 * A closed cone of `segments` sides: its apex and the centre of its base
 * are each a corner of `segments` triangles.
 */
const cone = (segments: number): BufferGeometry => {
  const corners: number[] = [];
  for (let at = 0; at < segments; at += 1) {
    const a = (at / segments) * Math.PI * 2;
    const b = (((at + 1) % segments) / segments) * Math.PI * 2;
    const [ax, ay, bx, by] = [
      Math.cos(a),
      Math.sin(a),
      Math.cos(b),
      Math.sin(b),
    ];
    corners.push(0, 0, 10, ax * 5, ay * 5, 0, bx * 5, by * 5, 0);
    corners.push(0, 0, 0, bx * 5, by * 5, 0, ax * 5, ay * 5, 0);
  }
  return new BufferGeometry().setAttribute(
    'position',
    new Float32BufferAttribute(corners, 3),
  );
};

describe('the triangles of a mesh, read for painting', () => {
  it('finds every neighbour of a cone whose apex holds tens of thousands of triangles, in a time that grows with the triangles', () => {
    const started = performance.now();
    const mesh = paintMeshOf(cone(40_000));
    const took = performance.now() - started;
    expect(mesh.count).toBe(80_000);
    // A closed mesh: every side of every triangle has a neighbour.
    expect(mesh.neighbors.every((neighbour) => neighbour >= 0)).toBe(true);
    // A side face's neighbour across its base edge is the base face below.
    expect(mesh.neighbors[1]).toBe(1);
    expect(took).toBeLessThan(1000);
  });
});
