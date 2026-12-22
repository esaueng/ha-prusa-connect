// One camera's live view: when it runs, what became of it, and its frames.
import type { Frame } from './camera-still.svelte';
import type { LiveKind, Upstream, UpstreamEvents } from './camera-upstream';
import { documentVisibility, type PageVisibility } from './page-visibility';
import { systemTimers, type Timers } from './timers';

/**
 * Where a live view stands:
 *
 * - `idle`: nobody watches, or the page is hidden
 * - `connecting`: no frame has arrived yet
 * - `live`: frames arrive, and they can be drawn
 * - `reconnecting`: they stopped, and the view is being opened again
 * - `failed`: it was given up. `retry` starts again
 */
export type LivePhase =
  'idle' | 'connecting' | 'live' | 'reconnecting' | 'failed';

/** What a player reads of one camera's live view. */
export interface LiveSource {
  readonly kind: LiveKind;
  readonly phase: LivePhase;
  /** What the server or the browser said, once the view has failed. */
  readonly fault: unknown;
  /**
   * Whether the element that draws the view holds a picture. It outlives
   * `live` until the last frame has become the still under it.
   */
  readonly showing: boolean;
  /** Runs the view until the returned function is called. */
  hold(): () => void;
  /** Opens a view that failed again. */
  retry(): void;
  /** Draws the view on a `video` or a `canvas`, by `kind`, until released. */
  attach(node: HTMLVideoElement | HTMLCanvasElement): () => void;
  /** The frame on screen, as a picture. */
  grab(): Promise<Blob | undefined>;
  /** Keeps the view running on a hidden page, for picture-in-picture. */
  pin(): () => void;
}

export interface CameraLiveOptions {
  /** The gap the camera leaves between two frames, when it says. */
  readonly paceMs?: () => number | undefined;
  /** Takes the last frame of a view that ends, so the still under it is that frame. */
  readonly onLast?: (frame: Frame, taken: number) => Promise<void>;
  /** Called before the view opens, and once it ended or failed. */
  readonly onTurn?: () => void;
  readonly timers?: Timers;
  readonly visibility?: PageVisibility;
  /** Decodes one picture of a stream, and rejects when it is none. */
  readonly decodeFrame?: (picture: Blob) => Promise<ImageBitmap>;
}

/** A picture of the stream that has not been decoded yet. */
interface Arrival {
  readonly picture: Blob;
  readonly at: number;
  /** The connection it came on. */
  readonly view: number;
}

/** The view opened, and no frame ever came or none came any more. */
export class NoFrames extends Error {
  override readonly name = 'NoFrames';
}

/** How long a view may take to show its first frame. */
const FIRST_FRAME_MS = 15_000;

/** How long a view may show no new frame before it is opened again. */
const STALL_MS = 6000;

/**
 * The same two for a stream of pictures whose camera names no pace, until its
 * frames have shown one. One that sends a picture every half minute is working.
 */
const PICTURES_MS = 45_000;

/** A camera may miss this many frames of its pace. */
const STALL_PACES = 4;

/** The gaps a pace is read from, and how many have to be seen first. */
const GAPS_KEPT = 8;
const GAPS_NEEDED = 3;

/** The wait before each try to get a view back. After the last, it failed. */
const BACKOFF_MS = [1000, 2000, 4000, 8000, 8000] as const;

/** A view that never showed a frame is tried once more, then it failed. */
const FIRST_TRIES = 1;

/** A view that ran this long starts its tries from the first again. */
const STEADY_MS = 10_000;

/** So the view stays open while a person goes from a tile to the large view. */
const LINGER_MS = 300;

/** The refusals another try cannot change. */
const PERMANENT: ReadonlySet<unknown> = new Set([400, 401, 403, 406, 415]);

const isPermanent = (reason: unknown): boolean =>
  typeof reason === 'object' &&
  reason !== null &&
  'status' in reason &&
  PERMANENT.has(reason.status);

const blobOf = (canvas: HTMLCanvasElement): Promise<Blob | undefined> =>
  new Promise((resolve) => {
    canvas.toBlob(
      (blob) => {
        resolve(blob ?? undefined);
      },
      'image/jpeg',
      0.92,
    );
  });

const paint = (canvas: HTMLCanvasElement, bitmap: ImageBitmap): void => {
  if (canvas.width !== bitmap.width) canvas.width = bitmap.width;
  if (canvas.height !== bitmap.height) canvas.height = bitmap.height;
  canvas.getContext('2d')?.drawImage(bitmap, 0, 0);
};

/** What a video shows now. The copy is made before this returns. */
const frameOf = (video: HTMLVideoElement): Promise<Blob | undefined> => {
  if (video.videoWidth === 0) return Promise.resolve(undefined);
  const canvas = document.createElement('canvas');
  canvas.width = video.videoWidth;
  canvas.height = video.videoHeight;
  canvas.getContext('2d')?.drawImage(video, 0, 0);

  return blobOf(canvas);
};

/**
 * A shared object per camera, so a class (svelte-5.md). Every pane that shows
 * the camera live shares one connection, and a new one opens only after the
 * last was closed: some cameras serve one viewer.
 */
