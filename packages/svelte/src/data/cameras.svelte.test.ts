import type { StreamEvent } from '@prusa/connect';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  type Cameras,
  createCameras,
  DEVICE_REFRESH_FLOOR_MS,
  FLEET_REFRESH_FLOOR_MS,
} from './cameras.svelte';
import {
  type Camera,
  type CamerasClient,
  declaredIntervalMs,
} from './services/cameras';
import {
  fakeClock,
  fakeDecodeFrame,
  fakeUpstream,
  fakeVisibility,
  hubEvent,
  StubApiError,
  stubUrlBuilder,
} from './stubs';

const cameraOf = (name: string, deviceId: string, serving = true): Camera => ({
  device_id: deviceId,
  type: 'generic',
  formats: ['image/jpeg'],
  name,
  serving,
  snapshot: true,
  stream: true,
  watch: false,
});

/**
 * A camera that says how long it waits between two frames, as the listing
 * publishes it: `min_interval_ms`, a number of milliseconds.
 */
const declaring = (camera: Camera, intervalMs: number): Camera => ({
  ...camera,
  min_interval_ms: intervalMs,
});

/**
 * The same camera with the driver settings key instead. An older core and a
 * module answering with its own rows both spell it this way, so the store
 * still has to read it.
 */
const declaringSettings = (camera: Camera, interval: string | number): Camera =>
  ({ ...camera, min_interval: interval }) as unknown as Camera;

interface Calls {
  list: number;
  devices: (string | undefined)[];
}

const stubClient = (
  rows: readonly Camera[],
  refuse?: StubApiError,
): { client: CamerasClient; calls: Calls } => {
  const calls: Calls = { list: 0, devices: [] };
  const client: CamerasClient = {
    watchCamera: () => Promise.resolve('v=0'),
    listCameras: (request) => {
      if (refuse) throw refuse;
      calls.list += 1;
      const device = request?.query?.device;
      calls.devices.push(device);
      const kept =
        device === undefined
          ? rows
          : rows.filter((row) => row.device_id === device);

      return Promise.resolve({ items: [...kept] });
    },
    transport: stubUrlBuilder(),
  };

  return { client, calls };
};

