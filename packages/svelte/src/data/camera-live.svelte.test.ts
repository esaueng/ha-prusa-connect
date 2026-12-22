import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  CameraLive,
  type CameraLiveOptions,
  NoFrames,
} from './camera-live.svelte';
import type { LiveKind } from './camera-upstream';
import {
  fakeDecodeFrame,
  type FakeUpstream,
  fakeUpstream,
  fakeVisibility,
  StubApiError,
} from './stubs';

const FRAME = new Blob(['a frame']);
/** A part of the stream that is no picture. */
const BROKEN = new Blob(['broken']);

const decodeFrame = (picture: Blob): Promise<ImageBitmap> =>
  picture === BROKEN
    ? Promise.reject(new Error('not a picture'))
    : fakeDecodeFrame();

const liveOf = (
  options: CameraLiveOptions = {},
  kind: LiveKind = 'pictures',
): { live: CameraLive; upstream: FakeUpstream } => {
  const upstream = fakeUpstream(kind);

  return {
    upstream,
    live: new CameraLive(upstream, {
      paceMs: () => 200,
      decodeFrame,
      ...options,
    }),
  };
};

/** Hands the newest connection frames for `ms`, five each second. */
const stream = async (upstream: FakeUpstream, ms: number): Promise<void> => {
  for (let left = ms; left > 0; left -= 200) {
    upstream.opened.at(-1)?.onFrame(FRAME);
    await vi.advanceTimersByTimeAsync(200);
  }
};

