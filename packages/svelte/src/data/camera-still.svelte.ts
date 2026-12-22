// One camera's still picture, kept current while somebody looks at it.
import type { StillAnswer } from './services/cameras';
import { documentVisibility, type PageVisibility } from './page-visibility';
import { systemTimers, type Timers } from './timers';

/** One picture on screen: the address an `img` draws, its bytes and its time. */
export interface CameraPicture {
  readonly url: string;
  readonly blob: Blob;
  /** When the camera took it, in milliseconds of this browser's clock. */
  readonly taken: number;
}

/**
 * What the last reads say of the camera:
 *
 * - `waiting`: nothing has answered yet
 * - `shown`: the picture is the camera's newest
 * - `empty`: the camera has sent no picture
 * - `silent`: the camera is not answering. A picture held is its last one
 */
export type StillStatus = 'waiting' | 'shown' | 'empty' | 'silent';

/** A frame of a live view, or what gives it once it is encoded. */
export type Frame = Blob | Promise<Blob | undefined>;

/** What a player reads of one camera's pictures. */
export interface StillSource {
  readonly picture: CameraPicture | undefined;
  readonly status: StillStatus;
  /** A picture somebody asked for by hand is on its way. */
  readonly refreshing: boolean;
  /** Whether a pane draws the camera now, so its pictures are read. */
  readonly held: boolean;
  /** How old a picture may be before the camera counts as not answering. */
  readonly lateAfterMs: number;
  /**
   * Reads pictures until the returned function is called. With `everyMs`, one
   * at each multiple of it on the clock; without, at the camera's own pace.
   */
  hold(everyMs?: number): () => void;
  /** Reads a new picture now, for a pane that draws the camera. */
  refresh(): Promise<void>;
  /**
   * Shows a frame of a live view. It counts from this call, however long its
   * encoding takes.
   */
  keep(frame: Frame, taken: number): Promise<void>;
}

/** An open live view, as the still of its camera needs it. */
export interface OpenLive {
  /** Hands the frame on screen to the still. */
  share(): Promise<void>;
}

export interface CameraStillOptions {
  /**
   * The wait between two reads that the camera and the page allow, or
   * undefined for a camera that keeps no still, which is never asked for one.
   */
  readonly paceMs: () => number | undefined;
  readonly timers?: Timers;
  readonly visibility?: PageVisibility;
  /** Resolves once the picture at an address can be drawn, and rejects when it cannot. */
  readonly decode?: (url: string) => Promise<void>;
  /**
   * The live view that is open on this camera now. While there is one, every
   * read takes its newest frame and asks the server nothing, because some
   * cameras serve one reader. `turned` says when that changes.
   */
  readonly openLive?: () => OpenLive | undefined;
  /** Called when nobody looks at this camera any more. */
  readonly onIdle?: () => void;
}

/**
 * How long one read may take. Longer than the server waits for a camera, with
 * room for a slow link to bring the picture.
 */
const READ_LIMIT_MS = 30_000;

/** The longest wait between two reads of a camera that does not answer. */
const BACKOFF_LIMIT_MS = 30_000;

/** How long a camera that announces its pictures counts as one that does. */
const ANNOUNCED_MS = 5 * 60_000;

/**
 * The wait between two reads of a camera that announces its pictures. Each
 * announcement reads one at once, so this only covers a lost event.
 */
const ANNOUNCED_PACE_MS = 30_000;

/** Two reads in a row without a picture, and the camera is not answering. */
const SILENT_MISSES = 2;

const LATE_MS = 150_000;
const LATE_PACES = 4;

/** Old addresses are let go after the elements that draw them moved on. */
const REVOKE_MS = 1000;

const decodeImage = async (url: string): Promise<void> => {
  const image = new Image();
  image.src = url;
  await image.decode();
};

/**
 * A shared object per camera, so a class (svelte-5.md). Two panes that draw
 * one camera read one picture. One read runs at a time, so a link slower than
 * the pace shows each picture when it has arrived.
 */
export class CameraStill implements StillSource {
  readonly #read: (signal: AbortSignal) => Promise<StillAnswer | undefined>;
  readonly #paceMs: () => number | undefined;
  readonly #timers: Timers;
  readonly #visibility: PageVisibility;
  readonly #decode: (url: string) => Promise<void>;
  readonly #openLive: () => OpenLive | undefined;
  readonly #onIdle: (() => void) | undefined;

  #picture = $state.raw<CameraPicture | undefined>(undefined);
  #answered = $state(false);
  #misses = $state(0);
  // The last read failed, rather than answering that there is no picture.
  #failed = $state(false);
  #asked = $state(0);

