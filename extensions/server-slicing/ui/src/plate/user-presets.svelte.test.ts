import { describe, expect, it } from 'vitest';

import { storeKey } from '../remembered.svelte';
import { SETTINGS } from '../settings/catalog';
import { memory, StateBackend } from '../test/module-state';
import {
  INDEX_KEY,
  MAX_NAME,
  MAX_PRESETS,
  presetKey,
  UserPresets,
} from './user-presets.svelte';

const BASE = 'vendor:0.20mm SPEED @COREONE';

/** A store in memory, once it has read its (empty) records. */
const read = async () => {
  const remember = memory();
  await expect.poll(() => remember.reading).toBe(false);
  return remember;
};

describe("a person's own presets", () => {
  it('saves, renames, updates and deletes a preset', async () => {
    const presets = new UserPresets(await read());
    const saved = presets.save('print', '  Strong  ', BASE, {
      perimeters: '4',
      start_gcode: 'M104 S0',
    });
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
    expect(presets.rename(saved.id, 'Stronger')).toBeUndefined();
    expect(
      presets.update(saved.id, { perimeters: '5', fill_density: '30%' }),
    ).toBeUndefined();
    expect(presets.get(saved.id)).toMatchObject({
      name: 'Stronger',
      values: { perimeters: '5', fill_density: '30%' },
    });

    presets.remove(saved.id);
    expect(presets.list).toEqual([]);
  });

  it('refuses a name that is empty or too long, and more presets than it keeps', async () => {
    const presets = new UserPresets(await read());
    expect(presets.save('print', '   ', BASE, {})).toEqual({ refused: 'name' });
    expect(presets.save('print', 'x'.repeat(61), BASE, {})).toEqual({
      refused: 'name',
    });
    for (let at = 0; at < MAX_PRESETS; at += 1)
      expect(
        presets.save('filament', `PLA ${String(at)}`, BASE, {}),
      ).toHaveProperty('id');
    expect(presets.save('filament', 'One more', BASE, {})).toEqual({
      refused: 'full',
    });
    expect(presets.rename(presets.list[0]?.id ?? '', '')).toBe('name');
  });

  // An index that held every name grew past the 4 kB a record holds at the
  // 25th preset of long names, and the presets past that were lost.
  it('keeps every preset of the longest names, each record within what the core takes', async () => {
    const core = new StateBackend();
    const first = await core.open();
    const presets = new UserPresets(first.remembered);
    for (let at = 0; at < MAX_PRESETS; at += 1) {
      const name = `${String(at).padStart(2, '0')} ${'x'.repeat(MAX_NAME - 3)}`;
      expect(
        presets.save(
          'filament',
          name,
          `vendor:${'Long vendor name '.repeat(4)}`,
          {
            temperature: '250',
          },
        ),
      ).toHaveProperty('id');
    }
    await core.settled();
    expect(core.refused).toEqual([]);
    expect(presets.unsaved()).toBe(false);

    const again = await core.open();
    expect(new UserPresets(again.remembered).list).toHaveLength(MAX_PRESETS);
  });

  it('refuses a preset larger than one record, and writes nothing of it', async () => {
    const presets = new UserPresets(await read());
    const huge = Object.fromEntries(
      Object.keys(SETTINGS)
        .slice(0, 40)
        .map((key) => [key, '1'.repeat(120)]),
    );
    expect(presets.save('print', 'Huge', BASE, huge)).toEqual({
      refused: 'large',
    });
    expect(presets.list).toEqual([]);
    const saved = presets.save('print', 'Small', BASE, {});
    if (!('id' in saved)) throw new Error('the preset was refused');
    expect(presets.update(saved.id, huge)).toBe('large');
    expect(presets.get(saved.id)?.values).toEqual({});
  });

  // A save made while the records were read was added over the stored
  // index, past the most presets a person keeps.
  it('saves nothing until the stored presets are read', async () => {
    const core = new StateBackend();
    const ids = Array.from({ length: MAX_PRESETS }, (_, at) =>
      String(at).padStart(12, '0'),
    );
    core.records.set(storeKey(INDEX_KEY), JSON.stringify(ids));
    for (const id of ids)
      core.records.set(
        storeKey(presetKey(id)),
        JSON.stringify({ kind: 'print', name: id, base: BASE, values: {} }),
      );
    const release = core.holdReads();
    const { remembered } = core.connect();
    const presets = new UserPresets(remembered);

    expect(presets.save('print', 'Early', BASE, {})).toEqual({
      refused: 'reading',
    });
    release();
    await expect.poll(() => remembered.reading).toBe(false);
    expect(presets.list).toHaveLength(MAX_PRESETS);
    expect(presets.save('print', 'Late', BASE, {})).toEqual({
      refused: 'full',
    });
  });

  it('says so when the core does not keep a preset', async () => {
    const core = new StateBackend();
    const { remembered } = await core.open();
    core.refuse = () => 500;
    const presets = new UserPresets(remembered);
    const saved = presets.save('print', 'Lost', BASE, { perimeters: '4' });
    if (!('id' in saved)) throw new Error('the preset was refused');
    await expect.poll(() => presets.unsaved(saved.id)).toBe(true);
    expect(presets.unsaved()).toBe(true);
  });

  it('reads nothing from a record it cannot read', () => {
    const remember = memory();
    remember.write(INDEX_KEY, '{');
    expect(new UserPresets(remember).list).toEqual([]);
    remember.write(INDEX_KEY, JSON.stringify(['x']));
    remember.write(
      presetKey('x'),
      JSON.stringify({ kind: 'printer', name: 'No', base: 'b' }),
    );
    expect(new UserPresets(remember).list).toEqual([]);
  });
});