describe('Cameras', () => {
  it('starts unread, which is not the same as a printer with no camera', () => {
    const { client } = stubClient([]);
    const store = createCameras(client, 'printer-1');

    expect(store.items).toEqual([]);
    expect(store.loaded).toBe(false);
    expect(store.first).toBeUndefined();
  });

  it('reads one printer cameras and says which are serving', async () => {
    const { client, calls } = stubClient([
      cameraOf('front', 'printer-1'),
      cameraOf('back', 'printer-1', false),
      cameraOf('other', 'printer-2'),
    ]);
    const store = createCameras(client, 'printer-1');

    await store.load();

    expect(calls.devices).toEqual(['printer-1']);
    expect(store.items).toHaveLength(2);
    expect(store.serving.map((row) => row.name)).toEqual(['front']);
    expect(store.first?.name).toBe('front');
  });

  // svelte-data.md: two readers of the same list cost one request.
  it('costs one request however many readers ask at once', async () => {
    const { client, calls } = stubClient([cameraOf('front', 'printer-1')]);
    const store = createCameras(client, 'printer-1');

    await Promise.all([store.load(), store.load()]);

    expect(calls.list).toBe(1);
  });

  // The server starts a camera after the write that declares it answered.
  it('reads again until the listing carries a camera just declared', async () => {
    const rows: Camera[] = [];
    const { client, calls } = stubClient(rows);
    const clock = fakeClock();
    const store = createCameras(client, 'printer-1', { timers: clock });

    const settled = store.loadUntil((items) => items.length > 0);
    await vi.waitFor(() => {
      expect(clock.pending).toBe(1);
    });
    rows.push(cameraOf('front', 'printer-1'));
    clock.advance(300);
    await settled;

    expect(calls.list).toBe(2);
    expect(store.items.map((row) => row.name)).toEqual(['front']);
  });

  it('stops waiting for a camera once the person signed in changes', async () => {
    const { client, calls } = stubClient([]);
    const clock = fakeClock();
    const store = createCameras(client, 'printer-1', { timers: clock });
    const settled = store.loadUntil(() => false);
    await vi.waitFor(() => {
      expect(clock.pending).toBe(1);
    });

    store.reset();
    await settled;

    expect(calls.list).toBe(1);
    expect(clock.pending).toBe(0);
  });

  it('gives up after its tries when the camera never comes', async () => {
    const { client, calls } = stubClient([]);
    const clock = fakeClock();
    const store = createCameras(client, 'printer-1', { timers: clock });

    const settled = store.loadUntil(() => false, 3);
    for (let tick = 0; tick < 2; tick += 1) {
      await vi.waitFor(() => {
        expect(clock.pending).toBe(1);
      });
      clock.advance(300);
    }
    await settled;

    expect(calls.list).toBe(3);
    expect(clock.pending).toBe(0);
  });

  it('reports a refusal by its code and never as a sentence', async () => {
    const { client } = stubClient(
      [],
      new StubApiError('core.auth/ACCESS_DENIED', 403),
    );
    const store = createCameras(client, 'printer-1');

    await store.load();

    expect(store.error?.code).toBe('core.auth/ACCESS_DENIED');
    expect(store.error?.status).toBe(403);
    expect(store.items).toEqual([]);
  });

  it('keeps the cameras it read when a later read fails', async () => {
    const { client } = stubClient([cameraOf('front', 'printer-1')]);
    const store = createCameras(client);
    await store.load();
    client.listCameras = () =>
      Promise.reject(new StubApiError('core.internal/UNAVAILABLE', 503));

    await store.load();

    expect(store.items.map((row) => row.name)).toEqual(['front']);
    expect(store.error?.status).toBe(503);
  });

  it('reads every camera when no printer was named', async () => {
    const { client, calls } = stubClient([
      cameraOf('front', 'printer-1'),
      cameraOf('other', 'printer-2'),
    ]);
    const store = createCameras(client);

    await store.load();

    expect(calls.devices).toEqual([undefined]);
    expect(store.items).toHaveLength(2);
  });
});

// A browser can sign out and sign in as somebody else without the page
// reloading. The store then holds nothing of the first person.
describe('Cameras reset', () => {
  it('forgets every camera of the last person', async () => {
    const { client } = stubClient([cameraOf('cam-1', 'printer-1')]);
    const store = createCameras(client);
    await store.load();

    store.reset();

    expect(store.items).toEqual([]);
    expect(store.serving).toEqual([]);
    expect(store.loaded).toBe(false);
    expect(store.loading).toBe(false);
  });

  it('drops an answer that was asked for before the reset', async () => {
    let answer: (() => void) | undefined;
    const client: CamerasClient = {
      ...stubClient([]).client,
      listCameras: () =>
        new Promise((resolve) => {
          answer = () => {
            resolve({ items: [cameraOf('cam-1', 'printer-1')] });
          };
        }),
    };
    const store = createCameras(client);
    const read = store.load();

    store.reset();
    answer?.();
    await read;

    expect(store.items).toEqual([]);
    expect(store.loaded).toBe(false);
  });
});

describe('declaredIntervalMs', () => {
  const camera = cameraOf('front', 'printer-1');

  it.each([
    ['nothing', camera, undefined],
    ['the published member', declaring(camera, 4000), 4000],
    ['a Go duration', declaringSettings(camera, '2s500ms'), 2500],
    ['a number under the settings key', declaringSettings(camera, 2500), 2500],
    [
      'the published member over the settings key',
      declaringSettings(declaring(camera, 4000), '30s'),
      4000,
    ],
  ])('reads %s', (_name, row, expected) => {
    expect(declaredIntervalMs(row)).toBe(expected);
  });
});

/** A listener set, as the fleet hands its events on. */
const hub = (): {
  subscribe: (listener: (event: StreamEvent) => void) => () => void;
  send: (event: StreamEvent) => void;
  readonly size: number;
} => {
  const listeners = new Set<(event: StreamEvent) => void>();

  return {
    subscribe: (listener) => {
      listeners.add(listener);

      return () => {
        listeners.delete(listener);
      };
    },
    send: (event) => {
      for (const listener of listeners) listener(event);
    },
    get size() {
      return listeners.size;
    },
  };
};

