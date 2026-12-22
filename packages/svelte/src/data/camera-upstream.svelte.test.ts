import { afterEach, expect, it, vi } from 'vitest';

import { type UpstreamEvents, videoUpstream } from './camera-upstream';
import type { CamerasClient } from './services/cameras';

const closers: (() => void)[] = [];

afterEach(() => {
  for (const close of closers.splice(0)) close();
});

/** A canvas that draws a new picture twenty times a second, as a stream. */
const drawnVideo = (): MediaStream => {
  const canvas = document.createElement('canvas');
  canvas.width = 64;
  canvas.height = 48;
  const context = canvas.getContext('2d');
  let turn = 0;
  const timer = setInterval(() => {
    turn += 1;
    if (context === null) return;
    context.fillStyle = turn % 2 === 0 ? 'red' : 'blue';
    context.fillRect(0, 0, canvas.width, canvas.height);
  }, 50);
  closers.push(() => {
    clearInterval(timer);
  });

  return canvas.captureStream(20);
};

/** The server's part: a second connection of this browser answers the offer. */
const answering = () => {
  const far = new RTCPeerConnection();
  const offers: string[] = [];
  closers.push(() => {
    far.close();
  });

  const answer = async (offer: string): Promise<string> => {
    offers.push(offer);
    await far.setRemoteDescription({ type: 'offer', sdp: offer });
    const video = drawnVideo();
    for (const track of video.getVideoTracks()) far.addTrack(track, video);
    await far.setLocalDescription(await far.createAnswer());
    await vi.waitFor(() => {
      expect(far.iceGatheringState).toBe('complete');
    });

    return far.localDescription?.sdp ?? '';
  };

  return { far, offers, answer };
};

const clientOf = (
  watch: (offer: string, signal?: AbortSignal) => Promise<string>,
): CamerasClient =>
  ({
    watchCamera: (request: { body: string }, signal?: AbortSignal) =>
      watch(request.body, signal),
  }) as unknown as CamerasClient;

const listener = () => ({
  onVideo: vi.fn<UpstreamEvents['onVideo']>(),
  onFrame: vi.fn<UpstreamEvents['onFrame']>(),
  onEnd: vi.fn<UpstreamEvents['onEnd']>(),
});

// A browser waits some seconds before it calls a silent connection lost.
const SLOW = { timeout: 25_000 };
const WHOLE_MS = 60_000;

it(
  'hands over the video, and reports frames only once some are decoded',
  { timeout: WHOLE_MS },
  async () => {
    const { offers, answer } = answering();
    const events = listener();

    closers.push(videoUpstream(clientOf(answer), 'shelf-cam').open(events));

    await vi.waitFor(() => {
      expect(events.onVideo).toHaveBeenCalledOnce();
    }, SLOW);
    expect(events.onFrame).not.toHaveBeenCalled();
    await vi.waitFor(() => {
      expect(events.onFrame.mock.calls.length).toBeGreaterThan(1);
    }, SLOW);
    expect(offers).toHaveLength(1);
    expect(offers[0]).toContain('a=recvonly');
    // The offer is the only message there is, so it carries the addresses.
    expect(offers[0]).toContain('a=candidate');
    expect(events.onEnd).not.toHaveBeenCalled();
  },
);

it(
  'says that the connection ended when the other side goes',
  { timeout: WHOLE_MS },
  async () => {
    const { far, answer } = answering();
    const events = listener();
    closers.push(videoUpstream(clientOf(answer), 'shelf-cam').open(events));
    await vi.waitFor(() => {
      expect(events.onFrame).toHaveBeenCalled();
    }, SLOW);

    far.close();

    await vi.waitFor(() => {
      expect(events.onEnd).toHaveBeenCalledOnce();
    }, SLOW);
  },
);

it('hands on what the server refused the offer with', async () => {
  const refusal = new Error('no route');
  const events = listener();

  videoUpstream(
    clientOf(() => Promise.reject(refusal)),
    'shelf-cam',
  ).open(events);

  await vi.waitFor(() => {
    expect(events.onEnd).toHaveBeenCalledExactlyOnceWith(refusal);
  });
});

it('ends the request of a view that is closed before the answer comes', async () => {
  const events = listener();
  let given: AbortSignal | undefined;
  const close = videoUpstream(
    clientOf((_offer, signal) => {
      given = signal;

      return new Promise((_, reject) => {
        signal?.addEventListener('abort', () => {
          reject(new Error('aborted'));
        });
      });
    }),
    'shelf-cam',
  ).open(events);
  await vi.waitFor(() => {
    expect(given).toBeDefined();
  });

  close();

  expect(given?.aborted).toBe(true);
  await new Promise((resolve) => setTimeout(resolve, 50));
  expect(events.onEnd).not.toHaveBeenCalled();
});
