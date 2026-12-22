import { describe, expect, it } from 'vitest';

import {
  DESCRIBE_AT_ONCE,
  describeInTurn,
  describePage,
  isWorthAsking,
  MODELS_AT_ONCE,
  siblingPath,
  splitName,
  type DescribeSource,
} from './presentation';

/** A store that answers on the next turn of the loop and counts what is in flight. */
const counted = () => {
  const asked: string[] = [];
  let open = 0;
  let peak = 0;

  const source: DescribeSource = {
    describe: async (_storage: string, path: string) => {
      asked.push(path);
      open += 1;
      peak = Math.max(peak, open);
      await new Promise((resolve) => setTimeout(resolve, 1));
      open -= 1;
    },
  };

  return { source, asked, peak: () => peak };
};

describe('isWorthAsking', () => {
  // The server picks its parser from the first bytes and not from the name
  // (internal/printfile), so every spelling a slicer writes text G-code under
  // reads the same.
  it('asks about every file a slicer writes', () => {
    for (const name of ['a.bgcode', 'a.gcode', 'a.gco', 'a.g']) {
      expect(isWorthAsking(name), name).toBe(true);
    }
  });

  it('asks about every model, which a module may have a picture of', () => {
    for (const name of ['Bracket.3MF', 'a.stl', 'a.obj', 'a.step', 'a.stp']) {
      expect(isWorthAsking(name), name).toBe(true);
    }
  });

  // Every ask opens the file on the server.
  it('leaves out a file nothing reads', () => {
    for (const name of ['notes.txt', 'fw.bbf', 'bracket.gcode.bak', 'gcode']) {
      expect(isWorthAsking(name), name).toBe(false);
    }
  });
});

describe('describePage', () => {
  // A module may take many seconds over one model.
  it('holds no print file up behind models that are slow to answer', async () => {
    const asked: string[] = [];
    let answer = (): void => undefined;
    const slow = new Promise<void>((resolve) => {
      answer = resolve;
    });
    const source: DescribeSource = {
      describe: (_storage, path) => {
        asked.push(path);

        return path.endsWith('.stl') ? slow : Promise.resolve();
      },
    };
    const models = Array.from({ length: 6 }, (_, at) => `m-${String(at)}.stl`);
    const prints = Array.from({ length: 6 }, (_, at) => `p-${String(at)}.g`);

    const done = describePage(
      source,
      'local',
      [...models, 'notes.txt', ...prints],
      new AbortController().signal,
    );

    await expect
      .poll(() => asked.filter((path) => path.endsWith('.g')))
      .toEqual(prints);
    expect(asked.filter((path) => path.endsWith('.stl'))).toHaveLength(
      MODELS_AT_ONCE,
    );

    answer();
    await done;
    expect([...asked].sort()).toEqual([...models, ...prints]);
  });
});

describe('describeInTurn', () => {
  it('keeps at most four files in flight at once', async () => {
    const store = counted();
    const paths = Array.from(
      { length: 20 },
      (_, at) => `file-${String(at)}.bgcode`,
    );

    await describeInTurn(
      store.source,
      'local',
      paths,
      new AbortController().signal,
    );

    expect(store.asked).toHaveLength(20);
    expect(store.peak()).toBe(DESCRIBE_AT_ONCE);
  });

  // A reader who turns the page leaves the rest of the batch behind. Without
  // this, a flip through ten pages stacks ten batches on the server.
  it('stops asking once the batch is abandoned', async () => {
    const store = counted();
    const batch = new AbortController();
    const paths = Array.from(
      { length: 20 },
      (_, at) => `file-${String(at)}.bgcode`,
    );
    const done = describeInTurn(store.source, 'local', paths, batch.signal);

    batch.abort();
    await done;

    // The four that were already in flight when the reader turned the page,
    // and nothing after them.
    expect(store.asked).toHaveLength(DESCRIBE_AT_ONCE);
  });

  it('hands the signal to the store, so a read in flight is stopped too', async () => {
    const seen: (AbortSignal | undefined)[] = [];
    const source: DescribeSource = {
      describe: (_storage, _path, signal) => {
        seen.push(signal);

        return Promise.resolve();
      },
    };
    const batch = new AbortController();
    await describeInTurn(source, 'local', ['one.bgcode'], batch.signal);

    expect(seen).toEqual([batch.signal]);
  });

  // One file the server could not open must not take a worker out of the pool
  // for the rest of the page, and must not reject the batch.
  it('keeps going past a read that failed', async () => {
    const asked: string[] = [];
    let open = 0;
    let peak = 0;
    const source: DescribeSource = {
      describe: async (_storage, path) => {
        asked.push(path);
        open += 1;
        peak = Math.max(peak, open);
        await new Promise((resolve) => setTimeout(resolve, 1));
        open -= 1;
        if (path.startsWith('bad')) throw new Error('the server refused');
      },
    };
    const paths = Array.from({ length: 12 }, (_, at) =>
      at % 3 === 0 ? `bad-${String(at)}` : `good-${String(at)}`,
    );

    await expect(
      describeInTurn(source, 'local', paths, new AbortController().signal),
    ).resolves.toBeUndefined();
    expect(asked).toHaveLength(12);
    expect(peak).toBe(DESCRIBE_AT_ONCE);
  });

  it('asks nothing for an empty page', async () => {
    const store = counted();
    await describeInTurn(
      store.source,
      'local',
      [],
      new AbortController().signal,
    );

    expect(store.asked).toEqual([]);
  });
});

describe('renaming', () => {
  it('keeps the extension of a file and the whole name of a folder', () => {
    expect(splitName('benchy.v2.3mf', false)).toEqual({
      stem: 'benchy.v2',
      extension: '.3mf',
    });
    expect(splitName('v1.2', true)).toEqual({ stem: 'v1.2', extension: '' });
    expect(splitName('.hidden', false)).toEqual({
      stem: '.hidden',
      extension: '',
    });
    expect(splitName('README', false)).toEqual({
      stem: 'README',
      extension: '',
    });
  });

  it('puts the new name in the same folder', () => {
    expect(siblingPath('models/a/benchy.3mf', 'boat.3mf')).toBe(
      'models/a/boat.3mf',
    );
    expect(siblingPath('benchy.3mf', 'boat.3mf')).toBe('boat.3mf');
  });
});