// A real `Response` reads its body in turns of the browser's own, which a
// fake clock does not wait for.
const answered = {
  status: 200,
  headers: new Headers(),
  blob: () => Promise.resolve(new Blob(['a picture'])),
} as Response;

// One pane per camera, and every read the server was asked for.
describe('Cameras pictures', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  const watched = async (
    rows: readonly Camera[],
    options: Parameters<typeof createCameras>[2] = {},
  ): Promise<{
    store: Cameras;
    reads: Record<string, number>;
    calls: Calls;
    rows: Camera[];
  }> => {
    const reads: Record<string, number> = {};
    const held = [...rows];
    const { client, calls } = stubClient(held);
    const store = createCameras(
      {
        ...client,
        transport: stubUrlBuilder(undefined, (_operation, request) => {
          const name = String(request.path?.camera);
          reads[name] = (reads[name] ?? 0) + 1;

          return Promise.resolve(answered);
        }),
      },
      undefined,
      { decode: () => Promise.resolve(), ...options },
    );
    await store.load();

    return { store, reads, calls, rows: held };
  };

  it('reads each camera at its own pace', async () => {
    const { store, reads } = await watched([
      declaring(cameraOf('fast', 'printer-1'), 1000),
      declaring(cameraOf('slow', 'printer-1'), 10_000),
      cameraOf('quiet', 'printer-1'),
    ]);
    for (const camera of store.items) store.of(camera).still.hold();

    await vi.advanceTimersByTimeAsync(20_500);

    expect(reads).toEqual({ fast: 21, slow: 3, quiet: 11 });
  });

  it('never asks faster than the floor of the page', async () => {
    const camera = declaring(cameraOf('front', 'printer-1'), 200);
    const fleet = await watched([camera]);
    fleet.store.of(camera).still.hold();
    const page = await watched([camera], { floorMs: DEVICE_REFRESH_FLOOR_MS });
    page.store.of(camera).still.hold();

    await vi.advanceTimersByTimeAsync(FLEET_REFRESH_FLOOR_MS * 4 + 100);

    expect(fleet.reads.front).toBe(5);
    expect(page.reads.front).toBe(9);
  });

  it('gives every pane of a camera the same still and live view', async () => {
    const camera = cameraOf('front', 'printer-1');
    const { store, reads } = await watched([camera], {
      upstreamOf: () => fakeUpstream(),
    });
    const first = store.of(camera);
    const second = store.of({ ...camera });

    expect(second.still).toBe(first.still);
    expect(second.live).toBe(first.live);

    first.still.hold();
    second.still.hold();
    await vi.advanceTimersByTimeAsync(2100);
    expect(reads.front).toBe(2);
  });

  it('has no live view for a camera that streams nothing', async () => {
    const camera = { ...cameraOf('front', 'printer-1'), stream: false };
    const { store } = await watched([camera]);

    expect(store.of(camera).live).toBeUndefined();
    expect(store.of({ ...camera, watch: true }).live?.kind).toBe('video');
  });

  it('never asks a camera that keeps no still', async () => {
    const camera = { ...cameraOf('front', 'printer-1'), snapshot: false };
    const { store, reads } = await watched([camera]);
    store.of(camera).still.hold();
    await store.of(camera).still.refresh();

    await vi.advanceTimersByTimeAsync(10_000);

    expect(reads).toEqual({});
  });

  it('reads a camera again when it announces a picture', async () => {
    const camera = cameraOf('front', 'printer-1');
    const { store, reads } = await watched([camera]);
    const events = hub();
    const stop = store.follow(events);
    store.of(camera).still.hold();
    await vi.advanceTimersByTimeAsync(0);
    expect(reads.front).toBe(1);

    const frame = hubEvent(
      'com.prusa.connect.camera.frame.received',
      {},
      'device:front',
    );
    events.send(frame);
    await vi.advanceTimersByTimeAsync(0);
    expect(reads.front).toBe(2);

    // Between two announcements it is not asked on the clock.
    await vi.advanceTimersByTimeAsync(20_000);
    expect(reads.front).toBe(2);

    // An event that was lost costs half a minute and not the picture.
    await vi.advanceTimersByTimeAsync(11_000);
    expect(reads.front).toBe(3);

    // A camera silent for longer than its pictures are held goes back to
    // the clock.
    await vi.advanceTimersByTimeAsync(5 * 60_000);
    const before = reads.front ?? 0;
    await vi.advanceTimersByTimeAsync(10_000);
    expect((reads.front ?? 0) - before).toBe(5);

    stop();
    expect(events.size).toBe(0);
  });

  it('reads the list again when the cameras of a printer changed', async () => {
    const { store, calls, rows } = await watched([
      cameraOf('front', 'printer-1'),
    ]);
    const events = hub();
    store.follow(events);
    rows.push(cameraOf('side', 'printer-1'));

    events.send(
      hubEvent(
        'com.prusa.connect.device.cameras.changed',
        {},
        'device:printer-1',
      ),
    );
    await vi.advanceTimersByTimeAsync(0);

    expect(calls.list).toBe(2);
    expect(store.items.map((row) => row.name)).toEqual(['front', 'side']);
  });

  it('leaves the cameras of another printer to its own page', async () => {
    const { client, calls } = stubClient([cameraOf('front', 'printer-1')]);
    const store = createCameras(client, 'printer-1');
    await store.load();
    const events = hub();
    store.follow(events);

    events.send(
      hubEvent(
        'com.prusa.connect.device.cameras.changed',
        {},
        'device:printer-2',
      ),
    );
    await vi.advanceTimersByTimeAsync(0);

    expect(calls.list).toBe(1);
  });

  // The commands beside a picture go to the printer the camera watches now.
  it('shows nothing of the last printer once a camera watches another', async () => {
    const upstream = fakeUpstream();
    const { store, rows } = await watched([cameraOf('front', 'printer-1')], {
      upstreamOf: () => upstream,
      decodeFrame: fakeDecodeFrame,
    });
    const before = store.of(rows[0]!);
    before.still.hold();
    await vi.advanceTimersByTimeAsync(0);
    before.live?.hold();
    upstream.opened[0]?.onFrame(new Blob(['live at printer-1']));
    await vi.advanceTimersByTimeAsync(0);
    expect(before.still.picture).toBeDefined();

    rows[0] = cameraOf('front', 'printer-2');
    await store.load();
    const after = store.of(rows[0]);
    await vi.advanceTimersByTimeAsync(0);

    expect(after.still.picture).toBeUndefined();
    expect(after.still.status).toBe('waiting');
    expect(after.live?.showing).toBe(false);
    // The view of before is closed before a new one can open.
    expect(upstream.running).toBe(0);

    after.still.hold();
    await vi.advanceTimersByTimeAsync(0);
    expect(after.still.status).toBe('shown');
  });

  it('starts a camera that was away with no picture, and ends its view', async () => {
    const upstream = fakeUpstream();
    const { store, rows } = await watched([cameraOf('front', 'printer-1')], {
      upstreamOf: () => upstream,
    });
    const before = store.of(rows[0]!);
    before.still.hold();
    await vi.advanceTimersByTimeAsync(0);
    before.live?.hold();

    rows.length = 0;
    await store.load();
    expect(upstream.running).toBe(0);
    rows.push(cameraOf('front', 'printer-1'));
    await store.load();

    expect(store.of(rows[0]!).still.picture).toBeUndefined();
  });

  it('keeps the picture and the view of a camera whose printer is the same', async () => {
    const upstream = fakeUpstream();
    const { store, rows } = await watched([cameraOf('front', 'printer-1')], {
      upstreamOf: () => upstream,
      decodeFrame: fakeDecodeFrame,
    });
    const before = store.of(rows[0]!);
    before.live?.hold();

    rows[0] = declaring(cameraOf('front', 'printer-1'), 5000);
    await store.load();

    expect(store.of(rows[0]).still).toBe(before.still);
    expect(store.of(rows[0]).live).toBe(before.live);
    expect(upstream.running).toBe(1);
  });

  it('ends the view of a camera that goes to another kind of stream', async () => {
    const upstream = fakeUpstream();
    const { store, rows } = await watched([cameraOf('front', 'printer-1')], {
      upstreamOf: () => upstream,
      decodeFrame: fakeDecodeFrame,
    });
    store.of(rows[0]!).live?.hold();
    expect(upstream.running).toBe(1);

    rows[0] = { ...cameraOf('front', 'printer-1'), stream: false, watch: true };
    await store.load();

    expect(upstream.running).toBe(0);
  });

  // Some cameras serve one viewer, and the live view is that one.
  it('takes a new picture from the live view while one is open', async () => {
    const camera = cameraOf('front', 'printer-1');
    const upstream = fakeUpstream();
    const { store, reads } = await watched([camera], {
      upstreamOf: () => upstream,
      decodeFrame: fakeDecodeFrame,
    });
    const { still, live } = store.of(camera);
    still.hold();
    await vi.advanceTimersByTimeAsync(0);
    expect(reads.front).toBe(1);
    const release = live?.hold();

    // No frame yet, so there is nothing newer to show.
    const old = still.picture;
    await still.refresh();
    expect(still.picture).toBe(old);

    const frame = new Blob(['live']);
    await vi.advanceTimersByTimeAsync(100);
    upstream.opened[0]?.onFrame(frame);
    await vi.advanceTimersByTimeAsync(0);
    await still.refresh();
    expect(still.picture?.blob).toBe(frame);

    // The clock of a pane that has not let go yet asks nothing either.
    await vi.advanceTimersByTimeAsync(5000);
    expect(reads.front).toBe(1);

    release?.();
    await vi.advanceTimersByTimeAsync(400);
    await still.refresh();
    expect(reads.front).toBe(2);
  });

  // A pane that does not play the camera beside one that does.
  it('keeps every other pane current from the live view, at its own pace', async () => {
    const camera = declaring(cameraOf('front', 'printer-1'), 5000);
    const upstream = fakeUpstream();
    const decode = vi.fn(() => Promise.resolve());
    const { store, reads } = await watched([camera], {
      upstreamOf: () => upstream,
      decodeFrame: fakeDecodeFrame,
      decode,
    });
    const { still, live } = store.of(camera);
    still.hold();
    still.hold(15_000);
    await vi.advanceTimersByTimeAsync(0);
    const release = live?.hold();
    expect(reads.front).toBe(1);
    decode.mockClear();

    for (let at = 0; at < 200_000; at += 500) {
      upstream.opened[0]?.onFrame(new Blob([String(at)]));
      await vi.advanceTimersByTimeAsync(500);
      if (at < 10_000) continue;
      expect(Date.now() - (still.picture?.taken ?? 0)).toBeLessThan(6000);
    }
    expect(reads.front).toBe(1);
    expect(still.status).toBe('shown');
    // One picture for each round of the pace, however many panes and frames.
    expect(decode.mock.calls.length).toBeLessThanOrEqual(200 / 5 + 200 / 15);

    release?.();
    await vi.advanceTimersByTimeAsync(5500);
    expect(reads.front).toBe(2);
  });

  it('gives up a read on its way before the live view opens', async () => {
    const camera = cameraOf('front', 'printer-1');
    const order: string[] = [];
    const upstream = fakeUpstream();
    const { client } = stubClient([camera]);
    const store = createCameras(
      {
        ...client,
        transport: stubUrlBuilder(
          undefined,
          (_operation, _request, signal) =>
            new Promise((_resolve, reject) => {
              order.push('read');
              signal?.addEventListener('abort', () => {
                order.push('given up');
                reject(new Error('aborted'));
              });
            }),
        ),
      },
      undefined,
      {
        upstreamOf: () => ({
          kind: 'pictures',
          open: (events) => {
            order.push('live');

            return upstream.open(events);
          },
        }),
      },
    );
    await store.load();
    const { still, live } = store.of(camera);
    still.hold();

    live?.hold();
    await vi.advanceTimersByTimeAsync(10_000);

    expect(order).toEqual(['read', 'given up', 'live']);
    store.close();
  });

  // A video is encoded for the still, and one encode may take longer than the
  // next.
  it('ends on the last frame of a video, whichever is encoded first', async () => {
    const camera = {
      ...cameraOf('front', 'printer-1'),
      stream: false,
      watch: true,
    };
    const upstream = fakeUpstream('video');
    const { store } = await watched([camera], { upstreamOf: () => upstream });
    const { still, live } = store.of(camera);
    const encodes: BlobCallback[] = [];
    const toBlob = vi
      .spyOn(HTMLCanvasElement.prototype, 'toBlob')
      .mockImplementation((done) => {
        encodes.push(done);
      });
    try {
      const video = document.createElement('video');
      Object.defineProperty(video, 'videoWidth', { value: 16 });
      Object.defineProperty(video, 'videoHeight', { value: 9 });
      still.hold();
      await vi.advanceTimersByTimeAsync(0);
      live?.hold();
      live?.attach(video);
      upstream.opened[0]?.onFrame();
      await vi.advanceTimersByTimeAsync(2000);
      expect(encodes).toHaveLength(1);

      upstream.opened[0]?.onFrame();
      upstream.opened[0]?.onEnd();
      expect(encodes).toHaveLength(2);
      const last = new Blob(['the last frame']);
      encodes[1]?.(last);
      await vi.advanceTimersByTimeAsync(0);
      expect(still.picture?.blob).toBe(last);
      encodes[0]?.(new Blob(['the frame before']));
      await vi.advanceTimersByTimeAsync(0);

      expect(still.picture?.blob).toBe(last);
    } finally {
      toBlob.mockRestore();
      store.close();
    }
  });

  it('starts no read as it closes, even when one is due', async () => {
    const camera = cameraOf('front', 'printer-1');
    const upstream = fakeUpstream();
    const { store, reads } = await watched([camera], {
      upstreamOf: () => upstream,
      decodeFrame: fakeDecodeFrame,
    });
    const { still, live } = store.of(camera);
    still.hold();
    await vi.advanceTimersByTimeAsync(0);
    live?.hold();
    upstream.opened[0]?.onFrame(new Blob(['live']));
    await vi.advanceTimersByTimeAsync(100);
    expect(reads.front).toBe(1);

    // The clock went on, and the timer of the next read has not run yet.
    vi.setSystemTime(Date.now() + 10_000);
    store.close();
    await vi.advanceTimersByTimeAsync(10_000);

    expect(reads.front).toBe(1);
    expect(upstream.running).toBe(0);
    expect(still.picture).toBeUndefined();
  });

  it('leaves the picture alone when a stalled video gives its frame again', async () => {
    const camera = {
      ...cameraOf('front', 'printer-1'),
      stream: false,
      watch: true,
    };
    const upstream = fakeUpstream('video');
    const decode = vi.fn(() => Promise.resolve());
    const { store } = await watched([camera], {
      upstreamOf: () => upstream,
      decode,
    });
    const { still, live } = store.of(camera);
    // Each encode of one frame gives bytes of its own.
    const toBlob = vi
      .spyOn(HTMLCanvasElement.prototype, 'toBlob')
      .mockImplementation((done) => {
        done(new Blob(['the frame']));
      });
    try {
      const video = document.createElement('video');
      Object.defineProperty(video, 'videoWidth', { value: 16 });
      Object.defineProperty(video, 'videoHeight', { value: 9 });
      still.hold();
      await vi.advanceTimersByTimeAsync(0);
      live?.hold();
      live?.attach(video);
      upstream.opened[0]?.onFrame();
      await vi.advanceTimersByTimeAsync(2000);
      const shown = still.picture;
      const decodes = decode.mock.calls.length;
      expect(toBlob).toHaveBeenCalledOnce();

      upstream.opened[0]?.onEnd();
      await vi.advanceTimersByTimeAsync(0);

      expect(toBlob).toHaveBeenCalledTimes(2);
      expect(decode).toHaveBeenCalledTimes(decodes);
      expect(still.picture).toBe(shown);
    } finally {
      toBlob.mockRestore();
      store.close();
    }
  });

  // A page that leaves closes its cameras before its tiles let go of them.
  describe('once closed, with a tile still held', () => {
    /** A store whose server answers when the test says so, whatever was aborted. */
    const closing = async (
      options: Parameters<typeof createCameras>[2] = {},
    ) => {
      const answers: (() => void)[] = [];
      const visibility = fakeVisibility();
      const camera = cameraOf('front', 'printer-1');
      const rows = [camera, cameraOf('side', 'printer-1')];
      const { client } = stubClient(rows);
      const store = createCameras(
        {
          ...client,
          transport: stubUrlBuilder(
            undefined,
            () =>
              new Promise((resolve) => {
                answers.push(() => {
                  resolve(answered);
                });
              }),
          ),
        },
        undefined,
        { decode: () => Promise.resolve(), visibility, ...options },
      );
      await store.load();
      const { still, live } = store.of(camera);
      still.hold();
      await vi.advanceTimersByTimeAsync(0);
      expect(answers).toHaveLength(1);

      return { store, still, live, answers, visibility, rows };
    };

    /** Everything that could still start a read, and time for all of it. */
    const quiet = async ({
      still,
      answers,
      visibility,
    }: Awaited<ReturnType<typeof closing>>): Promise<void> => {
      await vi.advanceTimersByTimeAsync(60_000);
      visibility.set(true);
      visibility.set(false);
      await vi.advanceTimersByTimeAsync(60_000);
      for (const answer of answers) answer();
      await vi.advanceTimersByTimeAsync(0);
      expect(answers).toHaveLength(1);
      expect(still.picture).toBeUndefined();
      expect(still.status).toBe('waiting');
    };

    it('drops a refresh that waits for a read on its way', async () => {
      const page = await closing();
      const asked = page.still.refresh();

      page.store.close();
      page.answers[0]?.();
      await asked;

      await quiet(page);
      expect(page.still.refreshing).toBe(false);
    });

    it('answers a refresh asked for later with nothing', async () => {
      const page = await closing();
      page.answers[0]?.();
      await vi.advanceTimersByTimeAsync(0);
      expect(page.still.picture).toBeDefined();

      page.store.close();
      const asked = page.still.refresh();
      await vi.advanceTimersByTimeAsync(0);
      page.answers[1]?.();
      await asked;

      await quiet(page);
    });

    it('shows no picture that is answered later', async () => {
      const page = await closing();

      page.store.close();
      page.answers[0]?.();
      await vi.advanceTimersByTimeAsync(0);
      expect(page.still.picture).toBeUndefined();

      await quiet(page);
    });

    it('shows no picture that is decoded later', async () => {
      let ready: (() => void) | undefined;
      const page = await closing({
        decode: () =>
          new Promise((resolve) => {
            ready = resolve;
          }),
      });
      page.answers[0]?.();
      await vi.advanceTimersByTimeAsync(0);

      page.store.close();
      ready?.();

      await quiet(page);
    });

    it('shows no frame of a live view that is encoded later', async () => {
      const page = await closing();
      let encoded: ((blob: Blob) => void) | undefined;
      const before = page.still.keep(
        new Promise((resolve) => {
          encoded = resolve;
        }),
        Date.now(),
      );

      page.store.close();
      encoded?.(new Blob(['live']));
      await before;
      await page.still.keep(new Blob(['live']), Date.now());

      await quiet(page);
    });

    it('reads no camera a list names later', async () => {
      const page = await closing();
      const listed = page.store.load();
      page.rows[0] = cameraOf('front', 'printer-2');

      page.store.close();
      await listed;
      await page.store.load();
      for (const row of page.rows) page.store.of(row).still.hold();

      await quiet(page);
    });
  });

  it('ends every view and read when its page leaves', async () => {
    const camera = cameraOf('front', 'printer-1');
    const upstream = fakeUpstream();
    const { store, reads } = await watched([camera], {
      upstreamOf: () => upstream,
    });
    const { still, live } = store.of(camera);
    still.hold();
    live?.hold();
    await vi.advanceTimersByTimeAsync(100);
    expect(upstream.running).toBe(1);

    store.close();
    await vi.advanceTimersByTimeAsync(10_000);

    expect(upstream.running).toBe(0);
    expect(reads.front).toBe(1);
    expect(still.picture).toBeUndefined();
  });
});
