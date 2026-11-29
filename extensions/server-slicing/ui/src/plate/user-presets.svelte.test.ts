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
