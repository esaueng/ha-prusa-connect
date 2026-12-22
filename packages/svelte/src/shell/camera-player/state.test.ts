import { describe, expect, it } from 'vitest';

import { cameraStateOf } from './state';

const NOW = 1_800_000_000_000;

const still = (
  ageMs: number | undefined,
  status: 'shown' | 'silent' | 'empty' = 'shown',
) => ({
  picture:
    ageMs === undefined
      ? undefined
      : { url: 'blob:x', blob: new Blob(), taken: NOW - ageMs },
  status,
  lateAfterMs: 150_000,
});

describe('cameraStateOf', () => {
  it('says how old a still is', () => {
    expect(cameraStateOf(still(12_000), true, undefined, NOW)).toEqual({
      kind: 'taken',
      ageMs: 12_000,
    });
  });

  it('never counts a picture as from the future', () => {
    expect(cameraStateOf(still(-900), true, undefined, NOW)).toEqual({
      kind: 'taken',
      ageMs: 0,
    });
  });

  it('calls the last picture of a camera that does not answer that', () => {
    const last = { kind: 'silent', ageMs: 5000 };

    expect(cameraStateOf(still(5000, 'silent'), true, undefined, NOW)).toEqual(
      last,
    );
  });

  // The server goes on answering with the last picture of a camera that went
  // away, so only its age tells.
  it('calls a picture older than its camera ever leaves the last one', () => {
    expect(cameraStateOf(still(151_000), true, undefined, NOW).kind).toBe(
      'silent',
    );
    // The last frame of a live view, from a camera that keeps no stills.
    expect(cameraStateOf(still(151_000), false, undefined, NOW).kind).toBe(
      'taken',
    );
  });

  it('puts the live view before the still under it', () => {
    for (const phase of ['connecting', 'live', 'reconnecting'] as const) {
      expect(cameraStateOf(still(5000), true, phase, NOW)).toEqual({
        kind: phase,
      });
    }
  });

  it('goes back to the still once the live view failed', () => {
    expect(cameraStateOf(still(9000), true, 'failed', NOW).kind).toBe('taken');
  });

  it('says nothing with no picture, which the words in it say', () => {
    expect(
      cameraStateOf(still(undefined, 'empty'), true, undefined, NOW).kind,
    ).toBe('none');
  });
});