describe('CameraLive', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('is connecting until the first frame, and live from it', async () => {
    const { live, upstream } = liveOf();
    expect(live.phase).toBe('idle');

    live.hold();
    expect(live.phase).toBe('connecting');
    expect(live.showing).toBe(false);

    await stream(upstream, 200);
    expect(live.phase).toBe('live');
    expect(live.showing).toBe(true);
  });

  it('is not live from a picture that cannot be drawn', async () => {
    const { live, upstream } = liveOf();
    live.hold();

    for (let second = 0; second < 14; second += 1) {
      upstream.opened[0]?.onFrame(BROKEN);
      await vi.advanceTimersByTimeAsync(1000);
    }
    expect(live.phase).toBe('connecting');
    expect(live.showing).toBe(false);
    expect(await live.grab()).toBeUndefined();

    // Nothing was drawn in the time a first frame has, however much arrived.
    await vi.advanceTimersByTimeAsync(1000);
    expect(upstream.running).toBe(0);
  });

  it('counts as stalled when only broken pictures arrive', async () => {
    const { live, upstream } = liveOf();
    live.hold();
    await stream(upstream, 1000);

    for (let second = 0; second < 6; second += 1) {
      upstream.opened[0]?.onFrame(BROKEN);
      await vi.advanceTimersByTimeAsync(1000);
    }

    expect(live.phase).toBe('reconnecting');
  });

  it('draws the frame after a broken one', async () => {
    const { live, upstream } = liveOf();
    live.hold();

    upstream.opened[0]?.onFrame(BROKEN);
    upstream.opened[0]?.onFrame(FRAME);
    await vi.advanceTimersByTimeAsync(0);

    expect(live.phase).toBe('live');
  });

  it('is not live from a frame that is ready after its connection closed', async () => {
    let ready: (() => void) | undefined;
    const { live, upstream } = liveOf({
      decodeFrame: () =>
        new Promise((resolve) => {
          ready = () => {
            resolve(fakeDecodeFrame());
          };
        }),
    });
    live.hold();
    upstream.opened[0]?.onFrame(FRAME);
    upstream.opened[0]?.onEnd();

    ready?.();
    await vi.advanceTimersByTimeAsync(0);

    expect(live.phase).toBe('connecting');
    expect(live.showing).toBe(false);
  });

  it('shares one connection between panes, and through a change of pane', async () => {
    const { live, upstream } = liveOf();
    const tile = live.hold();
    await stream(upstream, 200);

    tile();
    const large = live.hold();
    await stream(upstream, 1000);
    expect(upstream.opened).toHaveLength(1);
    expect(live.phase).toBe('live');

    large();
    large();
    await vi.advanceTimersByTimeAsync(400);
    expect(upstream.running).toBe(0);
    expect(live.phase).toBe('idle');
    expect(vi.getTimerCount()).toBe(0);
  });

  it('opens again when the frames stop, and never beside the old one', async () => {
    const { live, upstream } = liveOf();
    live.hold();
    await stream(upstream, 1000);

    await vi.advanceTimersByTimeAsync(6000);
    expect(live.phase).toBe('reconnecting');
    expect(upstream.running).toBe(0);

    await vi.advanceTimersByTimeAsync(1000);
    expect(upstream.opened).toHaveLength(2);
    expect(upstream.running).toBe(1);
    expect(live.phase).toBe('reconnecting');

    await stream(upstream, 200);
    expect(live.phase).toBe('live');
  });

  it('opens again when the connection ends', async () => {
    const { live, upstream } = liveOf();
    live.hold();
    await stream(upstream, 1000);

    upstream.opened[0]?.onEnd();
    expect(live.phase).toBe('reconnecting');

    // What the old connection still says is about nothing on screen.
    upstream.opened[0]?.onFrame(FRAME);
    expect(live.phase).toBe('reconnecting');
  });

  it('gives up after its tries, and starts again when asked', async () => {
    const { live, upstream } = liveOf();
    live.hold();
    await stream(upstream, 1000);
    const opened: number[] = [Date.now()];

    upstream.opened.at(-1)?.onEnd();
    for (let step = 0; step < 60; step += 1) {
      await vi.advanceTimersByTimeAsync(500);
      if (upstream.running === 0) continue;
      opened.push(Date.now());
      upstream.opened.at(-1)?.onEnd();
    }
    const waits = opened.slice(1).map((at, n) => at - (opened[n] ?? 0));

    expect(waits).toEqual([1000, 2000, 4000, 8000, 8000]);
    expect(live.phase).toBe('failed');
    expect(live.fault).toBeInstanceOf(NoFrames);
    expect(upstream.running).toBe(0);

    live.retry();
    expect(live.phase).toBe('connecting');
    expect(live.fault).toBeUndefined();
  });

  it('tries a camera that never started once more, then says why', async () => {
    const refusal = new StubApiError('core.camera/NO_STREAM', 404);
    const { live, upstream } = liveOf();
    live.hold();

    upstream.opened[0]?.onEnd(refusal);
    expect(live.phase).toBe('connecting');
    await vi.advanceTimersByTimeAsync(1000);
    upstream.opened[1]?.onEnd(refusal);

    expect(live.phase).toBe('failed');
    expect(live.fault).toBe(refusal);
  });

  it('does not repeat what another try cannot change', () => {
    const { live, upstream } = liveOf();
    live.hold();

    upstream.opened[0]?.onEnd(
      new StubApiError('core.validation/CAMERA_CODEC_NOT_PLAYABLE', 406),
    );

    expect(live.phase).toBe('failed');
    expect(upstream.opened).toHaveLength(1);
  });

  it('does not take a slow camera for a dead one', async () => {
    const named = liveOf({ paceMs: () => 10_000 });
    const unnamed = liveOf({ paceMs: () => undefined });
    for (const { live, upstream } of [named, unnamed]) {
      live.hold();
      upstream.opened[0]?.onFrame(FRAME);
    }

    await vi.advanceTimersByTimeAsync(39_000);

    expect(named.live.phase).toBe('live');
    expect(unnamed.live.phase).toBe('live');
  });

  // The pace a camera names is that of its stills. A fast stream that stops is
  // not left as live for as long as a slow one may be quiet.
  it.each([
    ['names none', undefined],
    ['names a slow one for its stills', 10_000],
  ])('learns the pace of a stream whose camera %s', async (_, named) => {
    const { live, upstream } = liveOf({ paceMs: () => named });
    live.hold();
    await stream(upstream, 1000);
    expect(live.phase).toBe('live');

    await vi.advanceTimersByTimeAsync(7000);

    expect(live.phase).toBe('reconnecting');
  });

  it('leaves a camera its slow pace when it names none', async () => {
    const { live, upstream } = liveOf({ paceMs: () => undefined });
    live.hold();
    for (let frame = 0; frame < 6; frame += 1) {
      upstream.opened[0]?.onFrame(FRAME);
      await vi.advanceTimersByTimeAsync(30_000);
    }

    expect(live.phase).toBe('live');
    expect(upstream.opened).toHaveLength(1);
  });

  it('misses a video after seconds, whatever its stills take', async () => {
    const { live, upstream } = liveOf({ paceMs: () => 10_000 }, 'video');
    live.hold();
    upstream.opened[0]?.onFrame();

    await vi.advanceTimersByTimeAsync(7000);

    expect(live.phase).toBe('reconnecting');
  });

  it('stops on a hidden page and opens again when it shows', async () => {
    const visibility = fakeVisibility();
    const { live, upstream } = liveOf({ visibility });
    live.hold();
    await stream(upstream, 200);

    visibility.set(true);
    expect(upstream.running).toBe(0);
    expect(live.phase).toBe('idle');

    visibility.set(false);
    expect(upstream.running).toBe(1);
    expect(live.phase).toBe('connecting');
  });

  it('goes on over a hidden page while its picture is in a window of its own', () => {
    const visibility = fakeVisibility();
    const { live, upstream } = liveOf({ visibility });
    live.hold();
    const unpin = live.pin();

    visibility.set(true);
    expect(upstream.running).toBe(1);

    unpin();
    expect(upstream.running).toBe(0);
  });

  it('hands its last frame on, and shows it until it is taken', async () => {
    let taken: (() => void) | undefined;
    const onLast = vi.fn<NonNullable<CameraLiveOptions['onLast']>>(
      () =>
        new Promise<void>((resolve) => {
          taken = resolve;
        }),
    );
    const { live, upstream } = liveOf({ onLast });
    live.hold();
    await stream(upstream, 200);
    const at = Date.now() - 200;

    upstream.opened[0]?.onEnd();
    await vi.advanceTimersByTimeAsync(0);
    expect(onLast).toHaveBeenCalledOnce();
    const [frame, since] = onLast.mock.calls[0] ?? [];
    expect(await frame).toBe(FRAME);
    expect(since).toBe(at);
    expect(live.showing).toBe(true);

    taken?.();
    await vi.advanceTimersByTimeAsync(0);
    expect(live.showing).toBe(false);
    expect(live.phase).toBe('reconnecting');
  });
});

