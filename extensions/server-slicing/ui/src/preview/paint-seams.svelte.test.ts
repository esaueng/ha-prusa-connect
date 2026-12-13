// The seams of a plate the page painted, as the Preview reads them from the
// G-code PrusaSlicer 2.9.2 wrote for it (testdata/README.md). The page
// painted a seam enforcer on the side of one block at X 160, from Y 96 to 104
// and Z 1 to 9, and left the same block beside it unpainted.
import { describe, expect, it } from 'vitest';

import { parseFixture } from './fixtures';

/** The places the outer walls of one block start, by the block's footprint. */
const seamsWithin = (
  points: Float32Array,
  seams: Uint32Array,
  minX: number,
  maxX: number,
): { x: number; y: number; z: number }[] =>
  [...seams]
    .map((segment) => ({
      x: points[segment * 3] ?? 0,
      y: points[segment * 3 + 1] ?? 0,
      z: points[segment * 3 + 2] ?? 0,
    }))
    .filter(
      (seam) =>
        seam.x > minX - 1 && seam.x < maxX + 1 && seam.y > 84 && seam.y < 116,
    );

describe('the seams of a painted plate', () => {
  it('stand where the page painted the seam, and not on the block it left alone', async () => {
    const path = await parseFixture('plate-paint.bgcode');
    const onBrush = (x: number) => (seam: { x: number; y: number }) =>
      Math.abs(seam.x - x) < 0.6 && seam.y > 95 && seam.y < 105;

    const seamed = seamsWithin(path.points, path.seams, 140, 160);
    expect(seamed.length).toBeGreaterThan(25);
    const painted = seamed.filter(onBrush(160));
    // The brush reaches from Z 1 to 9 of the 10 mm block.
    expect(painted.length / seamed.length).toBeGreaterThan(0.75);
    for (const seam of painted) {
      expect(seam.z).toBeGreaterThan(0.5);
      expect(seam.z).toBeLessThan(9.6);
    }

    const plain = seamsWithin(path.points, path.seams, 170, 190);
    expect(plain.length).toBeGreaterThan(25);
    expect(plain.filter(onBrush(190))).toEqual([]);
  });
});
