import { describe, expect, it } from 'vitest';

import { memory } from '../test/module-state';
import { OwnPresetServer } from '../test/presets';
import {
  MOVED_KEY,
  movedKey,
  OLD_INDEX_KEY,
  oldPresetKey,
  UserPresets,
} from './user-presets.svelte';

const BASE = 'vendor:0.20mm SPEED @COREONE';

const signal = new AbortController().signal;

/** A person's presets on a server, read once. */
const loaded = async (server = new OwnPresetServer(), remember = memory()) => {
  const presets = new UserPresets(server, remember);
  await presets.load(signal);
  return { presets, server, remember };
};

describe("a person's own presets", () => {
  it('saves, renames, updates and deletes a preset on the server', async () => {
    const { presets, server } = await loaded();
    const saved = await presets.save(
      'print',
      '  Strong  ',
      BASE,
      { perimeters: '4', start_gcode: 'M104 S0' },
      signal,
    );
    if (!('id' in saved)) throw new Error('the preset was refused');

    expect(presets.list).toEqual([
      {
        id: saved.id,
        kind: 'print',
        name: 'Strong',
        base: BASE,
        values: { perimeters: '4' },
      },
    ]);
    expect(server.presets).toEqual(presets.list);
    expect(await presets.rename(saved.id, 'Stronger', signal)).toBeUndefined();
    expect(
      await presets.update(
        saved.id,
        { perimeters: '5', fill_density: '30%' },
        signal,
      ),
    ).toBeUndefined();
    expect(server.presets[0]).toMatchObject({
      id: saved.id,
      name: 'Stronger',
      values: { perimeters: '5', fill_density: '30%' },
    });

    expect(await presets.remove(saved.id, signal)).toBeUndefined();
    expect(presets.list).toEqual([]);
    expect(server.presets).toEqual([]);
  });

  it('refuses a name that is empty or too long, and more presets than the server keeps', async () => {
    const { presets, server } = await loaded(
      Object.assign(new OwnPresetServer(), { max: 2 }),
    );
    expect(await presets.save('print', '   ', BASE, {}, signal)).toEqual({
      refused: 'name',
    });
    expect(
      await presets.save('print', 'x'.repeat(61), BASE, {}, signal),
    ).toEqual({ refused: 'name' });
    await presets.save('print', 'One', BASE, {}, signal);
    await presets.save('print', 'Two', BASE, {}, signal);
    expect(await presets.save('print', 'Three', BASE, {}, signal)).toEqual({
      refused: 'full',
    });
    expect(server.presets).toHaveLength(2);
    expect(await presets.rename(presets.list[0]?.id ?? '', '', signal)).toBe(
      'name',
    );
  });

  it('saves nothing until the presets are read', async () => {
    const presets = new UserPresets(new OwnPresetServer(), memory());
    expect(await presets.save('print', 'Early', BASE, {}, signal)).toEqual({
      refused: 'reading',
    });
  });

  it('answers why the server did not take a change', async () => {
    const { presets, server } = await loaded();
    const saved = await presets.save('print', 'Kept', BASE, {}, signal);
    if (!('id' in saved)) throw new Error('the preset was refused');

    // Another tab filled the person's places.
    server.max = 1;
    server.presets.push({ ...server.presets[0]!, id: 'other' });
    expect(await presets.save('print', 'More', BASE, {}, signal)).toEqual({
      refused: 'full',
    });

    server.failWith = Object.assign(new Error('bad'), {
      code: 'server-slicing/INVALID',
    });
    expect(await presets.update(saved.id, { perimeters: '4' }, signal)).toBe(
      'invalid',
    );
    server.failWith = new TypeError('Failed to fetch');
    expect(await presets.rename(saved.id, 'Renamed', signal)).toBe('failed');
    expect(presets.get(saved.id)?.name).toBe('Kept');
  });

  it('takes a preset the server no longer has as deleted', async () => {
    const { presets, server } = await loaded();
    const saved = await presets.save('print', 'Gone', BASE, {}, signal);
    if (!('id' in saved)) throw new Error('the preset was refused');
    server.presets.length = 0;
    expect(await presets.remove(saved.id, signal)).toBeUndefined();
    expect(presets.list).toEqual([]);
  });

  it('shows why the presets could not be read', async () => {
    const server = new OwnPresetServer();
    server.failWith = new TypeError('Failed to fetch');
    const { presets } = await loaded(server);
    expect(presets.loaded).toBe(false);
    expect(presets.fault).toBeDefined();
  });
});

