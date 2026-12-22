import { describe, expect, it } from 'vitest';

import { pictureName } from './save-picture';

const TAKEN = new Date(2026, 0, 5, 9, 7, 3).getTime();

describe('pictureName', () => {
  it.each([
    ['MK4S Left', 'image/jpeg', 'MK4S-Left_2026-01-05_09-07-03.jpg'],
    ['Dílna #2 / rack', 'image/png', 'Dílna-2-rack_2026-01-05_09-07-03.png'],
    ['../../etc', '', 'etc_2026-01-05_09-07-03.jpg'],
    ['***', 'image/jpeg', 'camera_2026-01-05_09-07-03.jpg'],
  ])('names a picture of %s', (printer, type, expected) => {
    expect(pictureName(printer, TAKEN, type)).toBe(expected);
  });
});