  // The pace each pane asked for. Nothing draws it.
  // eslint-disable-next-line svelte/prefer-svelte-reactivity
  readonly #holds = new Map<symbol, number | undefined>();
  #timer: number | undefined;
  #flight: Promise<void> | undefined;
  #ending: AbortController | undefined;
  #again = false;
  #readAt: number | undefined;
  #heardAt: number | undefined;
  // The server's stamp of the last picture it gave, and whether the picture on
  // screen came from elsewhere since.
  #stamp: string | undefined;
  #kept = false;
  // The order pictures arrived in, and the place of the one on screen in it.
  // One that takes long to decode may be ready after a newer one.
  #arrived = 0;
  #shown = 0;
  // Counts the times it was let go. A picture from before is not shown after.
  #era = 0;
  // Set once and for good. `#start` is the one way to a read and `#show` the
  // one way to a picture, and neither goes on after it.
  #closed = false;
  #unwatch: (() => void) | undefined;

  constructor(
    read: (signal: AbortSignal) => Promise<StillAnswer | undefined>,
    options: CameraStillOptions,
  ) {
    this.#read = read;
    this.#paceMs = options.paceMs;
    this.#timers = options.timers ?? systemTimers;
    this.#visibility = options.visibility ?? documentVisibility;
    this.#decode = options.decode ?? decodeImage;
    this.#openLive = options.openLive ?? (() => undefined);
    this.#onIdle = options.onIdle;
  }

  /** Read-only by design: the picture is the camera's. */
  get picture(): CameraPicture | undefined {
    return this.#picture;
  }

