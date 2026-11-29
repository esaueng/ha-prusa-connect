// The STL a plate is saved as: a mirrored part is written with its faces
// looking out, so it encloses its volume and not less than none.
import { BoxGeometry, Matrix4 } from 'three';
import { STLLoader } from 'three/addons/loaders/STLLoader.js';
import { describe, expect, it } from 'vitest';

import { cornersOf, volumeOf } from '../../plate/mesh-cut';
import { makeSTL } from './model';

const volumeOfSTL = async (blob: Blob): Promise<number> =>
  volumeOf(cornersOf(new STLLoader().parse(await blob.arrayBuffer())));

describe('the STL a plate is saved as', () => {
  it.each([
    ['as it is', new Matrix4().makeTranslation(50, 50, 10)],
    [
      'mirrored on X',
      new Matrix4().makeScale(-1, 1, 1).setPosition(50, 50, 10),
    ],
    ['mirrored on two axes', new Matrix4().makeScale(-1, -1, 1)],
    ['mirrored and scaled', new Matrix4().makeScale(2, -1, 0.5)],
  ])('encloses the volume of a part placed %s', async (_, matrix) => {
    const geometry = new BoxGeometry(10, 20, 30);
    const expected = 6000 * Math.abs(matrix.determinant());
    expect(await volumeOfSTL(makeSTL([{ geometry, matrix }]))).toBeCloseTo(
      expected,
      2,
    );
    expect(
      await volumeOfSTL(
        makeSTL([{ geometry: geometry.toNonIndexed(), matrix }]),
      ),
    ).toBeCloseTo(expected, 2);
  });
});
