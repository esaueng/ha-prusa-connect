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
  fakeUpstream,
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
