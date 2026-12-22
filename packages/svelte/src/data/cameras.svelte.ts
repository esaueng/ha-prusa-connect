// The cameras a printer declares, with the pictures and the live view of each.
import { CameraLive } from './camera-live.svelte';
import type { CameraSources } from './camera-sources';
import { CameraStill } from './camera-still.svelte';
import {
  type LiveKind,
  pictureUpstream,
  type Upstream,
  videoUpstream,
} from './camera-upstream';
import type { Camera, CamerasClient } from './services/cameras';
import {
  declaredIntervalMs,
  pushUrl,
  readCameras,
  readPicture,
} from './services/cameras';
import { type DataFault, faultOf } from './fault';
import {
  CAMERA_FRAME_EVENT,
  CAMERAS_CHANGED_EVENT,
  deviceIdOf,
  type Fleet,
} from './fleet.svelte';
import type { PageVisibility } from './page-visibility';
import { systemTimers, type Timers } from './timers';

/** How the store is built beyond its client. */
export interface CamerasOptions {
  /**
   * The wait between two still pictures, in milliseconds, for a camera that
   * declares none of its own. The floor still applies to it.
   */
  readonly refreshMs?: number;
  /** The fastest this page asks one camera, whatever the camera declares. */
  readonly floorMs?: number;
  readonly timers?: Timers;
  readonly visibility?: PageVisibility;
  /** Resolves once a picture can be drawn. A test hands in its own. */
  readonly decode?: (url: string) => Promise<void>;
  /** Decodes one picture of a live view. A test hands in its own. */
  readonly decodeFrame?: (picture: Blob) => Promise<ImageBitmap>;
  /** Opens a camera's live view. A test hands in its own. */
  readonly upstreamOf?: (camera: Camera) => Upstream | undefined;
}

/** Whether a camera offers one kind of live view and then the other. */
const streamsOtherwise = (before: Camera, after: Camera): boolean =>
  before.stream !== after.stream || before.watch !== after.watch;

const DEFAULT_REFRESH_MS = 2000;

/**
 * The fastest a fleet screen asks each camera. A wall of cameras asks for a
 * picture from every one on screen, and the floor is what bounds them.
 */
export const FLEET_REFRESH_FLOOR_MS = 1000;

/**
 * The fastest one printer's page asks. It draws few cameras and the person is
 * watching them, so it may run at twice the fleet's rate.
 */
export const DEVICE_REFRESH_FLOOR_MS = 500;

/**
 * How many pictures of cameras nobody looks at are kept, so going back to a
 * page shows them at once. A fleet of four hundred would hold them all.
 */
const IDLE_PICTURES = 24;

const LIVE_KINDS: readonly LiveKind[] = ['pictures', 'video'];

const liveKey = (name: string, kind: LiveKind): string => `${kind} ${name}`;

/**
 * A shared store, so a class (svelte-5.md). The client comes in through the
 * constructor, which lets a test pass a fake.
 *
 * Each camera has one still and one live view here, however many panes draw
 * it. A still is read only while a pane holds it, at that camera's own pace.
 */
export class Cameras {
  readonly #client: CamerasClient;
  readonly #options: CamerasOptions;
  readonly #timers: Timers;
  readonly #deviceId: string | undefined;

  #items = $state.raw<readonly Camera[]>([]);
  #loading = $state(false);
  #loaded = $state(false);
  #error = $state<DataFault | undefined>(undefined);
  #flight: Promise<void> | undefined;
  // Counts the resets. A read that started before a reset records nothing.
  #resets = 0;
  // Set when the page that built the store has left it.
  #closed = false;

  // One of each per camera, and a live view per kind of stream. What they hold is reactive, and which of
  // them exist is never drawn.
  /* eslint-disable svelte/prefer-svelte-reactivity */
  readonly #stills = new Map<string, CameraStill>();
  readonly #lives = new Map<string, CameraLive>();
  // What ends each wait for a camera that was just declared.
  readonly #pauses = new Set<() => void>();
  /* eslint-enable svelte/prefer-svelte-reactivity */

  constructor(
    client: CamerasClient,
    deviceId?: string,
    options: CamerasOptions = {},
  ) {
    this.#client = client;
    this.#deviceId = deviceId;
    this.#options = options;
    this.#timers = options.timers ?? systemTimers;
  }

  /** The printer this store is about, or undefined for every camera. */
  get deviceId(): string | undefined {
    return this.#deviceId;
  }

  /** Read-only by design: the collection is the server's (svelte-5.md). */
  get items(): readonly Camera[] {
    return this.#items;
  }

  get loading(): boolean {
    return this.#loading;
  }

