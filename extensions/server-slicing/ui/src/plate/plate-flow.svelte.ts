// Saving, slicing and printing one plate. A class, because the Print button,
// its menu and the status line read the same flow (svelte-5.md). The plate is
// saved as a 3MF project, one object per part, and sliced once per change: a
// print, a download and a plain slice reuse the G-code of a plate that has not
// changed since. Save STL still writes the placed parts as one STL.
import {
  describeFault,
  type FaultText,
  type MessageParams,
} from '@prusa/connect-ui/i18n';

import type { Job, JobModel } from '../api';
import { makeSTL, type PlacedMesh } from '../views/prepare-panel/model';
import {
  placedName,
  queueBlockOf,
  type PrepareApi,
} from '../views/prepare-panel/prepare-api';
import type { PresetSelection } from '../api';
import type { Values } from './presets';
import { canRecheckQueue, type QueueBlock } from './printers';
import {
  PageClosed,
  PlateChanged,
  type SendGuard,
  type SendSnapshot,
  stillSendable,
} from './sendable';

/**
 * How long the page waits before it reads a running job again, when the
 * server answered at once with nothing new: it holds a few waiting reads
 * only, and answers the others at once.
 */
export const JOB_POLL_MS = 1000;

/** How long one read of a running job waits for it to change, in seconds. */
export const FOLLOW_WAIT_S = 5;

/** What the flow slices a plate for. Only a plain slice is given up on a change. */
export type SliceKind = 'slice' | 'download' | 'send';

/** The job the flow is slicing, as the page shows it. */
export interface Slicing {
  readonly state: Job['state'];
  readonly stage: Job['stage'];
  /** 0 to 100, or undefined while the slicer says nothing about how far it is. */
  readonly percent: number | undefined;
  /** What PrusaSlicer last printed, in its own words. */
  readonly step: string | undefined;
}

/** The job of a slice ended canceled, which a person asked for. */
export class SliceCanceled extends Error {
  override readonly name = 'SliceCanceled';
  constructor() {
    super('The slicing job was canceled');
  }
}

/** What the flow is doing now. */
export type FlowStep = 'idle' | 'saving' | 'slicing' | 'sending' | 'queueing';

/** What the person, or the page on its own, asked the flow for. */
export type FlowAction = 'save' | 'slice' | 'print' | 'queue' | 'download';

/** Everything one slice of the plate depends on. */
export interface PlateInput {
  /**
   * Names the plate's parts as they are: the plate's revision, which every
   * change to a part moves on, however small.
   */
  readonly meshKey: string;
  /**
   * Names the pictures the project carries for the printer, by their sizes
   * and formats. A preset that asks for others needs a new project, though
   * the parts are the same.
   */
  readonly pictures?: string;
  /** The file the plate came from, for the name of the saved files. */
  readonly name: string;
  /** The files in Storage the parts were read from, each once. */
  readonly models?: readonly JobModel[];
  /** The placed parts, for Save STL. */
  readonly meshes: readonly PlacedMesh[];
  /** Writes the plate as the project it is sliced as. */
  readonly project: () => Promise<Blob>;
  readonly storage: string;
  /** The presets the plate is sliced with, once each one is known. */
  readonly presets: PresetSelection | undefined;
  /** The settings changed over the presets. */
  readonly overrides: Values;
}

/** A sentence the page shows once a step has ended, as a catalogue key. */
export interface FlowNotice {
  readonly key: string;
  readonly params: MessageParams;
}

/** How long after it closed the page still tries to stop its job. */
const ABANDON_MS = 10_000;

/** Rejects once the signal is aborted, however long `step` still takes. */
const until = <T>(step: Promise<T>, signal: AbortSignal): Promise<T> =>
  new Promise((resolve, reject) => {
    const stop = (): void => {
      const reason: unknown = signal.reason;
      reject(reason instanceof Error ? reason : new Error(String(reason)));
    };
    if (signal.aborted) stop();
    signal.addEventListener('abort', stop, { once: true });
    void step.then(resolve, reject).finally(() => {
      signal.removeEventListener('abort', stop);
    });
  });

const ENDED: ReadonlySet<Job['state']> = new Set([
  'done',
  'failed',
  'canceled',
]);

/** Waits `ms`, or rejects when the signal aborts first. */
const pause = (ms: number, signal: AbortSignal): Promise<void> =>
  new Promise((resolve, reject) => {
    const timer = setTimeout(done, ms);
    function done(): void {
      signal.removeEventListener('abort', stop);
      resolve();
    }
    function stop(): void {
      clearTimeout(timer);
      reject(
        signal.reason instanceof Error ? signal.reason : new Error('aborted'),
      );
    }
    signal.addEventListener('abort', stop, { once: true });
  });

