// The Preview's store: its states, its validating setters, what it derives
// from a sliced file, and how often a write makes it compute again.
import { flushSync } from 'svelte';
import { describe, expect, it } from 'vitest';

import { parseFixture } from './fixtures';
import {
  failingReader,
  fixtureJob,
  fixtureReader,
  stalledReader,
} from './preview-fixtures';
import { PreviewStore } from './preview.svelte';
import { kindOf } from './toolpath';

const ready = async (name: 'cube.gcode' | 'tee-supports.bgcode') => {
  const preview = new PreviewStore(fixtureReader);
  await preview.open(fixtureJob(name));
  return preview;
};

describe('the Preview store', () => {
  it('starts with nothing read and nothing to show', () => {
    const preview = new PreviewStore(fixtureReader);
    expect(preview.load).toBe('idle');
    expect(preview.path).toBeUndefined();
    expect(preview.layers).toBe(0);
    expect(preview.legend).toEqual([]);
    expect(preview.scheme).toBe('feature');
    expect(preview.model).toBe(true);
    expect(preview.travel).toBe(false);
  });

  it('reads a file and shows every layer and every move', async () => {
    const preview = await ready('cube.gcode');
    const path = await parseFixture('cube.gcode');
    expect(preview.load).toBe('ready');
    expect(preview.layers).toBe(10);
    expect(preview.bottom).toBe(0);
    expect(preview.top).toBe(9);
    expect(preview.moves).toBe(preview.movesInTop);
    expect(preview.last).toBe(path.kinds.length - 1);
    expect(preview.zOf(9)).toBeCloseTo(2, 5);
    expect(preview.stats).toEqual({
      seconds: 100,
      grams: 0.27,
      metres: 0.09046,
      cost: 0.01,
      layers: 10,
    });
  });

  it('refuses a layer or a move it does not have, and keeps the one it had', async () => {
    const preview = await ready('cube.gcode');
    for (const bad of [-1, 10, 2.5, Number.NaN]) preview.top = bad;
    expect(preview.top).toBe(9);
    preview.bottom = 4;
    preview.top = 3;
    expect(preview.top).toBe(9);
    preview.top = 6;
    preview.bottom = 7;
    expect(preview.bottom).toBe(4);
    preview.moves = preview.movesInTop + 1;
    expect(preview.moves).toBe(preview.movesInTop);
    preview.moves = -1;
    expect(preview.moves).toBe(preview.movesInTop);
    // @ts-expect-error A scheme that does not exist is refused at run time too.
    preview.scheme = 'colour';
    expect(preview.scheme).toBe('feature');
    // @ts-expect-error A toggle takes a boolean alone.
    preview.travel = 'yes';
    expect(preview.travel).toBe(false);
  });

  it('shows the moves of the top layer from its first segment', async () => {
    const preview = await ready('cube.gcode');
    preview.top = 3;
    expect(preview.moves).toBe(preview.movesInTop);
    preview.moves = 5;
    expect(preview.last).toBe(preview.topStart + 4);
    expect(preview.tool).toMatchObject({ z: expect.closeTo(0.8, 3) as number });
    preview.moves = 0;
    expect(preview.last).toBe(preview.topStart - 1);
    // Another top layer shows all of its moves again.
    preview.top = 4;
    expect(preview.moves).toBe(preview.movesInTop);
  });

  it('colours by speed between the slowest and the fastest extrusion', async () => {
    const preview = await ready('tee-supports.bgcode');
    preview.scheme = 'speed';
    const path = preview.path;
    expect(path).toBeDefined();
    if (!path) return;
    let min = Infinity;
    let max = -Infinity;
    path.kinds.forEach((kind, at) => {
      if (kind === 0) return;
      min = Math.min(min, path.speeds[at] ?? 0);
      max = Math.max(max, path.speeds[at] ?? 0);
    });
    expect(preview.range).toEqual({ min, max });
    expect(preview.range.max).toBeGreaterThan(preview.range.min);
    expect(preview.values).toBe(path.speeds);
  });

  it('gives each feature its share of the slicer’s estimate', async () => {
    const preview = await ready('tee-supports.bgcode');
    const rows = preview.legend;
    expect(rows.map((row) => row.feature)).toContain('supportMaterial');
    const shares = rows.reduce((sum, row) => sum + row.share, 0);
    const seconds =
      rows.reduce((sum, row) => sum + row.seconds, 0) + preview.travelSeconds;
    expect(seconds).toBeCloseTo(preview.stats.seconds ?? 0, 3);
    expect(shares).toBeLessThanOrEqual(1);
    expect(shares).toBeGreaterThan(0.9);
  });

  it('hides and shows one feature', async () => {
    const preview = await ready('cube.gcode');
    preview.show('solidInfill', false);
    expect(preview.shows('solidInfill')).toBe(false);
    expect(preview.hidden).toBe(1 << kindOf('solidInfill'));
    preview.show('solidInfill', true);
    expect(preview.hidden).toBe(0);
  });

  it('says a read failed with its code, and reads again on request', async () => {
    let fail = true;
    const preview = new PreviewStore((job, signal, progress) =>
      fail
        ? failingReader(job, signal, progress)
        : fixtureReader(job, signal, progress),
    );
    await preview.open(fixtureJob('cube.gcode'));
    expect(preview.load).toBe('failed');
    expect(preview.fault?.code).toBe('core.storage/NOT_FOUND');
    fail = false;
    await preview.retry();
    expect(preview.load).toBe('ready');
    expect(preview.fault).toBeUndefined();
  });

  it('stops a read on request and tells a stop from a failure', async () => {
    const preview = new PreviewStore(stalledReader);
    const read = preview.open(fixtureJob('cube.gcode', 9000));
    expect(preview.load).toBe('loading');
    expect(preview.read).toBe(3000);
    preview.cancel();
    await read;
    expect(preview.load).toBe('canceled');
    expect(preview.fault).toBeUndefined();
  });

  it('drops the answer of a read another job replaced', async () => {
    let finish: (() => void) | undefined;
    const preview = new PreviewStore(async (job, signal, progress) => {
      if (job.id === 'first')
        await new Promise<void>((resolve) => {
          finish = resolve;
        });
      return fixtureReader(job, signal, progress);
    });
    const first = preview.open(fixtureJob('cube.gcode', 0, 'first'));
    await preview.open(fixtureJob('tee-supports.bgcode', 0, 'second'));
    finish?.();
    await first;
    expect(preview.job?.id).toBe('second');
    expect(preview.layers).toBeGreaterThan(100);
  });

  it('computes the colours once per scheme, never for a slider or a toggle', async () => {
    const preview = await ready('cube.gcode');
    let computed = 0;
    let values: Float32Array | undefined;
    const stop = $effect.root(() => {
      $effect(() => {
        values = preview.values;
        computed += 1;
      });
    });
    flushSync();
    expect(computed).toBe(1);
    const first = values;

    preview.top = 5;
    preview.moves = 3;
    preview.travel = true;
    preview.show('perimeter', false);
    preview.scheme = 'feature';
    flushSync();
    expect(computed).toBe(1);
    expect(values).toBe(first);

    preview.scheme = 'width';
    flushSync();
    expect(computed).toBe(2);
    stop();
  });
});