export class CameraLive implements LiveSource {
  readonly #upstream: Upstream;
  readonly #paceMs: () => number | undefined;
  readonly #onLast:
    ((frame: Frame, taken: number) => Promise<void>) | undefined;
  readonly #onTurn: (() => void) | undefined;
  readonly #timers: Timers;
  readonly #visibility: PageVisibility;
  readonly #decodeFrame: (picture: Blob) => Promise<ImageBitmap>;

  #phase = $state<LivePhase>('idle');
  #fault = $state.raw<unknown>(undefined);
  #showing = $state(false);
  #video = $state.raw<MediaStream | undefined>(undefined);

  // What follows is never drawn.
  /* eslint-disable svelte/prefer-svelte-reactivity */
  readonly #nodes = new Set<HTMLVideoElement | HTMLCanvasElement>();
  /* eslint-enable svelte/prefer-svelte-reactivity */
  #holders = 0;
  #pins = 0;
  #close: (() => void) | undefined;
  #timer: number | undefined;
  #linger: number | undefined;
  #tries = 0;
  // The first frame of the view that runs, and the newest frame of any.
  #since: number | undefined;
  #frameAt = 0;
  // The gaps between the camera's last frames, none across two views.
  #gaps: number[] = [];
  // The newest picture that arrived, and the last one that was drawn.
  #arrival: Arrival | undefined;
  #drawn: { picture: Blob; bitmap: ImageBitmap } | undefined;
  #drawing = false;
  // Counts the connections. A picture of a closed one is not drawn.
  #view = 0;
  #unwatch: (() => void) | undefined;

  constructor(upstream: Upstream, options: CameraLiveOptions = {}) {
    this.#upstream = upstream;
    this.#paceMs = options.paceMs ?? (() => undefined);
    this.#onLast = options.onLast;
    this.#onTurn = options.onTurn;
    this.#timers = options.timers ?? systemTimers;
    this.#visibility = options.visibility ?? documentVisibility;
    this.#decodeFrame =
      options.decodeFrame ?? ((picture) => createImageBitmap(picture));
  }

  get kind(): LiveKind {
    return this.#upstream.kind;
  }

  /** Read-only by design: `hold` and `retry` move it. */
  get phase(): LivePhase {
    return this.#phase;
  }

  /** Whether the view holds the camera, or is about to again. */
  get open(): boolean {
    return this.#phase !== 'idle' && this.#phase !== 'failed';
  }

  get fault(): unknown {
    return this.#fault;
  }

  get showing(): boolean {
    return this.#showing;
  }