/** A text that changes whenever the G-code of the plate would. */
export const signatureOf = (
  input: Pick<PlateInput, 'meshKey' | 'presets' | 'overrides' | 'storage'>,
): string =>
  JSON.stringify([
    input.meshKey,
    input.presets ?? null,
    Object.entries(input.overrides).sort(([a], [b]) => a.localeCompare(b)),
    input.storage,
  ]);

/** True when `thrown`, or an error it was caused by, is `reason`. */
const causedBy = (thrown: unknown, reason: unknown): boolean => {
  let at: unknown = thrown;
  for (
    let depth = 0;
    depth < 4 && typeof at === 'object' && at !== null;
    depth += 1
  ) {
    if (at === reason || at instanceof PlateChanged) return true;
    at = 'cause' in at ? at.cause : undefined;
  }
  return false;
};

/**
 * What each step of one action waits under: the guard it calls before every
 * request and after every wait, and the signal every request is sent with.
 */
interface Send {
  readonly guard: SendGuard;
  readonly signal: AbortSignal;
}

export class PlateFlow {
  #step = $state<FlowStep>('idle');
  #acting = $state<FlowAction>();
  #fault = $state.raw<FaultText | undefined>(undefined);
  #notice = $state.raw<FlowNotice | undefined>(undefined);
  #sliced = $state.raw<{ signature: string; job: Job } | undefined>(undefined);
  #queue = $state.raw<{ printer: string; block: QueueBlock | undefined }>();
  #waiting = $state.raw<Readonly<Record<string, number | undefined>>>({});
  #current = $state.raw<
    { signature: string; job: Job; kind: SliceKind } | undefined
  >(undefined);
  /**
   * The job a cancel is on its way for or reached the server for, so it is
   * sent once for each job. A cancel that fails clears it, and the next
   * press sends it again.
   */
  #canceled: string | undefined;
  /** The job of a print the person canceled, which is never sent. */
  #unwanted: string | undefined;
  /** The last request of a print is out, so it can no longer be taken back. */
  #committed = false;
  #saved: { meshKey: string; storage: string; path: string } | undefined;
  #savedProject:
    | { meshKey: string; pictures: string; storage: string; path: string }
    | undefined;
  readonly #api: PrepareApi;
  readonly #signal: AbortSignal;
  /**
   * What a request about the job on the server is sent with. Such a request
   * outlives the page for a moment, or the server would go on with a job
   * nobody follows. It ends when the person signs out, since it would then
   * go out as someone else.
   */
  readonly #jobSignal: AbortSignal;
  readonly #pollMs: number;

  constructor(api: PrepareApi, signal: AbortSignal, pollMs = JOB_POLL_MS) {
    this.#api = api;
    this.#signal = signal;
    this.#pollMs = pollMs;
    const late = new AbortController();
    const close = (): void => {
      setTimeout(() => {
        late.abort();
      }, ABANDON_MS);
    };
    if (signal.aborted) close();
    else signal.addEventListener('abort', close, { once: true });
    this.#jobSignal = api.signedIn
      ? AbortSignal.any([late.signal, api.signedIn])
      : late.signal;
  }

  get step(): FlowStep {
    return this.#step;
  }

  get busy(): boolean {
    return this.#step !== 'idle';
  }

  /** What the steps under way are for, so the button pressed shows them. */
  get acting(): FlowAction | undefined {
    return this.#acting;
  }

  /** A print or a queue entry was asked for and is on its way. */
  get sending(): boolean {
    return this.#acting === 'print' || this.#acting === 'queue';
  }

  /** The job being sliced, while one is. */
  get slicing(): Slicing | undefined {
    const job = this.#current?.job;
    if (!job) return undefined;
    return {
      state: job.state,
      stage: job.stage,
      percent:
        job.state === 'running' && job.progress >= 0 ? job.progress : undefined,
      step: job.step,
    };
  }

  /** The plate a plain slice is under way for, by its signature. */
  get slicingFor(): string | undefined {
    const current = this.#current;
    return current?.kind === 'slice' ? current.signature : undefined;
  }

