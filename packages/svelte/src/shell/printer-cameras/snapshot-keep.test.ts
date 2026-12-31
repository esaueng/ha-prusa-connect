import { describe, expect, it } from 'vitest';

import { keepChoices } from './snapshot-keep';

describe('keepChoices', () => {
  it("shows the server's own week for a camera that says none", () => {
    expect(keepChoices('')).toEqual([
      { value: '24h', days: 1 },
      { value: '', days: 7 },
      { value: '720h', days: 30 },
      { value: '2160h', days: 90 },
      { value: '0', days: 0 },
    ]);
  });

  it.each([
    ['168h0m0s', 7],
    ['0s', 0],
    ['1440m', 1],
  ])('offers %s once, however it was written', (held, days) => {
    const choices = keepChoices(held);

    expect(choices).toHaveLength(5);
    expect(choices).toContainEqual({ value: held, days });
  });

  it('keeps an age it does not offer as a choice of its own', () => {
    expect(keepChoices('72h').at(-1)).toEqual({ value: '72h', days: 3 });
    expect(keepChoices('36h').at(-1)).toEqual({ value: '36h' });
    // The server refuses this one and deletes nothing.
    expect(keepChoices('30d').at(-1)).toEqual({ value: '30d' });
  });
});