  hold(): () => void {
    this.#holders += 1;
    if (this.#linger !== undefined) {
      this.#timers.clear(this.#linger);
      this.#linger = undefined;
    }
    this.#unwatch ??= this.#visibility.onChange(() => {
      // A view given up while nobody looked deserves another try once
      // somebody does.
      if (this.#phase === 'failed' && !isPermanent(this.#fault)) {
        this.#phase = 'idle';
      }
      this.#follow();
    });
    this.#follow();

    let held = true;

    return () => {
      if (!held) return;
      held = false;
      this.#holders -= 1;
      if (this.#holders > 0) return;
      this.#linger = this.#timers.set(() => {
        this.#linger = undefined;
        this.end();
      }, LINGER_MS);
    };
  }

  retry(): void {
    if (this.#phase !== 'failed') return;
    this.#phase = 'idle';
    this.#follow();
  }

  attach(node: HTMLVideoElement | HTMLCanvasElement): () => void {
    this.#nodes.add(node);
    // Read here, so the attachment runs again when the view is opened again.
    const video = this.#video;
    if (node instanceof HTMLVideoElement) {
      if (node.srcObject !== (video ?? null)) node.srcObject = video ?? null;
    } else if (this.#drawn !== undefined) {
      paint(node, this.#drawn.bitmap);
    }

    return () => {
      // The picture goes with the last element that drew it, so it is kept
      // while it is still there.
      if (this.#nodes.size === 1 && this.#showing) this.#leave();
      this.#nodes.delete(node);
    };
  }

  async grab(): Promise<Blob | undefined> {
    if (this.kind === 'pictures') return this.#drawn?.picture;
    for (const node of this.#nodes) {
      if (node instanceof HTMLVideoElement && node.videoWidth > 0) {
        return frameOf(node);
      }
    }

    return undefined;
  }

  /** Hands the frame on screen to the still, with the time it arrived. */
  async share(): Promise<void> {
    // Handed on before it is encoded, so the still knows the order in which
    // the frames were taken.
    await this.#onLast?.(this.grab(), this.#frameAt);
  }

  pin(): () => void {
    this.#pins += 1;
    let pinned = true;

    return () => {
      if (!pinned) return;
      pinned = false;
      this.#pins -= 1;
      this.#follow();
    };
  }

  /** Stops at once whoever watches. The page that leaves calls it. */
  end(): void {
    if (this.#linger !== undefined) this.#timers.clear(this.#linger);
    this.#linger = undefined;
    this.#unwatch?.();
    this.#unwatch = undefined;
    this.#stop('idle');
  }

  // Brings the view in line with who watches and whether they can see it.
  #follow(): void {
    const wanted =
      this.#holders > 0 && (!this.#visibility.hidden || this.#pins > 0);
    if (!wanted) {
      if (this.#phase !== 'failed') this.#stop('idle');

      return;
    }
    if (this.#phase !== 'idle') return;
    this.#tries = 0;
    this.#fault = undefined;
    this.#phase = 'connecting';
    this.#onTurn?.();
    this.#open();
  }

  #open(): void {
    this.#since = undefined;
    let current = true;
    let close: (() => void) | undefined;
    this.#close = () => {
      current = false;
      close?.();
    };
    const events: UpstreamEvents = {
      onVideo: (stream) => {
        if (current) this.#video = stream;
      },
      onFrame: (picture) => {
        if (!current) return;
        const at = Date.now();
        if (picture === undefined) {
          this.#frame(at);

          return;
        }
        this.#arrival = { picture, at, view: this.#view };
        void this.#draw();
      },
      onEnd: (reason) => {
        if (current) this.#lost(reason);
      },
    };
    try {
      close = this.#upstream.open(events);
    } catch (reason) {
      // A browser without WebRTC.
      this.#lost(reason);

      return;
    }
    this.#expect(Math.max(FIRST_FRAME_MS, this.#stallMs()));
  }

  // A frame is due within `ms`, or the view counts as lost.
  #expect(ms: number): void {
    this.#clear();
    this.#timer = this.#timers.set(() => {
      this.#lost(new NoFrames());
    }, ms);
  }

  // A frame that arrived `at` was decoded. Only that makes a view live and
  // starts the wait for the next one: bytes that are no picture show nothing.
  #frame(at: number): void {
    if (this.#since !== undefined) {
      this.#gaps = [...this.#gaps, at - this.#frameAt].slice(-GAPS_KEPT);
    }
    this.#since ??= at;
    this.#frameAt = at;
    if (this.#tries > 0 && at - this.#since >= STEADY_MS) this.#tries = 0;
    this.#phase = 'live';
    this.#showing = true;
    this.#expect(this.#stallMs());
  }

  // How long this view may go without a frame. The pace a camera names is that
  // of its stills, and a stream is often faster, so the gaps between its frames
  // decide once a few were seen. One that sends five a second is then missed
  // after seconds, and one that sends two a minute is not.
  #stallMs(): number {
    if (this.kind === 'video') return STALL_MS;
    const pace =
      this.#gaps.length < GAPS_NEEDED
        ? this.#paceMs()
        : Math.max(...this.#gaps);

    return pace === undefined
      ? PICTURES_MS
      : Math.max(STALL_MS, STALL_PACES * pace);
  }

  #lost(reason: unknown): void {
    const began = this.#phase !== 'connecting';
    const tries = began ? BACKOFF_MS.length : FIRST_TRIES;
    if (isPermanent(reason) || this.#tries >= tries) {
      this.#fault = reason ?? new NoFrames();
      this.#stop('failed');

      return;
    }
    this.#stop(began ? 'reconnecting' : 'connecting');
    const wait = BACKOFF_MS[this.#tries] ?? 0;
    this.#tries += 1;
    this.#timer = this.#timers.set(() => {
      this.#open();
    }, wait);
  }

  #stop(next: LivePhase): void {
    this.#clear();
    if (this.#showing && this.#phase === 'live') this.#leave();
    this.#close?.();
    this.#close = undefined;
    this.#view += 1;
    this.#arrival = undefined;
    const ended = this.open && (next === 'idle' || next === 'failed');
    this.#phase = next;
    if (ended) this.#onTurn?.();
  }

  // The last frame becomes the still, and the element that drew it stays on
  // screen until it has, so the picture never jumps back to an older one.
  #leave(): void {
    const taken = this.#frameAt;
    void this.share()
      .catch(() => undefined)
      .finally(() => {
        // A view that opened again since has a newer frame on screen.
        if (this.#phase === 'live' || this.#frameAt !== taken) return;
        this.#showing = false;
        this.#drawn?.bitmap.close();
        this.#drawn = undefined;
      });
  }

  // Draws the newest picture on every canvas. A picture that arrives while
  // one is being decoded is drawn after it, and those between are skipped.
  async #draw(): Promise<void> {
    if (this.#drawing) return;
    this.#drawing = true;
    for (;;) {
      const next = this.#arrival;
      if (next === undefined) break;
      this.#arrival = undefined;
      const bitmap = await this.#decodeFrame(next.picture).catch(
        () => undefined,
      );
      // One that cannot be drawn is skipped, and the next one follows.
      if (bitmap === undefined) continue;
      if (next.view !== this.#view) {
        bitmap.close();
        continue;
      }
      for (const node of this.#nodes) {
        if (node instanceof HTMLCanvasElement) paint(node, bitmap);
      }
      this.#drawn?.bitmap.close();
      this.#drawn = { picture: next.picture, bitmap };
      this.#frame(next.at);
    }
    this.#drawing = false;
  }

  #clear(): void {
    if (this.#timer === undefined) return;
    this.#timers.clear(this.#timer);
    this.#timer = undefined;
  }
}