  /**
   * Asks the server to stop the job being sliced. The flow goes on reading it
   * until it has ended, so the page shows it stopping and then canceled.
   */
  async cancel(): Promise<void> {
    const current = this.#current;
    if (
      !current ||
      ENDED.has(current.job.state) ||
      this.#canceled === current.job.id
    )
      return;
    const fault = this.#fault;
    this.#canceled = current.job.id;
    // Whatever the server answers, and however soon the job is done, the
    // person no longer wants this print.
    if (current.kind === 'send') this.#unwanted = current.job.id;
    try {
      const job = await this.#api.cancel(current.job.id, this.#jobSignal);
      if (this.#fault === fault) this.#fault = undefined;
      if (this.#current?.job.id === job.id)
        this.#current = { ...this.#current, job };
    } catch (thrown) {
      // A job that ended as the cancel went out has nothing left to stop.
      const refused = describeFault(thrown);
      if (refused.code === 'server-slicing/JOB_FINISHED') {
        if (this.#fault === fault) this.#fault = undefined;
        return;
      }
      if (this.#canceled === current.job.id) this.#canceled = undefined;
      if (!this.#signal.aborted && this.#current?.job.id === current.job.id)
        this.#fault = refused;
    }
  }

  /**
   * Takes back a print or a queue entry before it reached the printer. `stop`
   * aborts the signal the flow was built with, in the same turn as the last
   * request is found not to be out, so nothing can pass between the two. The
   * job on the server is stopped with it. It answers false, and stops
   * nothing, once that request is out.
   */
  withdraw(stop: () => void): boolean {
    if (!this.sending || this.#committed) return false;
    stop();
    return true;
  }

  get fault(): FaultText | undefined {
    return this.#fault;
  }

  get notice(): FlowNotice | undefined {
    return this.#notice;
  }

  queueBlock(printer: string | undefined): QueueBlock | undefined {
    const queue = this.#queue;
    return queue && queue.printer === printer ? queue.block : 'queueChecking';
  }

  waitingFor(printer: string): number | undefined {
    return Object.hasOwn(this.#waiting, printer)
      ? this.#waiting[printer]
      : undefined;
  }

  async checkQueue(printer: string, selected: AbortSignal): Promise<void> {
    const signal = AbortSignal.any([this.#signal, selected]);
    this.#queue = { printer, block: 'queueChecking' };
    const block = await this.#api.checkQueue(printer, signal);
    if (!signal.aborted) this.#queue = { printer, block };
  }

  /** The finished job of the plate as it is, or undefined once it changed. */
  slicedFor(signature: string): Job | undefined {
    const sliced = this.#sliced;
    return sliced?.signature === signature ? sliced.job : undefined;
  }

  /** The last finished slice, and the plate it was made for, changed or not. */
  get latest(): { readonly signature: string; readonly job: Job } | undefined {
    return this.#sliced;
  }

  dismiss(): void {
    this.#fault = undefined;
    this.#notice = undefined;
  }

  /** Saves the plate as an STL in the storage and answers its path. */
  async save(input: PlateInput): Promise<string | undefined> {
    return this.#run('save', async () => {
      const path = await this.#savedPath(input, this.#pageOnly);
      this.#notice = { key: 'slicer.plate.notice.saved', params: { path } };
      return path;
    });
  }

  /**
   * Slices the plate, or answers the job of the plate as it is. A `quiet`
   * slice, which the page starts on its own, says nothing once it is done.
   */
  async slice(
    input: PlateInput,
    { quiet = false }: { quiet?: boolean } = {},
  ): Promise<Job | undefined> {
    return this.#run('slice', async () => {
      const job = await this.#slicedJob(input, this.#pageOnly, 'slice');
      if (!quiet)
        this.#notice = {
          key: 'slicer.plate.notice.sliced',
          params: { path: job.result?.path ?? '' },
        };
      return job;
    });
  }

  /**
   * Slices the plate if it changed, then sends it to an idle printer and
   * starts it. `current` answers the plate and the printer as they are now.
   * It is read when Print is pressed, and the guard the service gets compares
   * it again after every wait, before anything is sent. When the plate, its
   * settings, the bed or the printer changed, or the printer no longer takes
   * the plate, nothing is sent and the notice says so.
   */
  async print(
    input: PlateInput,
    printer: { id: string; name: string },
    current: () => SendSnapshot,
  ): Promise<boolean> {
    const { send, stopped } = this.#sendFor(current);
    try {
      const ok = await this.#run('print', async () => {
        const job = await stopped(this.#slicedJob(input, send, 'send'));
        const result = job.result;
        if (!result) throw new Error('The job wrote no G-code');
        send.guard();
        this.#step = 'sending';
        await stopped(
          this.#api.print(
            {
              deviceId: printer.id,
              storage: result.storage,
              source: result.path,
              name: result.path.split('/').at(-1) ?? result.path,
            },
            send.signal,
            send.guard,
          ),
        );
        this.#live();
        this.#notice = {
          key: 'slicer.plate.notice.printing',
          params: { printer: printer.name },
        };
        return true;
      });
      return ok === true;
    } finally {
      send.dispose();
    }
  }

  /** Slices the plate if it changed, then adds the finished job to Print queue. */
  async enqueue(
    input: PlateInput,
    printer: { id: string; name: string },
    current: () => SendSnapshot,
  ): Promise<boolean> {
    const { send, stopped } = this.#sendFor(current);
    try {
      const ok = await this.#run('queue', async () => {
        this.#step = 'queueing';
        const job = await stopped(this.#slicedJob(input, send, 'send'));
        send.guard();
        this.#step = 'queueing';
        try {
          const { waiting } = await stopped(
            this.#api.enqueue(job.id, printer.id, send.signal, send.guard),
          );
          this.#live();
          this.#waiting = { ...this.#waiting, [printer.id]: waiting };
          this.#notice = {
            key: 'slicer.plate.notice.queued',
            params: { printer: printer.name },
          };
          return true;
        } catch (error) {
          const block = queueBlockOf(describeFault(error).code);
          if (
            block !== undefined &&
            !canRecheckQueue(block) &&
            this.#queue?.printer === printer.id
          )
            this.#queue = { printer: printer.id, block };
          throw error;
        }
      });
      return ok === true;
    } finally {
      send.dispose();
    }
  }

  /** Slices the plate if it changed and answers its G-code as a file. */
  async download(input: PlateInput): Promise<File | undefined> {
    return this.#run('download', async () => {
      const job = await this.#slicedJob(input, this.#pageOnly, 'download');
      const result = job.result;
      if (!result) throw new Error('The job wrote no G-code');
      const blob = await this.#api.download(
        result.storage,
        result.path,
        this.#signal,
      );
      return new File([blob], result.path.split('/').at(-1) ?? 'plate.gcode');
    });
  }

  /** Stops the step once the workspace has closed, before anything else is sent. */
  #live(): void {
    if (this.#signal.aborted) throw new PageClosed();
  }

  /** What an action that sends nothing to a printer waits under: the page alone. */
  get #pageOnly(): Send {
    return {
      guard: () => {
        this.#live();
      },
      signal: this.#signal,
    };
  }

  /**
   * What a print or a queue entry waits under. `current` is read now, as the
   * snapshot the button was pressed for. Until the final request goes out, the
   * guard compares it with the page as it is, and the signal is aborted the
   * moment they stop matching, so a request in flight is cut short and the SDK
   * does not send it again. Once the guard passes with `'final'`, the send is
   * committed: the watch ends, nothing aborts it, and whatever the final
   * request answers is reported as it is. `stopped` turns an error into the
   * change the person is told about only when this send's own abort caused it.
   */
  #sendFor(current: () => SendSnapshot): {
    send: Send & { dispose: () => void };
    stopped: <T>(step: Promise<T>) => Promise<T>;
  } {
    const pressed = current();
    const stale = new AbortController();
    const reason = new PlateChanged();
    let committed = false;
    let watching = true;
    const watch = $effect.root(() => {
      $effect(() => {
        if (!committed && !stillSendable(pressed, current()))
          stale.abort(reason);
      });
    });
    const release = (): void => {
      if (!watching) return;
      watching = false;
      watch();
      this.#signal.removeEventListener('abort', release);
    };
    // A closed page reads nothing more from its snapshot.
    this.#signal.addEventListener('abort', release, { once: true });
    const send = {
      signal: AbortSignal.any([this.#signal, stale.signal]),
      guard: (step?: 'final') => {
        this.#live();
        if (stale.signal.aborted || !stillSendable(pressed, current())) {
          stale.abort(reason);
          throw new PlateChanged();
        }
        if (step === 'final') {
          committed = true;
          this.#committed = true;
          release();
        }
      },
      dispose: release,
    };
    const stopped = async <T>(step: Promise<T>): Promise<T> => {
      try {
        return await step;
      } catch (thrown) {
        if (!committed && stale.signal.aborted && causedBy(thrown, reason))
          throw new PlateChanged();
        throw thrown;
      }
    };
    return { send, stopped };
  }

  async #run<T>(
    action: FlowAction,
    work: () => Promise<T>,
  ): Promise<T | undefined> {
    if (this.busy) return undefined;
    this.#acting = action;
    this.#committed = false;
    this.#fault = undefined;
    this.#notice = undefined;
    try {
      return await work();
    } catch (thrown) {
      if (this.#signal.aborted) return undefined;
      if (thrown instanceof PlateChanged)
        this.#notice = { key: 'slicer.plate.notice.changed', params: {} };
      else if (thrown instanceof SliceCanceled)
        this.#notice = { key: 'slicer.plate.notice.canceled', params: {} };
      else this.#fault = describeFault(thrown);
      return undefined;
    } finally {
      if (!this.#signal.aborted) {
        this.#step = 'idle';
        this.#acting = undefined;
      }
    }
  }

  async #savedPath(input: PlateInput, send: Send): Promise<string> {
    const saved = this.#saved;
    if (saved?.storage === input.storage && saved.meshKey === input.meshKey)
      return saved.path;

    send.guard();
    this.#step = 'saving';
    const path = await this.#api.save(
      input.storage,
      placedName(input.name),
      makeSTL(input.meshes),
      send.signal,
    );
    this.#saved = { meshKey: input.meshKey, storage: input.storage, path };
    send.guard();
    return path;
  }

  async #projectPath(input: PlateInput, send: Send): Promise<string> {
    const saved = this.#savedProject;
    const pictures = input.pictures ?? '';
    if (
      saved?.storage === input.storage &&
      saved.meshKey === input.meshKey &&
      saved.pictures === pictures
    )
      return saved.path;

    send.guard();
    this.#step = 'saving';
    const body = await input.project();
    send.guard();
    const path = await this.#api.save(
      input.storage,
      placedName(input.name, '3mf'),
      body,
      send.signal,
    );
    this.#savedProject = {
      meshKey: input.meshKey,
      pictures,
      storage: input.storage,
      path,
    };
    send.guard();
    return path;
  }

  async #slicedJob(
    input: PlateInput,
    send: Send,
    kind: SliceKind,
  ): Promise<Job> {
    const signature = signatureOf(input);
    const known = this.slicedFor(signature);
    if (known) return known;

    const presets = input.presets;
    if (!presets) throw new Error('The plate has no presets to slice with');
    const path = await this.#projectPath(input, send);
    send.guard();
    this.#step = 'slicing';
    const submitted = this.#api.submit(
      {
        storage: input.storage,
        path,
        models: input.models ?? [],
        presets,
        overrides: input.overrides,
      },
      this.#jobSignal,
    );
    let job: Job;
    try {
      job = await until(submitted, send.signal);
    } catch (thrown) {
      // The server may have queued the job before it could say so.
      void submitted.then(
        (late) => {
          if (!ENDED.has(late.state)) this.#abandon(late.id);
        },
        () => undefined,
      );
      throw thrown;
    }
    try {
      send.guard();
      this.#current = { signature, job, kind };
      while (!ENDED.has(job.state)) {
        const since = job.revision ?? 0;
        const read = await this.#api.job(job.id, send.signal, {
          since,
          wait: FOLLOW_WAIT_S,
        });
        send.guard();
        // An answer with nothing new came at once or after the whole wait.
        // Either way the next read waits a moment first.
        if (!ENDED.has(read.state) && (read.revision ?? 0) === since) {
          await pause(this.#pollMs, send.signal);
          send.guard();
        }
        job = read;
        this.#current = { signature, job, kind };
      }
    } catch (thrown) {
      if (!ENDED.has(job.state)) this.#abandon(job.id);
      throw thrown;
    } finally {
      this.#current = undefined;
    }
    if (job.state === 'canceled') throw new SliceCanceled();
    if (job.state !== 'done') {
      // describeFault reads the code and the server's message off what is thrown.
      throw Object.assign(
        new Error(job.error?.message ?? `The slicing job ended ${job.state}`),
        { code: job.error?.code },
      );
    }
    this.#sliced = { signature, job };
    if (this.#unwanted === job.id) throw new SliceCanceled();
    return job;
  }

  /**
   * Stops a job the page no longer follows, so it holds no worker for a plate
   * that is gone. It has a time of its own: the page may learn of the job when
   * the time of `#jobSignal` is nearly over.
   */
  #abandon(id: string): void {
    const { signedIn } = this.#api;
    if (this.#canceled === id || signedIn?.aborted) return;
    this.#canceled = id;
    const limit = AbortSignal.timeout(ABANDON_MS);
    void this.#api
      .cancel(id, signedIn ? AbortSignal.any([limit, signedIn]) : limit)
      .catch(() => {
        if (this.#canceled === id) this.#canceled = undefined;
      });
  }
}
