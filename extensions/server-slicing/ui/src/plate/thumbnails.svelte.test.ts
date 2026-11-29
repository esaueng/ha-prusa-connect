import { BoxGeometry, Matrix4 } from 'three';
import { describe, expect, it } from 'vitest';

import { drawPictures, pictureName } from './thumbnails';

const box = new BoxGeometry(20, 20, 20);

/** The pixels of a PNG, as the browser decodes it. */
const pixels = async (png: Uint8Array<ArrayBuffer>) => {
  const bitmap = await createImageBitmap(
    new Blob([png], { type: 'image/png' }),
  );
  const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
  const context = canvas.getContext('2d');
  if (!context) throw new Error('no 2D context');
  context.drawImage(bitmap, 0, 0);
  const data = context.getImageData(0, 0, bitmap.width, bitmap.height).data;
  // The box around every pixel that is not clear.
  let [left, top, right, bottom, drawn] = [
    bitmap.width,
    bitmap.height,
    -1,
    -1,
    0,
  ];
  for (let y = 0; y < bitmap.height; y += 1)
    for (let x = 0; x < bitmap.width; x += 1)
      if ((data[(y * bitmap.width + x) * 4 + 3] ?? 0) > 0) {
        drawn += 1;
        left = Math.min(left, x);
        right = Math.max(right, x);
        top = Math.min(top, y);
        bottom = Math.max(bottom, y);
      }
  return {
    width: bitmap.width,
    height: bitmap.height,
    drawn: drawn / (bitmap.width * bitmap.height),
    frame: { left, top, right, bottom },
  };
};

describe('the pictures of the plate', () => {
  it('draws one PNG of each size the printer asks for, the parts framed on a clear ground', async () => {
    const entries = await drawPictures(
      [
        { geometry: box, matrix: new Matrix4().makeTranslation(100, 100, 10) },
        { geometry: box, matrix: new Matrix4().makeTranslation(140, 100, 10) },
      ],
      [
        { width: 16, height: 16, format: 'qoi' },
        { width: 313, height: 173, format: 'qoi' },
        { width: 300, height: 300, format: 'png' },
      ],
    );

    expect(entries.map((entry) => entry.name)).toEqual([
      pictureName(16, 16),
      pictureName(313, 173),
      pictureName(300, 300),
    ]);

    const [, wide, square] = entries;
    const read = await pixels(wide?.data[0] ?? new Uint8Array());
    expect([read.width, read.height]).toEqual([313, 173]);
    // The parts fill the picture to its margin, which stays clear: the
    // wide picture is bounded by the height of the parts.
    expect(read.drawn).toBeGreaterThan(0.2);
    expect(read.frame.top).toBeGreaterThanOrEqual(10);
    expect(read.frame.top).toBeLessThanOrEqual(16);
    expect(read.frame.bottom).toBeGreaterThanOrEqual(173 - 16);
    expect(read.frame.left).toBeGreaterThan(0);
    expect(read.frame.right).toBeLessThan(312);

    const squared = await pixels(square?.data[0] ?? new Uint8Array());
    expect([squared.width, squared.height]).toEqual([300, 300]);
    // The square picture is bounded by the width of the parts.
    expect(squared.frame.left).toBeGreaterThanOrEqual(20);
    expect(squared.frame.left).toBeLessThanOrEqual(26);
    expect(squared.frame.top).toBeGreaterThan(24);
  });

  it('draws nothing for an empty plate or a printer that asks for no picture', async () => {
    expect(
      await drawPictures([], [{ width: 16, height: 16, format: 'png' }]),
    ).toEqual([]);
    expect(
      await drawPictures([{ geometry: box, matrix: new Matrix4() }], []),
    ).toEqual([]);
  });
});
