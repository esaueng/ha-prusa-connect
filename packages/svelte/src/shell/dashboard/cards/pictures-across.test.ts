import { describe, expect, it } from 'vitest';

import { picturesAcross } from './pictures-across';

describe('picturesAcross', () => {
  it('draws pictures at the width they read well at while they fit', () => {
    expect(picturesAcross(4, 1214, 228, 9)).toBe(4);
    expect(picturesAcross(6, 1860, 374, 9)).toBe(7);
  });

  it('draws narrower pictures when a row would be cut off', () => {
    expect(picturesAcross(5, 1214, 228, 9)).toBe(5);
    expect(picturesAcross(12, 1214, 240, 9)).toBe(6);
  });

  it('stops at the narrowest picture that shows something', () => {
    const across = picturesAcross(64, 1214, 228, 9);

    expect((1214 - (across - 1) * 9) / across).toBeGreaterThanOrEqual(140);
  });

  it('draws one picture on a wall narrower than a picture', () => {
    expect(picturesAcross(3, 120, 500, 9)).toBe(1);
    expect(picturesAcross(3, 0, 0, 9)).toBe(1);
  });
});
