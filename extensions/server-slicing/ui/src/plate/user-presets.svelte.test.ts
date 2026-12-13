import { describe, expect, it } from 'vitest';

import { memory } from '../test/module-state';
import { OwnPresetServer, refusalOf } from '../test/presets';
import { choicesKey } from './print-settings';
import {
  MOVED_KEY,
  movedId,
  OLD_INDEX_KEY,
  oldPresetKey,
  UserPresets,
} from './user-presets.svelte';

const BASE = 'vendor:0.20mm SPEED @COREONE';

const signal = new AbortController().signal;

/** A person's presets on a server, read once. */
const loaded = async (
  server = new OwnPresetServer(),
  remember = memory(),
  choices: readonly string[] = [],
) => {
  const presets = new UserPresets(server, remember);
  await presets.load(signal, choices);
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

    expect(saved.id).toMatch(/^[0-9a-f-]{36}$/u);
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
    expect(server.presets).toMatchObject([
      {
        id: saved.id,
        name: 'Stronger',
        values: { perimeters: '5', fill_density: '30%' },
      },
    ]);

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

    server.refusePut = () => refusalOf('server-slicing/INVALID', 400);
    expect(await presets.update(saved.id, { perimeters: '4' }, signal)).toBe(
      'invalid',
    );
    server.refusePut = undefined;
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

describe('a save sent again after no answer', () => {
  it('puts the same preset under the same id, and the server keeps one', async () => {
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
    expect(server.puts).toEqual([again.id, again.id]);
    expect(server.presets.map((one) => one.id)).toEqual([again.id]);
    expect(presets.list.map((one) => one.id)).toEqual([again.id]);
  });

  it('puts another preset under an id of its own', async () => {
    const { presets, server } = await loaded();
    server.loseNextReply = true;
    await presets.save('print', 'First', BASE, {}, signal);
    await presets.save('print', 'Second', BASE, {}, signal);
    expect(new Set(server.puts).size).toBe(2);
  });
});

/** A module store holding presets as the page kept them before the server. */
const oldStore = (count: number, values: Record<string, string> = {}) => {
  const remember = memory();
  const ids = Array.from({ length: count }, (_, at) =>
    String(at).padStart(12, '0'),
  );
  remember.write(OLD_INDEX_KEY, JSON.stringify(ids));
  for (const [at, id] of ids.entries())
    remember.write(
      oldPresetKey(id),
      JSON.stringify({
        kind: 'print',
        name: `Old ${String(at)}`,
        base: BASE,
        values: { perimeters: '3', ...values },
      }),
    );
  return { remember, ids };
};

/** The ids the module store still lists. */
const leftOf = (remember: ReturnType<typeof memory>): unknown => {
  const text = remember.read(OLD_INDEX_KEY);
  return text ? JSON.parse(text) : [];
};

describe('the presets kept in the module store before', () => {
  it('moves them to the server once, then reads the module store no more', async () => {
    const { remember, ids } = oldStore(3);
    const { presets, server } = await loaded(new OwnPresetServer(), remember);

    expect(presets.list.map((one) => [one.id, one.name])).toEqual([
      [movedId(ids[0]!), 'Old 0'],
      [movedId(ids[1]!), 'Old 1'],
      [movedId(ids[2]!), 'Old 2'],
    ]);
    expect(remember.read(MOVED_KEY)).toBe('1');
    expect(remember.read(OLD_INDEX_KEY)).toBe('');
    for (const id of ids) expect(remember.read(oldPresetKey(id))).toBe('');

    // The next page reads only the server.
    await new UserPresets(server, remember).load(signal);
    expect(server.puts).toHaveLength(3);
  });

  // At 32 presets a move was refused as full, and the record was emptied
  // all the same.
  it('keeps a preset the server has no place for, and moves it once a place frees', async () => {
    const { remember, ids } = oldStore(2);
    const server = Object.assign(new OwnPresetServer(), { max: 1 });
    const first = await loaded(server, remember);
    expect(first.presets.list.map((one) => one.name)).toEqual(['Old 0']);
    expect(leftOf(remember)).toEqual([ids[1]]);
    expect(remember.read(oldPresetKey(ids[1]!))).toContain('Old 1');
    expect(remember.read(MOVED_KEY)).toBeNull();
    expect(first.presets.unmoved).toEqual([]);

    server.max = 32;
    const second = await loaded(server, remember);
    expect(second.presets.list.map((one) => one.name)).toEqual([
      'Old 0',
      'Old 1',
    ]);
    expect(remember.read(MOVED_KEY)).toBe('1');
    expect(remember.read(oldPresetKey(ids[1]!))).toBe('');
  });

  // While the slicer's bundle could not be read, the server refused a
  // vendor base, and the record was emptied all the same.
  it('keeps them while the server cannot read the presets, and moves them once it can', async () => {
    const { remember, ids } = oldStore(1);
    const server = new OwnPresetServer();
    server.refusePut = () =>
      refusalOf('server-slicing/PRESETS_UNAVAILABLE', 503);
    await loaded(server, remember);
    expect(server.presets).toEqual([]);
    expect(leftOf(remember)).toEqual(ids);
    expect(remember.read(oldPresetKey(ids[0]!))).toContain('Old 0');

    server.refusePut = undefined;
    const again = await loaded(server, remember);
    expect(again.presets.list.map((one) => one.name)).toEqual(['Old 0']);
    expect(remember.read(MOVED_KEY)).toBe('1');
  });

  it('keeps a preset the server will not take, and says why', async () => {
    const { remember, ids } = oldStore(2);
    const server = new OwnPresetServer();
    server.refusePut = (id) =>
      id === movedId(ids[0]!)
        ? refusalOf(
            'server-slicing/INVALID',
            400,
            'perimeters is at least 0, not -3',
          )
        : undefined;
    const { presets } = await loaded(server, remember);
    expect(presets.list.map((one) => one.name)).toEqual(['Old 1']);
    expect(presets.unmoved).toEqual([
      { id: ids[0], name: 'Old 0', reason: 'perimeters is at least 0, not -3' },
    ]);
    expect(leftOf(remember)).toEqual([ids[0]]);
    expect(remember.read(oldPresetKey(ids[0]!))).toContain('Old 0');
    expect(remember.read(MOVED_KEY)).toBeNull();
  });

  it('empties the record of a preset moved before and deleted since', async () => {
    const { remember, ids } = oldStore(1);
    const server = new OwnPresetServer();
    server.deleted.add(movedId(ids[0]!));
    const { presets } = await loaded(server, remember);
    expect(presets.list).toEqual([]);
    expect(remember.read(oldPresetKey(ids[0]!))).toBe('');
    expect(remember.read(MOVED_KEY)).toBe('1');
  });

  // A tab that moved its presets late put the old draft back over a rename
  // made in another tab since.
  it('leaves alone a moved preset the person changed since, when another tab moves it late', async () => {
    const server = new OwnPresetServer();
    const first = oldStore(1);
    const late = oldStore(1);
    const a = await loaded(server, first.remember);
    const id = movedId(first.ids[0]!);
    expect(await a.presets.rename(id, 'Renamed', signal)).toBeUndefined();

    const b = await loaded(server, late.remember);
    expect(server.presets.map((one) => one.name)).toEqual(['Renamed']);
    expect(b.presets.get(id)?.name).toBe('Renamed');
    expect(late.remember.read(MOVED_KEY)).toBe('1');
  });

  // A plate that chose a preset moved before and deleted since was written
  // to choose the moved id, which names nothing.
  it('takes the vendor preset back for a plate whose preset was deleted since, and says so', async () => {
    const { remember, ids } = oldStore(1);
    remember.write(
      choicesKey('henry'),
      JSON.stringify({ print: `user:${ids[0]!}`, changes: { infill: '1' } }),
    );
    const server = new OwnPresetServer();
    server.deleted.add(movedId(ids[0]!));
    const { presets } = await loaded(server, remember, [choicesKey('henry')]);
    expect(JSON.parse(remember.read(choicesKey('henry')) ?? '')).toEqual({
      changes: { infill: '1' },
    });
    expect(presets.dropped).toBe(1);
    expect(presets.resolve(`user:${ids[0]!}`)).toBe(`user:${ids[0]!}`);
  });

  it('keeps them for the next time when the server fails, and makes none twice', async () => {
    const { remember, ids } = oldStore(2);
    const server = new OwnPresetServer();
    server.loseNextReply = true;
    await loaded(server, remember);
    expect(leftOf(remember)).toEqual([ids[0]]);

    const second = await loaded(server, remember);
    expect(second.presets.list.map((one) => one.name)).toEqual([
      'Old 0',
      'Old 1',
    ]);
    expect(server.presets).toHaveLength(2);
    expect(remember.read(MOVED_KEY)).toBe('1');
  });

  it('writes the plate choices that named a moved preset to name it as the server keeps it', async () => {
    const { remember, ids } = oldStore(1);
    remember.write(
      choicesKey('henry'),
      JSON.stringify({ print: `user:${ids[0]!}`, changes: {} }),
    );
    remember.write(
      choicesKey('charlie'),
      JSON.stringify({ print: 'vendor:0.20mm SPEED @MK4S', changes: {} }),
    );
    const { presets } = await loaded(new OwnPresetServer(), remember, [
      choicesKey('henry'),
      choicesKey('charlie'),
      choicesKey('xl'),
    ]);
    expect(JSON.parse(remember.read(choicesKey('henry')) ?? '')).toEqual({
      print: `user:${movedId(ids[0]!)}`,
      changes: {},
    });
    expect(JSON.parse(remember.read(choicesKey('charlie')) ?? '')).toEqual({
      print: 'vendor:0.20mm SPEED @MK4S',
      changes: {},
    });
    expect(remember.read(choicesKey('xl'))).toBeNull();
    // A choice not written over is read as the moved preset too.
    expect(presets.resolve(`user:${ids[0]!}`)).toBe(`user:${movedId(ids[0]!)}`);
    expect(presets.resolve('user:other')).toBe('user:other');
  });

  it('moves nothing from a module store it could not read', async () => {
    const { remember } = oldStore(1);
    const unread = Object.assign(remember, {
      ready: () => Promise.resolve(false),
    });
    const { server } = await loaded(new OwnPresetServer(), unread);
    expect(server.puts).toEqual([]);
  });
});