describe('CameraLive elements', () => {
  const jpeg = async (color: string): Promise<Blob> => {
    const canvas = new OffscreenCanvas(32, 18);
    const context = canvas.getContext('2d');
    if (context === null) throw new Error('no canvas');
    context.fillStyle = color;
    context.fillRect(0, 0, 32, 18);

    return canvas.convertToBlob({ type: 'image/png' });
  };

  it('draws each picture on every canvas that asks for it', async () => {
    const { live, upstream } = liveOf({
      decodeFrame: (picture) => createImageBitmap(picture),
    });
    const release = live.hold();
    const canvas = document.createElement('canvas');
    const detach = live.attach(canvas);

    upstream.opened[0]?.onFrame(await jpeg('rgb(255, 0, 0)'));

    await vi.waitFor(() => {
      expect(canvas.width).toBe(32);
      expect([
        ...(canvas.getContext('2d')?.getImageData(5, 5, 1, 1).data ?? []),
      ]).toEqual([255, 0, 0, 255]);
    });
    detach();
    release();
    live.end();
  });

  it('plays the video of a connection, and grabs the frame on screen', async () => {
    const { live, upstream } = liveOf({}, 'video');
    live.hold();
    const source = document.createElement('canvas');
    source.width = 64;
    source.height = 36;
    source.getContext('2d')?.fillRect(0, 0, 64, 36);
    const media = source.captureStream(10);
    upstream.opened[0]?.onVideo(media);
    const video = document.createElement('video');
    video.muted = true;
    document.body.append(video);
    live.attach(video);
    await video.play();
    source.getContext('2d')?.fillRect(0, 0, 10, 10);
    upstream.opened[0]?.onFrame();

    await vi.waitFor(async () => {
      expect((await live.grab())?.type).toBe('image/jpeg');
    });
    live.end();
    video.remove();
  });
});