  get status(): StillStatus {
    if (this.#picture === undefined) {
      if (!this.#answered) return 'waiting';

      return this.#failed ? 'silent' : 'empty';
    }

    return this.#misses >= SILENT_MISSES ? 'silent' : 'shown';
  }

  get refreshing(): boolean {
    return this.#asked > 0;
  }

  get lateAfterMs(): number {
    return Math.max(LATE_MS, LATE_PACES * (this.#paceMs() ?? 0));
  }

  get held(): boolean {
    return this.#holds.size > 0;
  }

  hold(everyMs?: number): () => void {
    const holder = Symbol('hold');
    const first = !this.held;
    this.#holds.set(holder, everyMs);
    if (first) {
      this.#unwatch = this.#visibility.onChange(() => {
        if (this.#visibility.hidden) this.#rest();
        else this.#plan(true);
      });
    }
    this.#plan(first);

    return () => {
      if (!this.#holds.delete(holder)) return;
      if (this.held) {
        this.#plan();

        return;
      }
      this.#unwatch?.();
      this.#unwatch = undefined;
      this.#rest();
      this.#onIdle?.();
    };
  }

  async refresh(): Promise<void> {
    if (this.#paceMs() === undefined) return;
    this.#asked += 1;
    try {
      // A read on its way may carry a picture older than this call.
      await this.#flight;
      // The page may have been hidden, or the pane gone, while it waited.
      if (this.held && !this.#visibility.hidden) await this.#start();
    } finally {
      this.#asked -= 1;
    }
  }

  async keep(frame: Frame, taken: number): Promise<void> {
    const turn = this.#nextTurn();
    const blob = frame instanceof Blob ? frame : await frame;
    // A live view that stalls has the same frame to give again, and a video
    // encodes it anew each time, so its time tells and not its bytes.
    const again = this.#kept && this.#picture?.taken === taken;
    if (blob === undefined || again) return;
    await this.#show(blob, taken, true, turn);
  }

  /**
   * The live view of the camera is about to open, or has ended. A read on its
   * way is given up before it opens.
   */
  turned(): void {
    if (this.#openLive() !== undefined) this.#rest();
    this.#plan(true);
  }

  /** The camera announced a picture, so it is read at once. */
  heard(): void {
    this.#heardAt = Date.now();
    if (!this.held || this.#visibility.hidden) return;
    if (this.#flight === undefined) void this.#start();
    else this.#again = true;
  }

  /** Lets the picture go. The next pane that draws the camera reads one. */
  forget(): void {
    this.#era += 1;
    this.#rest();
    this.#drop();
    this.#picture = undefined;
    this.#answered = false;
    this.#misses = 0;
    this.#failed = false;
    this.#readAt = undefined;
    this.#stamp = undefined;
    this.#kept = false;
  }

  /**
   * Ends the still for good. A pane that still holds it, a read or a frame on
   * its way, and a live view that ends later all find it closed.
   */
  close(): void {
    this.#closed = true;
    this.forget();
  }

  // Sets the next read. With `soon`, a pane was just opened or the page was
  // just shown, so a camera that is behind is read at once, however often it
  // failed to answer while nobody looked.
  #plan(soon = false): void {
    this.#clear();
    if (!this.held || this.#visibility.hidden || this.#flight !== undefined) {
      return;
    }
    const pace = this.#paceMs();
    if (pace === undefined) return;
    const wait = this.#waitMs(pace, soon);
    if (wait <= 0) void this.#start();
    else this.#timer = this.#timers.set(() => void this.#start(), wait);
  }

  #waitMs(pace: number, soon: boolean): number {
    const now = Date.now();
    const readAt = this.#readAt;
    if (readAt === undefined) return 0;
    if (this.#heardAt !== undefined && this.#heardAt > readAt) return 0;

    const announced =
      this.#heardAt !== undefined && now - this.#heardAt < ANNOUNCED_MS;
    const own = announced ? Math.max(pace, ANNOUNCED_PACE_MS) : pace;

    let wait = Number.POSITIVE_INFINITY;
    for (const every of this.#holds.values()) {
      const due =
        every === undefined ? readAt + own - now : every - (now % every);
      // Missed a whole round, such as while the page was hidden.
      const missed = every !== undefined && now - readAt >= every;
      wait = Math.min(wait, soon && missed ? 0 : due);
    }
    if (this.#misses === 0 || soon) return wait;

    const backoff = Math.min(BACKOFF_LIMIT_MS, own * 2 ** this.#misses);

    return Math.max(wait, readAt + backoff - now);
  }

  #start(): Promise<void> {
    if (this.#flight !== undefined) return this.#flight;
    this.#clear();
    if (this.#closed || this.#paceMs() === undefined) return Promise.resolve();
    this.#readAt = Date.now();
    this.#again = false;

    const ending = new AbortController();
    this.#ending = ending;
    const limit = this.#timers.set(() => {
      ending.abort(new Error('the picture took too long'));
    }, READ_LIMIT_MS);

    // A view that has no frame yet says nothing of the camera.
    const taking =
      this.#openLive()
        ?.share()
        .catch(() => undefined) ?? this.#take(ending.signal);
    const flight = taking.finally(() => {
      this.#timers.clear(limit);
      if (this.#flight !== flight) return;
      this.#flight = undefined;
      this.#ending = undefined;
      if (this.#again && this.held && !this.#visibility.hidden) {
        void this.#start();
      } else this.#plan();
    });
    this.#flight = flight;

    return flight;
  }

  async #take(signal: AbortSignal): Promise<void> {
    try {
      const answer = await this.#read(signal);
      if (signal.aborted) throw signal.reason;
      if (answer === undefined) {
        this.#missed(false);

        return;
      }
      const seen = answer.stamp !== '' && answer.stamp === this.#stamp;
      this.#stamp = answer.stamp;
      // The frame a live view left is newer than a picture the server gave
      // before it.
      if (
        this.#kept &&
        (seen || answer.taken < (this.#picture?.taken ?? 0)) &&
        answer.stamp !== ''
      ) {
        this.#answer();

        return;
      }
      if (await this.#show(answer.blob, answer.taken, false)) return;
      throw new Error('the picture cannot be drawn');
    } catch {
      // A read this store let go says nothing of the camera.
      if (this.#ending?.signal === signal) this.#missed(true);
    }
  }

  // Shows a picture once it can be drawn, unless a newer one is on screen by
  // then. `live` says that it is a frame of a live view. False is a picture
  // that cannot be drawn.
  async #show(
    blob: Blob,
    taken: number,
    live: boolean,
    { era, place } = this.#nextTurn(),
  ): Promise<boolean> {
    if (this.#closed || era !== this.#era) return true;
    const url = URL.createObjectURL(blob);
    try {
      await this.#decode(url);
    } catch {
      URL.revokeObjectURL(url);

      return false;
    }
    if (era !== this.#era) {
      URL.revokeObjectURL(url);

      return true;
    }
    this.#answer();
    if (this.#overtaken(place, taken, live)) {
      URL.revokeObjectURL(url);

      return true;
    }
    this.#drop();
    this.#picture = { url, blob, taken };
    this.#shown = place;
    this.#kept = live;

    return true;
  }

  #nextTurn(): { era: number; place: number } {
    this.#arrived += 1;

    return { era: this.#era, place: this.#arrived };
  }

  // Two pictures of one source are as old as the order they arrived in. A
  // still and a live frame are compared by the time they were taken, because
  // the server may answer with a picture from before the live view.
  #overtaken(place: number, taken: number, live: boolean): boolean {
    const shown = this.#picture;
    if (shown === undefined) return false;

    return live === this.#kept ? place < this.#shown : taken < shown.taken;
  }

  #answer(): void {
    this.#answered = true;
    this.#misses = 0;
    this.#failed = false;
  }

  #missed(failed: boolean): void {
    this.#answered = true;
    this.#misses += 1;
    this.#failed = failed;
  }

  // Stops the clock and the read on its way.
  #rest(): void {
    this.#clear();
    const ending = this.#ending;
    this.#ending = undefined;
    this.#flight = undefined;
    // A picture that was on its way is owed to the next pane.
    if (ending !== undefined) this.#readAt = undefined;
    ending?.abort();
  }

  #clear(): void {
    if (this.#timer === undefined) return;
    this.#timers.clear(this.#timer);
    this.#timer = undefined;
  }

  #drop(): void {
    const old = this.#picture?.url;
    if (old === undefined) return;
    setTimeout(() => {
      URL.revokeObjectURL(old);
    }, REVOKE_MS);
  }
}
