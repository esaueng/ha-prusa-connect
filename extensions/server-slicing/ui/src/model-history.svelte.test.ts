import { afterEach, describe, expect, it, vi } from 'vitest';

import type { Job, JobList } from './api';
import {
  type CorePrint,
  HISTORY_REFRESH_MS,
  ModelHistory,
  printsOf,
} from './model-history.svelte';
import { someJobs, somePrints } from './test/fakes';

const FILE = 'local:plates/brackets.3mf';

const sliced = someJobs.jobs[2];
if (!sliced?.result) throw new Error('the third fake job wrote no G-code');
const { result } = sliced;

/** A slice of the model, written to `path` at `at`. */
const slice = (id: string, path: string, at: string): Job => ({
  ...sliced,
  id,
  finished_at: at,
  result: { ...result, path },
});

const [, , base] = somePrints;
if (!base) throw new Error('there is no third fake print');

const print = (id: string, started: string, path: string): CorePrint => ({
  ...base.print,
  id,
  started,
  path: `/usb/${path}`,
  display_name: path,
});

type Query = Record<string, unknown>;

/** The two servers' answers, and what each was asked for. */
const servers = (
  jobs: () => Promise<JobList> = () =>
    Promise.resolve({ all: false, total: 0, jobs: [] }),
  prints: (query: Query) => { items?: CorePrint[]; cursor?: string } = () => ({
    items: [],
  }),
) => {
  const asked: { jobs: Query[]; prints: Query[]; canceled: string[] } = {
    jobs: [],
    prints: [],
    canceled: [],
  };
  const history = new ModelHistory(
    {
      listJobs: (request) => {
        asked.jobs.push({ ...request?.query });

        return jobs();
      },
      cancelJob: ({ path }) => {
        asked.canceled.push(path.id);

        return Promise.resolve(sliced);
      },
    },
    {
      listJobs: (request) => {
        const query = { ...request?.query };
        asked.prints.push(query);

        const page = prints(query);

        return Promise.resolve({
          items: page.items ?? null,
          cursor: page.cursor ?? '',
          limit: 200,
        });
      },
    },
    FILE,
  );

  return { history, asked };
};

const listOf =
  (...jobs: Job[]) =>
  (): Promise<JobList> =>
    Promise.resolve({ all: false, total: jobs.length, jobs });

describe('printsOf', () => {
  it('gives a print to the newest job that had written its file by then', () => {
    const first = slice('j1', 'Sliced/ab-part.bgcode', '2026-10-01T10:00:00Z');
    const again = slice('j2', 'Sliced/ab-part.bgcode', '2026-10-03T10:00:00Z');
    const other = slice('j3', 'Sliced/cd-part.bgcode', '2026-10-02T10:00:00Z');

    const found = printsOf(
      [again, other, first],
      [
        print('p1', '2026-10-02T12:00:00Z', 'ab-part.bgcode'),
        print('p2', '2026-10-04T12:00:00Z', 'ab-part.bgcode'),
        print('p3', '2026-10-03T12:00:00Z', 'cd-part.bgcode'),
      ],
    );

    expect(found.map((one) => [one.print.id, one.job.id])).toEqual([
      ['p2', 'j2'],
      ['p3', 'j3'],
      ['p1', 'j1'],
    ]);
  });

  it('leaves out a print of another file, and one from before the slice', () => {
    const job = slice('j1', 'Sliced/ab-part.bgcode', '2026-10-03T10:00:00Z');

    expect(
      printsOf(
        [job],
        [
          print('p1', '2026-10-04T12:00:00Z', 'zz-part.bgcode'),
          print('p2', '2026-10-01T12:00:00Z', 'ab-part.bgcode'),
        ],
      ),
    ).toEqual([]);
  });

  // The jobs of this model say nothing of the one that wrote over the file,
  // which may have sliced another model.
  it('leaves out a print of what a later job wrote to the same place', () => {
    const job = {
      ...slice('j1', 'Sliced/ab-part.bgcode', '2026-10-01T10:00:00Z'),
      replaced_at: '2026-10-03T10:00:00Z',
    };

    expect(
      printsOf(
        [job],
        [
          print('p1', '2026-10-02T12:00:00Z', 'ab-part.bgcode'),
          print('p2', '2026-10-04T12:00:00Z', 'ab-part.bgcode'),
        ],
      ).map((one) => one.print.id),
    ).toEqual(['p1']);
  });

  it('knows a file by its name on the screen when the drive shortened its path', () => {
    const job = slice('j1', 'Sliced/ab-Part.bgcode', '2026-10-03T10:00:00Z');
    const short = {
      ...print('p1', '2026-10-04T12:00:00Z', 'AB-PAR~1.BGC'),
      display_name: 'ab-Part.bgcode',
    };

    expect(printsOf([job], [short])).toHaveLength(1);
  });
});