// A save whose answer was lost was sent again as a new preset, so the server
// kept two of it.
describe('a save sent again after no answer', () => {
  it('sends the same preset under the same key, and the server keeps one', async () => {
    const { presets, server } = await loaded();
    server.loseNextReply = true;
    expect(
      await presets.save('print', 'Once', BASE, { perimeters: '4' }, signal),
    ).toEqual({ refused: 'failed' });

    const again = await presets.save(
      'print',
      'Once',
      BASE,
      { perimeters: '4' },
      signal,
    );
    if (!('id' in again)) throw new Error('the retry was refused');
    expect(server.created).toHaveLength(2);
    expect(server.created[1]).toBe(server.created[0]);
    expect(server.presets.map((one) => one.id)).toEqual([again.id]);
    expect(presets.list.map((one) => one.id)).toEqual([again.id]);
  });

  it('sends another preset under a key of its own', async () => {
    const { presets, server } = await loaded();
    server.loseNextReply = true;
    await presets.save('print', 'First', BASE, {}, signal);
    await presets.save('print', 'Second', BASE, {}, signal);
    expect(new Set(server.created).size).toBe(2);
    await presets.save('print', 'Third', BASE, {}, signal);
    expect(new Set(server.created).size).toBe(3);
  });
});

/** A module store holding presets as the page kept them before the server. */
const oldStore = (count: number) => {
  const remember = memory();
  const ids = Array.from({ length: count }, (_, at) =>
    String(at).padStart(12, '0'),
  );
  remember.write(OLD_INDEX_KEY, JSON.stringify(ids));
  for (const [at, id] of ids.entries())
    remember.write(
      oldPresetKey(id),
      JSON.stringify({
        kind: at % 2 === 0 ? 'print' : 'filament',
        name: `Old ${String(at)}`,
        base: BASE,
        values: { perimeters: '3' },
      }),
    );
  return { remember, ids };
};

describe('the presets kept in the module store before', () => {
  it('moves them to the server once, then reads the module store no more', async () => {
    const { remember, ids } = oldStore(3);
    const { presets, server } = await loaded(new OwnPresetServer(), remember);

    expect(presets.list.map((one) => one.name)).toEqual([
      'Old 0',
      'Old 1',
      'Old 2',
    ]);
    expect(server.created).toEqual(ids.map(movedKey));
    expect(remember.read(MOVED_KEY)).toBe('1');
    expect(remember.read(OLD_INDEX_KEY)).toBe('');
    for (const id of ids) expect(remember.read(oldPresetKey(id))).toBe('');

    // The next page reads only the server.
    await new UserPresets(server, remember).load(signal);
    expect(server.created).toHaveLength(3);
  });

  it('keeps them for the next time when the server fails, and makes none twice', async () => {
    const { remember, ids } = oldStore(2);
    const server = new OwnPresetServer();
    // The first is made, and its answer is lost.
    server.loseNextReply = true;
    const first = await loaded(server, remember);
    expect(first.presets.list).toHaveLength(2);
    expect(remember.read(MOVED_KEY)).toBeNull();
    expect(remember.read(OLD_INDEX_KEY)).toBe(JSON.stringify(ids));

    const second = await loaded(server, remember);
    expect(second.presets.list.map((one) => one.name)).toEqual([
      'Old 0',
      'Old 1',
    ]);
    expect(server.presets).toHaveLength(2);
    expect(remember.read(MOVED_KEY)).toBe('1');
  });

  it('leaves behind a preset the server will never take, and moves the rest', async () => {
    const { remember } = oldStore(3);
    const server = Object.assign(new OwnPresetServer(), { max: 2 });
    const { presets } = await loaded(server, remember);
    expect(presets.list.map((one) => one.name)).toEqual(['Old 0', 'Old 1']);
    expect(remember.read(MOVED_KEY)).toBe('1');
  });

  it('moves nothing from a module store it could not read', async () => {
    const { remember } = oldStore(1);
    const unread = Object.assign(remember, {
      ready: () => Promise.resolve(false),
    });
    const { server } = await loaded(new OwnPresetServer(), unread);
    expect(server.created).toEqual([]);
  });
});