// One write the core refused lost a preset: an index that names a preset
// whose record was not kept counted it among the 32, and a preset whose
// index write was refused was kept and never listed.
describe('a write of the presets the core refuses', () => {
  it('shows the refusal, lists no preset without its record, and does not count it', async () => {
    const core = new StateBackend();
    const first = await core.open();
    const presets = new UserPresets(first.remembered);
    for (let at = 0; at < MAX_PRESETS - 1; at += 1)
      presets.save('print', `Kept ${String(at)}`, BASE, {});
    await core.settled();

    // The record of the next one is refused, and its id reaches the index.
    core.refuse = (key) => (key === storeKey(INDEX_KEY) ? undefined : 500);
    const lost = presets.save('print', 'Lost record', BASE, {});
    if (!('id' in lost)) throw new Error('the preset was refused');
    await expect.poll(() => presets.unsaved()).toBe(true);
    core.refuse = undefined;

    const again = new UserPresets((await core.open()).remembered);
    expect(again.list.map((one) => one.name)).not.toContain('Lost record');
    expect(again.list).toHaveLength(MAX_PRESETS - 1);
    // The id with no record takes no place: one more preset fits.
    expect(again.save('print', 'Last', BASE, {})).toHaveProperty('id');
    await core.settled();
    const third = new UserPresets((await core.open()).remembered);
    expect(third.list).toHaveLength(MAX_PRESETS);
  });

  it('shows a refused index write, and the preset is not kept', async () => {
    const core = new StateBackend();
    const { remembered } = await core.open();
    const presets = new UserPresets(remembered);
    core.refuse = (key) => (key === storeKey(INDEX_KEY) ? 500 : undefined);
    const saved = presets.save('filament', 'No index', BASE, {});
    if (!('id' in saved)) throw new Error('the preset was refused');
    await expect.poll(() => presets.unsaved(saved.id)).toBe(true);
    core.refuse = undefined;

    expect(new UserPresets((await core.open()).remembered).list).toEqual([]);
  });
});

// A save the core refused was retried under a new id: a refused record still
// counted among the 32, so the retry at 31 was refused as full, and a refused
// index left the first attempt's id in the page's index beside the retry's.
describe('a save retried after the core refused it', () => {
  it('frees the place of a refused record, and the retry keeps the preset', async () => {
    const core = new StateBackend();
    const presets = new UserPresets((await core.open()).remembered);
    for (let at = 0; at < MAX_PRESETS - 1; at += 1)
      presets.save('print', `Kept ${String(at)}`, BASE, {});
    await core.settled();

    core.refuse = (key) => (key === storeKey(INDEX_KEY) ? undefined : 500);
    const first = presets.save('print', 'Retried', BASE, {});
    if (!('id' in first)) throw new Error('the preset was refused');
    await expect.poll(() => presets.unsaved()).toBe(true);
    expect(presets.list).toHaveLength(MAX_PRESETS - 1);

    core.refuse = undefined;
    expect(presets.save('print', 'Retried', BASE, {})).toEqual({
      id: first.id,
    });
    await core.settled();
    expect(presets.unsaved()).toBe(false);
    const again = new UserPresets((await core.open()).remembered);
    expect(again.list).toHaveLength(MAX_PRESETS);
    expect(again.get(first.id)?.name).toBe('Retried');
  });

  it('writes a retry of a refused index over the first attempt, as one preset', async () => {
    const core = new StateBackend();
    const presets = new UserPresets((await core.open()).remembered);
    core.refuse = (key) => (key === storeKey(INDEX_KEY) ? 500 : undefined);
    const first = presets.save('filament', 'Once', BASE, {});
    if (!('id' in first)) throw new Error('the preset was refused');
    await expect.poll(() => presets.unsaved()).toBe(true);
    expect(presets.list).toEqual([]);

    core.refuse = undefined;
    expect(presets.save('filament', 'Once', BASE, {})).toEqual({
      id: first.id,
    });
    await core.settled();
    expect(presets.unsaved()).toBe(false);
    const again = new UserPresets((await core.open()).remembered);
    expect(again.list.map((one) => one.name)).toEqual(['Once']);
    const records = [...core.records.keys()].filter(
      (key) => key !== storeKey(INDEX_KEY),
    );
    expect(records).toEqual([storeKey(presetKey(first.id))]);
  });

  it('gives a new save after a kept one an id of its own', async () => {
    const core = new StateBackend();
    const presets = new UserPresets((await core.open()).remembered);
    const first = presets.save('print', 'One', BASE, {});
    const second = presets.save('print', 'Two', BASE, {});
    if (!('id' in first) || !('id' in second))
      throw new Error('a preset was refused');
    expect(second.id).not.toBe(first.id);
    await core.settled();
    const again = new UserPresets((await core.open()).remembered);
    expect(again.list.map((one) => one.name)).toEqual(['One', 'Two']);
  });
});