describe('ModelHistory', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('asks for the jobs of the model, and for the prints since its first slice', async () => {
    const running = {
      ...print('p2', '2026-10-05T12:00:00Z', 'ab-part.bgcode'),
      state: 'PRINTING',
    };
    delete running.ended;
    const { history, asked } = servers(
      listOf(
        slice('j2', 'Sliced/cd-part.bgcode', '2026-10-04T10:00:00Z'),
        slice('j1', 'Sliced/ab-part.bgcode', '2026-10-01T10:00:00Z'),
      ),
      (query) =>
        query.phase === 'running'
          ? { items: [running] }
          : { items: [print('p1', '2026-10-02T12:00:00Z', 'ab-part.bgcode')] },
    );
    expect(history.load).toBe('loading');

    await history.refresh();

    expect(history.load).toBe('ready');
    expect(history.jobs.map((job) => job.id)).toEqual(['j2', 'j1']);
    expect(history.prints?.map((one) => one.print.id)).toEqual(['p2', 'p1']);
    expect(history.more).toBe(false);
    expect(asked.jobs).toEqual([{ file: FILE, limit: 200 }]);
    expect(asked.prints).toEqual([
      { phase: 'running', limit: 200 },
      { from: '2026-10-01T10:00:00Z', limit: 200 },
    ]);
  });

  it('asks for no print while no slice wrote its G-code', async () => {
    const waiting = someJobs.jobs[1];
    const { history, asked } = servers(listOf(...(waiting ? [waiting] : [])));

    await history.refresh();

    expect(history.jobs).toHaveLength(1);
    expect(asked.prints).toEqual([]);
  });

  it('lists a print that ended between the two reads once, as ended', async () => {
    const ended = print('p1', '2026-10-05T12:00:00Z', 'ab-part.bgcode');
    const { history } = servers(
      listOf(slice('j1', 'Sliced/ab-part.bgcode', '2026-10-01T10:00:00Z')),
      (query) => ({
        items: [
          query.phase === 'running' ? { ...ended, state: 'PRINTING' } : ended,
        ],
      }),
    );

    await history.refresh();

    expect(history.prints?.map((one) => one.print.state)).toEqual(['FINISHED']);
  });

  it('stops after five pages of prints and says that it did', async () => {
    let page = 0;
    const { history, asked } = servers(
      listOf(slice('j1', 'Sliced/ab-part.bgcode', '2026-10-01T10:00:00Z')),
      (query) => {
        if (query.phase === 'running') return {};
        page += 1;

        return {
          items: [
            print(`p${String(page)}`, '2026-10-05T12:00:00Z', 'ab-part.bgcode'),
          ],
          cursor: `c${String(page)}`,
        };
      },
    );

    await history.refresh();

    expect(history.prints).toHaveLength(5);
    expect(history.more).toBe(true);
    expect(asked.prints.slice(1).map((query) => query.cursor)).toEqual([
      undefined,
      'c1',
      'c2',
      'c3',
      'c4',
    ]);
  });

  it('finds a running print past the first page of them', async () => {
    const { history, asked } = servers(
      listOf(slice('j1', 'Sliced/ab-part.bgcode', '2026-10-01T10:00:00Z')),
      (query) => {
        if (query.phase !== 'running') return {};

        return query.cursor === undefined
          ? { items: [], cursor: 'next' }
          : {
              items: [print('p1', '2026-10-05T12:00:00Z', 'ab-part.bgcode')],
            };
      },
    );

    await history.refresh();

    expect(history.prints).toHaveLength(1);
    expect(history.more).toBe(false);
    expect(asked.prints[1]).toEqual({
      phase: 'running',
      limit: 200,
      cursor: 'next',
    });
  });

  it('lists the slices when the prints cannot be read, and says why', async () => {
    let fails = true;
    const { history } = servers(
      listOf(slice('j1', 'Sliced/ab-part.bgcode', '2026-10-01T10:00:00Z')),
      () => {
        if (fails) throw new Error('gone');

        return {};
      },
    );

    await history.refresh();
    expect(history.load).toBe('ready');
    expect(history.jobs).toHaveLength(1);
    // Not an empty list, which would say that nothing was printed.
    expect(history.prints).toBeUndefined();
    expect(history.fault).toBeDefined();

    fails = false;
    await history.refresh();
    expect(history.prints).toEqual([]);
    expect(history.fault).toBeUndefined();
  });

  it('keeps what it read beside the fault of a later read', async () => {
    let fails = false;
    const jobs = listOf(
      slice('j1', 'Sliced/ab-part.bgcode', '2026-10-01T10:00:00Z'),
    );
    const { history } = servers(() =>
      fails ? Promise.reject(new Error('gone')) : jobs(),
    );
    await history.refresh();

    fails = true;
    await history.refresh();
    expect(history.load).toBe('ready');
    expect(history.fault).toBeDefined();
    expect(history.jobs).toHaveLength(1);

    fails = false;
    await history.refresh();
    expect(history.fault).toBeUndefined();
  });

  it('matches the prints again when only the slices could be read', async () => {
    const job = slice('j1', 'Sliced/ab-part.bgcode', '2026-10-01T10:00:00Z');
    let replaced = false;
    const { history } = servers(
      () =>
        listOf(
          replaced ? { ...job, replaced_at: '2026-10-03T10:00:00Z' } : job,
        )(),
      (query) => {
        if (replaced) throw new Error('gone');

        return query.phase === 'running'
          ? {}
          : { items: [print('p1', '2026-10-05T12:00:00Z', 'ab-part.bgcode')] };
      },
    );
    await history.refresh();
    expect(history.prints).toHaveLength(1);

    replaced = true;
    await history.refresh();
    expect(history.fault).toBeDefined();
    expect(history.prints).toEqual([]);
  });

  it('says that the first read failed, and recovers with the next', async () => {
    let fails = true;
    const { history } = servers(() =>
      fails ? Promise.reject(new Error('gone')) : listOf()(),
    );

    await history.refresh();
    expect(history.load).toBe('failed');

    fails = false;
    await history.refresh();
    expect(history.load).toBe('ready');
  });

  it('reads again while the page is open, one read at a time, and not after', async () => {
    vi.useFakeTimers();
    const answers: ((jobs: JobList) => void)[] = [];
    const { history, asked } = servers(
      () =>
        new Promise((resolve) => {
          answers.push(resolve);
        }),
    );

    history.start();
    // The first read is still out, so the server is not asked again.
    await vi.advanceTimersByTimeAsync(HISTORY_REFRESH_MS);
    expect(asked.jobs).toHaveLength(1);

    answers[0]?.({ all: false, total: 0, jobs: [] });
    await vi.advanceTimersByTimeAsync(HISTORY_REFRESH_MS);
    expect(asked.jobs).toHaveLength(2);

    history.dispose();
    answers[1]?.({ all: false, total: 1, jobs: [sliced] });
    await vi.advanceTimersByTimeAsync(HISTORY_REFRESH_MS * 3);
    expect(asked.jobs).toHaveLength(2);
    // The page that asked is gone, so its answer changes nothing.
    expect(history.jobs).toEqual([]);
  });

  it('reads the jobs again after a cancel, past a read already on its way', async () => {
    const answers: ((jobs: JobList) => void)[] = [];
    const { history, asked } = servers(
      () =>
        new Promise((resolve) => {
          answers.push(resolve);
        }),
    );
    const early = history.refresh();
    const canceled = history.cancel('a1');
    answers[0]?.({ all: false, total: 1, jobs: [sliced] });
    await early;
    await vi.waitFor(() => {
      expect(answers).toHaveLength(2);
    });
    answers[1]?.({ all: false, total: 0, jobs: [] });
    await canceled;

    expect(asked.canceled).toEqual(['a1']);
    expect(history.jobs).toEqual([]);
  });
});
