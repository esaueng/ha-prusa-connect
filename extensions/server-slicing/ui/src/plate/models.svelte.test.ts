import { describe, expect, it } from 'vitest';

import { modelsOf } from './models';

describe('modelsOf', () => {
  it('names each file in Storage once, and none for a file of the computer', () => {
    expect(
      modelsOf([
        { origin: 'local:parts/arm.stl' },
        {},
        { origin: 'usb:a:b/leg.step' },
        { origin: 'local:parts/arm.stl' },
      ]),
    ).toEqual([
      { storage: 'local', path: 'parts/arm.stl' },
      { storage: 'usb', path: 'a:b/leg.step' },
    ]);
  });

  // The server refuses a longer list, and a request that is too large.
  it('leaves out what a request does not take, so the plate is still sliced', () => {
    const many = (length: number) =>
      Array.from({ length: 100 }, (_, at) => ({
        origin: `local:${'ž'.repeat(length)}${String(at)}.stl`,
      }));

    expect(modelsOf(many(1))).toHaveLength(64);

    const long = modelsOf(many(200));
    expect(long.length).toBeGreaterThan(10);
    expect(
      new TextEncoder().encode(JSON.stringify(long)).length,
    ).toBeLessThanOrEqual(8 << 10);
  });
});
