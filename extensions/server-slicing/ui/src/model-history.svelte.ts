// What became of one model in Storage: the jobs that sliced it, and the prints
// of the G-code they wrote. The jobs are this module's, and a job names the
// models its plate was put together from. The prints are the core's, and one is
// tied to a job by the name of the file it ran. That name starts with a hash of
// where the job wrote the file, so two jobs share it only when the later one
// wrote over the earlier.
import type { ModuleHost } from '@prusa/connect-ui/slots';
import { describeFault, type FaultText } from '@prusa/connect-ui/i18n';

import type { Job, SlicerApi } from './api';

/** One print, as the core lists it. */
export type CorePrint = NonNullable<
  Awaited<ReturnType<ModuleHost['client']['listJobs']>>['items']
>[number];

/** A print, with the job whose G-code it ran. */
export interface ModelPrint {
  readonly print: CorePrint;
  readonly job: Job;
}

/** How often the tab reads the jobs and the prints again. */
export const HISTORY_REFRESH_MS = 10_000;

/** How many pages of ended prints one read takes. */
const PRINT_PAGES = 5;

const PAGE = 200;

const lastPart = (path: string): string =>
  (path.split('/').at(-1) ?? '').toLowerCase();

/**
 * The prints that ran the G-code of these jobs, newest first. A print belongs
 * to the newest job that had written its file when it started.
 */
export const printsOf = (
  jobs: readonly Job[],
  prints: readonly CorePrint[],
): ModelPrint[] =>
  prints
    .flatMap((print): ModelPrint[] => {
      // On a FAT drive the path is the short name, and the name on the
      // printer's screen is the whole one.
      const names = [lastPart(print.display_name), lastPart(print.path)];
      const started = Date.parse(print.started);
      const [job] = jobs
        .filter(
          ({ result, finished_at: done }) =>
            result !== undefined &&
            done !== undefined &&
            names.includes(lastPart(result.path)) &&
            Date.parse(done) <= started,
        )
        .sort(
          (a, b) =>
            Date.parse(b.finished_at ?? '') - Date.parse(a.finished_at ?? ''),
        );

      return job === undefined ? [] : [{ print, job }];
    })
    .sort((a, b) => Date.parse(b.print.started) - Date.parse(a.print.started));

export class ModelHistory {
  load = $state<'loading' | 'ready' | 'failed'>('loading');
  fault = $state<FaultText | undefined>(undefined);
  /** The jobs that sliced the model, newest first. */
  jobs = $state.raw<readonly Job[]>([]);
  prints = $state.raw<readonly ModelPrint[]>([]);
  /** Prints older than the ones read were left out. */
  older = $state(false);

  readonly #api: Pick<SlicerApi, 'listJobs' | 'cancelJob'>;
  readonly #core: Pick<ModuleHost['client'], 'listJobs'>;
  readonly #file: string;
  readonly #controller = new AbortController();
  #timer: ReturnType<typeof setInterval> | undefined;
  #reading: Promise<void> | undefined;

  constructor(
    api: Pick<SlicerApi, 'listJobs' | 'cancelJob'>,
    core: Pick<ModuleHost['client'], 'listJobs'>,
    file: string,
  ) {
    this.#api = api;
    this.#core = core;
    this.#file = file;
  }

  /** Reads now, and again every HISTORY_REFRESH_MS while the page is seen. */
  start(): void {
    void this.refresh();
    this.#timer = setInterval(() => {
      if (document.visibilityState === 'visible') void this.refresh();
    }, HISTORY_REFRESH_MS);
  }

  dispose(): void {
    clearInterval(this.#timer);
    this.#controller.abort();
  }

  /** One read at a time: a slow server is not asked again meanwhile. */
  refresh(): Promise<void> {
    this.#reading ??= this.#read().finally(() => {
      this.#reading = undefined;
    });

    return this.#reading;
  }

  async cancel(id: string): Promise<void> {
    const signal = this.#controller.signal;
    try {
      await this.#api.cancelJob({ path: { id } }, signal);
    } catch (thrown) {
      if (!signal.aborted) this.fault = describeFault(thrown);
      return;
    }
    // A read on its way may have been answered before the cancel.
    await this.#reading;
    await this.refresh();
  }

  async #read(): Promise<void> {
    const signal = this.#controller.signal;
    try {
      const { jobs } = await this.#api.listJobs(
        { query: { file: this.#file, limit: PAGE } },
        signal,
      );
      const { prints, older } = await this.#printsSince(jobs, signal);
      if (signal.aborted) return;
      this.jobs = jobs;
      this.prints = printsOf(jobs, prints);
      this.older = older;
      this.fault = undefined;
      this.load = 'ready';
    } catch (thrown) {
      if (signal.aborted) return;
      this.fault = describeFault(thrown);
      // What was read before stays on the page, beside the fault.
      if (this.load === 'loading') this.load = 'failed';
    }
  }

  /** Every print since the oldest of these jobs wrote its file. */
  async #printsSince(
    jobs: readonly Job[],
    signal: AbortSignal,
  ): Promise<{ prints: CorePrint[]; older: boolean }> {
    const done = jobs.flatMap(({ result, finished_at: at }) =>
      result && at ? [at] : [],
    );
    if (done.length === 0) return { prints: [], older: false };
    const from = done.reduce((a, b) => (Date.parse(a) < Date.parse(b) ? a : b));

    const running = await this.#core.listJobs(
      { query: { phase: 'running', limit: PAGE } },
      signal,
    );
    const ended: CorePrint[] = [];
    let cursor: string | undefined;
    for (let page = 0; page < PRINT_PAGES; page += 1) {
      const read = await this.#core.listJobs(
        {
          query: { from, limit: PAGE, ...(cursor ? { cursor } : {}) },
        },
        signal,
      );
      ended.push(...(read.items ?? []));
      cursor = read.cursor;
      if (!cursor) break;
    }

    // A print that ended between the two reads is in both.
    const still = (running.items ?? []).filter(
      (print) => !ended.some((one) => one.id === print.id),
    );

    return { prints: [...still, ...ended], older: Boolean(cursor) };
  }
}