  /** True once a read has answered, which tells a printer with no camera from an unread one. */
  get loaded(): boolean {
    return this.#loaded;
  }

  get error(): DataFault | undefined {
    return this.#error;
  }

  /** The cameras that are producing frames now. */
  readonly serving: readonly Camera[] = $derived(
    this.#items.filter((row) => row.serving),
  );

  /** The first camera, which is the one a device pane draws. */
  readonly first: Camera | undefined = $derived(this.#items[0]);

  /** One camera's pictures and live view, shared by every pane that draws it. */
  of(camera: Camera): CameraSources {
    return { camera, still: this.#stillOf(camera), live: this.#liveOf(camera) };
  }

  /**
   * Takes what the event stream says of cameras: a new picture of one, and a
   * change of which there are. The returned function stops it.
   */
  follow(fleet: Pick<Fleet, 'subscribe'>): () => void {
    return fleet.subscribe((event) => {
      const subject = deviceIdOf(event);
      switch (event.type) {
        // The subject of a picture is its camera, and of a list its printer.
        case CAMERA_FRAME_EVENT:
          if (subject !== undefined) this.#stills.get(subject)?.heard();
          break;
        case CAMERAS_CHANGED_EVENT:
          if (this.#deviceId === undefined || this.#deviceId === subject) {
            this.#again();
          }
          break;
        // A change may have gone by unheard.
        case 'com.prusa.connect.stream.continuity.lost':
          this.#again();
          break;
        default:
      }
    });
  }

  /** The address a push camera sends its pictures to. */
  pushUrl(camera: string): string {
    return pushUrl(this.#client, camera);
  }

  /**
   * A second call while one read is in flight is given that read. A closed
   * store asks for nothing.
   */
  load(): Promise<void> {
    if (this.#closed) return Promise.resolve();
    if (this.#flight) return this.#flight;

    const flight = this.#read().finally(() => {
      if (this.#flight === flight) this.#flight = undefined;
    });
    this.#flight = flight;

    return flight;
  }

  /**
   * Reads until `done` holds of the listing, at most `tries` times, because
   * the server starts a camera after the write that declares it answered. It
   * stops waiting, and does not fail, once the store is closed or reset.
   */
  async loadUntil(
    done: (items: readonly Camera[]) => boolean,
    tries = 10,
    waitMs = 300,
  ): Promise<void> {
    const resets = this.#resets;
    const over = (): boolean => this.#closed || resets !== this.#resets;
    // A read that started before the write holds the old list.
    await this.#flight;
    for (let left = tries; left > 0 && !over(); left -= 1) {
      await this.load();
      if (over() || done(this.#items) || left === 1) return;
      await this.#pause(waitMs);
    }
  }

  // Waits, or until the store is closed.
  #pause(ms: number): Promise<void> {
    return new Promise((resolve) => {
      const end = (): void => {
        this.#timers.clear(timer);
        this.#pauses.delete(end);
        resolve();
      };
      const timer = this.#timers.set(end, ms);
      this.#pauses.add(end);
    });
  }

  /**
   * Ends every live view, every read and every wait. The page that built the store calls
   * it as it leaves.
   */
  close(): void {
    this.#closed = true;
    // A view that ends lets its still read on, so the stills close first.
    for (const still of this.#stills.values()) still.close();
    for (const live of this.#lives.values()) live.end();
    for (const end of this.#pauses) end();
  }

  /**
   * Forgets every camera this store read. The app calls it when the person
   * signed in changes, so the next person never sees the cameras of the last
   * one. A read that started before the reset records nothing.
   */
  reset(): void {
    this.#resets += 1;
    this.#flight = undefined;
    this.close();
    this.#stills.clear();
    this.#lives.clear();
    this.#closed = false;
    this.#items = [];
    this.#loading = false;
    this.#loaded = false;
    this.#error = undefined;
  }

  // Reads the list again after a change. A read already on its way may have
  // started before it.
  #again(): void {
    if (!this.#loaded && this.#flight === undefined) return;
    const flight = this.#flight ?? Promise.resolve();
    void flight.then(() => this.load());
  }

  #stillOf(camera: Camera): CameraStill {
    const { name } = camera;
    const held = this.#stills.get(name);
    if (held !== undefined) return held;

    const { timers, visibility, decode } = this.#options;
    const still = new CameraStill(
      (signal) => readPicture(this.#client, name, Date.now(), signal),
      {
        paceMs: () => this.#paceOf(name),
        openLive: () => this.#openLiveOf(name),
        onIdle: () => {
          this.#rested(name, still);
        },
        ...(timers === undefined ? {} : { timers }),
        ...(visibility === undefined ? {} : { visibility }),
        ...(decode === undefined ? {} : { decode }),
      },
    );
    this.#stills.set(name, still);
    if (this.#closed) still.close();

    return still;
  }

  // The camera that rested last goes to the end, and the pictures of those
  // that rested longest are let go.
  #rested(name: string, still: CameraStill): void {
    if (this.#stills.get(name) !== still) return;
    this.#stills.delete(name);
    this.#stills.set(name, still);
    const idle = [...this.#stills.values()].filter((row) => !row.held);
    for (const row of idle.slice(0, -IDLE_PICTURES)) row.forget();
  }

  #liveOf(camera: Camera): CameraLive | undefined {
    const { name } = camera;
    if (!camera.stream && !camera.watch) return undefined;
    // A camera that goes from one kind of stream to the other gets a view of
    // its own for each, and the panes that hold the old one let it go.
    const key = liveKey(name, camera.stream ? 'pictures' : 'video');
    const held = this.#lives.get(key);
    if (held !== undefined) return held;

    const upstream = (this.#options.upstreamOf ?? this.#upstreamOf)(camera);
    if (upstream === undefined) return undefined;

    const { timers, visibility, decodeFrame } = this.#options;
    const still = this.#stillOf(camera);
    const live = new CameraLive(upstream, {
      paceMs: () => this.#declaredOf(name),
      // A still that was closed, such as when its camera changed printers,
      // takes nothing.
      onLast: (frame, taken) => still.keep(frame, taken),
      onTurn: () => {
        still.turned();
      },
      ...(decodeFrame === undefined ? {} : { decodeFrame }),
      ...(timers === undefined ? {} : { timers }),
      ...(visibility === undefined ? {} : { visibility }),
    });
    this.#lives.set(key, live);

    return live;
  }

  #openLiveOf(name: string): CameraLive | undefined {
    return LIVE_KINDS.map((kind) => this.#lives.get(liveKey(name, kind))).find(
      (live) => live?.open === true,
    );
  }

  // Lets go of what was held for a camera that is gone or watches another
  // printer now, so the picture of one printer never stands for the other. A
  // view whose kind of stream changed ends, so no second one opens beside it.
  #reconcile(next: readonly Camera[]): void {
    for (const before of this.#items) {
      const { name } = before;
      const after = next.find((row) => row.name === name);
      const same = after?.device_id === before.device_id;
      if (same && !streamsOtherwise(before, after)) continue;
      if (!same) {
        this.#stills.get(name)?.close();
        this.#stills.delete(name);
      }
      for (const kind of LIVE_KINDS) {
        const key = liveKey(name, kind);
        this.#lives.get(key)?.end();
        this.#lives.delete(key);
      }
    }
  }

  // A camera that offers both is read as pictures, which every browser draws.
  readonly #upstreamOf = (camera: Camera): Upstream =>
    camera.stream
      ? pictureUpstream(this.#client, camera.name)
      : videoUpstream(this.#client, camera.name);

  #rowOf(name: string): Camera | undefined {
    return this.#items.find((row) => row.name === name);
  }

  #declaredOf(name: string): number | undefined {
    const row = this.#rowOf(name);

    return row === undefined ? undefined : declaredIntervalMs(row);
  }

  // What the camera declares, never faster than the page's floor. A camera
  // that is gone, or keeps no still, has no pace and is not asked.
  #paceOf(name: string): number | undefined {
    const row = this.#rowOf(name);
    if (row?.snapshot !== true || !row.serving) return undefined;

    return Math.max(
      this.#options.floorMs ?? FLEET_REFRESH_FLOOR_MS,
      declaredIntervalMs(row) ?? this.#options.refreshMs ?? DEFAULT_REFRESH_MS,
    );
  }

  async #read(): Promise<void> {
    const resets = this.#resets;
    this.#loading = true;
    try {
      const page = await readCameras(this.#client, this.#deviceId);
      if (resets !== this.#resets || this.#closed) return;
      const items = page.items ?? [];
      this.#reconcile(items);
      this.#items = items;
      this.#loaded = true;
      this.#error = undefined;
    } catch (thrown) {
      if (resets !== this.#resets || this.#closed) return;
      // The cameras read before are still the best answer there is.
      this.#error = faultOf(thrown);
    } finally {
      if (resets === this.#resets) this.#loading = false;
    }
  }
}

/** One store per pane, built where the application builds its `PrusaConnect`. */
export const createCameras = (
  client: CamerasClient,
  deviceId?: string,
  options?: CamerasOptions,
): Cameras => new Cameras(client, deviceId, options);
