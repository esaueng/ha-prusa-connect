import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { CameraStill, type CameraStillOptions } from './camera-still.svelte';
import type { StillAnswer } from './services/cameras';
import { fakeVisibility } from './stubs';

const PACE = 2000;

/** One picture the camera took `age` milliseconds ago. */
const picture = (stamp = 'one', age = 0): StillAnswer => ({
  blob: new Blob([stamp]),
  taken: Date.now() - age,
  stamp,
});

/**
 * A still whose reads the test answers. Each entry of `answers` serves one
 * read, and the last serves every read after it.
 */
const stillOf = (
  answers: (
    signal: AbortSignal,
  ) => StillAnswer | undefined | Error | Promise<StillAnswer>,
  options: Partial<CameraStillOptions> = {},
): { still: CameraStill; reads: number[] } => {
  const reads: number[] = [];
  const still = new CameraStill(
    async (signal) => {
      reads.push(Date.now());
      const answer = await answers(signal);
      if (answer instanceof Error) throw answer;

      return answer;
    },
    { paceMs: () => PACE, decode: () => Promise.resolve(), ...options },
  );

  return { still, reads };
};

const REFUSED = new Error('the camera does not answer');

describe('CameraStill', () => {
  beforeEach(() => {
    vi.useFakeTimers({ now: 1_800_000_000_000 });
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('starts with nothing, and asks nothing until a pane holds it', async () => {
    const { still, reads } = stillOf(() => picture());

    await vi.advanceTimersByTimeAsync(10_000);

    expect(reads).toHaveLength(0);
    expect(still.picture).toBeUndefined();
    expect(still.status).toBe('waiting');
  });

  it('shows a picture with the time it was taken', async () => {
    const { still } = stillOf(() => picture('one', 40_000));

    still.hold();
    await vi.advanceTimersByTimeAsync(0);

    expect(still.status).toBe('shown');
    expect(Date.now() - (still.picture?.taken ?? 0)).toBe(40_000);
  });

  // A picture that takes longer than the pace still arrives, and no second
  // download starts beside it.
  it('waits for a slow picture rather than dropping it', async () => {
    const { still, reads } = stillOf(
      () =>
        new Promise((resolve) => {
          setTimeout(() => {
            resolve(picture());
          }, 7000);
        }),
    );

    still.hold();
    await vi.advanceTimersByTimeAsync(6900);
    expect(reads).toHaveLength(1);
    expect(still.status).toBe('waiting');

    await vi.advanceTimersByTimeAsync(200);
    expect(still.status).toBe('shown');
    expect(reads).toHaveLength(2);
  });

  it('gives a read that never ends up, and tries again', async () => {
    const { still, reads } = stillOf(
      (signal) =>
        new Promise((_resolve, reject) => {
          signal.addEventListener('abort', () => {
            reject(REFUSED);
          });
        }),
    );

    still.hold();
    await vi.advanceTimersByTimeAsync(29_000);
    expect(still.status).toBe('waiting');
    await vi.advanceTimersByTimeAsync(1500);
    expect(still.status).toBe('silent');
    await vi.advanceTimersByTimeAsync(5000);
    expect(reads).toHaveLength(2);
  });

  it('tells a camera that sent nothing from one that does not answer', async () => {
    const empty = stillOf(() => undefined).still;
    const silent = stillOf(() => REFUSED).still;

    empty.hold();
    silent.hold();
    await vi.advanceTimersByTimeAsync(0);

    expect(empty.status).toBe('empty');
    expect(silent.status).toBe('silent');
  });

  it('keeps the last picture when reads fail, and says so after two', async () => {
    let answer: StillAnswer | Error = picture('one');
    const { still } = stillOf(() => answer);
    still.hold();
    await vi.advanceTimersByTimeAsync(0);
    const shown = still.picture;

    answer = REFUSED;
    await vi.advanceTimersByTimeAsync(PACE);
    expect(still.status).toBe('shown');
    await vi.advanceTimersByTimeAsync(4 * PACE);
    expect(still.status).toBe('silent');
    expect(still.picture).toBe(shown);

    answer = picture('two');
    await vi.advanceTimersByTimeAsync(30_000);
    expect(still.status).toBe('shown');
    expect(still.picture).not.toBe(shown);
  });

  it('keeps the last picture when a new one cannot be drawn', async () => {
    let broken = false;
    const { still } = stillOf(() => picture(), {
      decode: () => (broken ? Promise.reject(REFUSED) : Promise.resolve()),
    });
    still.hold();
    await vi.advanceTimersByTimeAsync(0);
    const shown = still.picture;

    broken = true;
    await vi.advanceTimersByTimeAsync(PACE);

    expect(still.picture).toBe(shown);
  });

  it('asks a camera that does not answer less and less often', async () => {
    const { still, reads } = stillOf(() => REFUSED);

    still.hold();
    await vi.advanceTimersByTimeAsync(5 * 60_000);

    // 4 s, 8 s, 16 s, and every 30 s from there.
    expect(reads.slice(1, 5).map((at, n) => at - (reads[n] ?? 0))).toEqual([
      4000, 8000, 16_000, 30_000,
    ]);
  });

  it('stops on a hidden page and reads at once when it shows', async () => {
    const visibility = fakeVisibility();
    const { still, reads } = stillOf(() => picture(), { visibility });
    still.hold();
    await vi.advanceTimersByTimeAsync(PACE + 100);
    expect(reads).toHaveLength(2);

    visibility.set(true);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(reads).toHaveLength(2);

    visibility.set(false);
    await vi.advanceTimersByTimeAsync(0);
    expect(reads).toHaveLength(3);
  });

  it('stops once every pane has let go, whatever each does twice', async () => {
    const onIdle = vi.fn();
    const { still, reads } = stillOf(() => picture(), { onIdle });
    const tile = still.hold();
    const large = still.hold();
    await vi.advanceTimersByTimeAsync(0);

    tile();
    tile();
    await vi.advanceTimersByTimeAsync(PACE);
    expect(reads).toHaveLength(2);
    expect(onIdle).not.toHaveBeenCalled();

    large();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(reads).toHaveLength(2);
    expect(onIdle).toHaveBeenCalledOnce();
    expect(vi.getTimerCount()).toBe(0);
  });

  // The camera wall counts down to these moments.
  it('reads at each round of the clock for a pane that asks for rounds', async () => {
    vi.setSystemTime(1_800_000_004_000);
    const { still, reads } = stillOf(() => picture());

    still.hold(15_000);
    await vi.advanceTimersByTimeAsync(30_000);

    expect(reads.map((at) => at - 1_800_000_000_000)).toEqual([
      4000, 15_000, 30_000,
    ]);
  });

  it('reads now when a person asks, and says it is reading', async () => {
    const { still, reads } = stillOf(() => picture());
    still.hold(15_000);
    await vi.advanceTimersByTimeAsync(0);

    const done = still.refresh();
    expect(still.refreshing).toBe(true);
    await done;

    expect(reads).toHaveLength(2);
    expect(still.refreshing).toBe(false);
  });

  // A read a person asked for waits for the one on its way.
  it.each(['the page is hidden', 'the last pane leaves'])(
    'starts no read it was asked for before %s',
    async (what) => {
      const visibility = fakeVisibility();
      const { still, reads } = stillOf(
        (signal) =>
          new Promise((_resolve, reject) => {
            signal.addEventListener('abort', () => {
              reject(REFUSED);
            });
          }),
        { visibility },
      );
      const release = still.hold();
      const asked = still.refresh();
      expect(reads).toHaveLength(1);

      if (what === 'the page is hidden') visibility.set(true);
      else release();
      await asked;
      await vi.advanceTimersByTimeAsync(60_000);

      expect(reads).toHaveLength(1);
      expect(still.refreshing).toBe(false);
    },
  );

  /** A still whose pictures are ready to draw when the test says so. */
  const decoding = (
    answers: Parameters<typeof stillOf>[0],
    options: Partial<CameraStillOptions> = {},
  ) => {
    const ready: { resolve: () => void; reject: (why: Error) => void }[] = [];
    const { still } = stillOf(answers, {
      decode: () =>
        new Promise((resolve, reject) => {
          ready.push({ resolve, reject });
        }),
      ...options,
    });

    return { still, ready };
  };

  it('leaves a newer live frame when a still is ready late', async () => {
    const { still, ready } = decoding(() => picture('one', 1000));
    still.hold();
    await vi.advanceTimersByTimeAsync(0);

    const frame = new Blob(['live']);
    const kept = still.keep(frame, Date.now());
    ready[1]?.resolve();
    await kept;
    ready[0]?.resolve();
    await vi.advanceTimersByTimeAsync(0);

    expect(still.picture?.blob).toBe(frame);
    // It is still the live frame, so the same answer again does not replace it.
    await vi.advanceTimersByTimeAsync(PACE);
    expect(ready).toHaveLength(2);
    expect(still.picture?.blob).toBe(frame);
  });

  it('leaves a newer still when a live frame is ready late', async () => {
    const answer = picture('one');
    const { still, ready } = decoding(() => answer);
    const kept = still.keep(new Blob(['live']), Date.now() - 5000);
    still.hold();
    await vi.advanceTimersByTimeAsync(0);

    ready[1]?.resolve();
    await vi.advanceTimersByTimeAsync(0);
    ready[0]?.resolve();
    await kept;

    expect(still.picture?.blob).toBe(answer.blob);
  });

  it('leaves the picture of a later read when an earlier one is ready late', async () => {
    const visibility = fakeVisibility();
    const answers = [picture('one'), picture('two')];
    const { still, ready } = decoding(() => answers.shift(), { visibility });
    still.hold();
    await vi.advanceTimersByTimeAsync(0);
    const second = answers[0];
    visibility.set(true);
    visibility.set(false);
    await vi.advanceTimersByTimeAsync(0);

    ready[1]?.resolve();
    await vi.advanceTimersByTimeAsync(0);
    ready[0]?.resolve();
    await vi.advanceTimersByTimeAsync(0);

    expect(still.picture?.blob).toBe(second?.blob);
  });

  it('says nothing of a picture that fails once it was let go', async () => {
    const { still, ready } = decoding(() => picture());
    still.hold();
    await vi.advanceTimersByTimeAsync(0);

    still.forget();
    ready[0]?.reject(REFUSED);
    await vi.advanceTimersByTimeAsync(0);

    expect(still.status).toBe('waiting');
  });

  // The last frame of a live view is newer than what the server has.
  it('keeps the last live frame until the server has a newer picture', async () => {
    let answer = picture('one');
    const { still } = stillOf(() => answer);
    still.hold();
    await vi.advanceTimersByTimeAsync(0);

    await still.keep(new Blob(['live']), Date.now());
    const kept = still.picture;
    await vi.advanceTimersByTimeAsync(PACE);
    expect(still.picture).toBe(kept);

    answer = picture('two');
    await vi.advanceTimersByTimeAsync(PACE);
    expect(still.picture).not.toBe(kept);
    expect(still.status).toBe('shown');
  });

  it('shows nothing of before once it was let go', async () => {
    let finish: (() => void) | undefined;
    const { still } = stillOf(() => picture(), {
      decode: () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    });
    still.hold();
    await vi.advanceTimersByTimeAsync(0);

    still.forget();
    finish?.();
    await vi.advanceTimersByTimeAsync(0);

    expect(still.picture).toBeUndefined();
    expect(still.status).toBe('waiting');
  });
});
