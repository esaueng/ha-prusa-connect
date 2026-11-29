import { describe, expect, it } from 'vitest';

import { storeKey } from '../remembered.svelte';
import { memory, StateBackend } from '../test/module-state';
import {
  INDEX_KEY,
  MAX_PRESETS,
  UserPresets,
  valuesKey,
} from './user-presets.svelte';

const BASE = 'vendor:0.20mm SPEED @COREONE';

describe("a person's own presets", () => {
  it('saves, renames, updates and deletes a preset', () => {
    const presets = new UserPresets(memory());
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
    presets.update(saved.id, { perimeters: '5', fill_density: '30%' });
    expect(presets.get(saved.id)).toMatchObject({
      name: 'Stronger',
      values: { perimeters: '5', fill_density: '30%' },
    });

    presets.remove(saved.id);
    expect(presets.list).toEqual([]);
  });

  it('refuses a name that is empty or too long, and more presets than it keeps', () => {
    const presets = new UserPresets(memory());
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

  it('keeps the presets in records the core takes, and reads them back', async () => {
    const core = new StateBackend();
    const first = await core.open();
    const presets = new UserPresets(first.remembered);
    const saved = presets.save(
      'filament',
      'Hot PETG',
      'vendor:Prusament PETG',
      {
        temperature: '250',
      },
    );
    if (!('id' in saved)) throw new Error('the preset was refused');
    await core.settled();
    expect(core.refused).toEqual([]);
    expect(core.records.has(storeKey(INDEX_KEY))).toBe(true);
    expect(core.records.has(storeKey(valuesKey(saved.id)))).toBe(true);

    const again = await core.open();
    expect(new UserPresets(again.remembered).list).toEqual([
      {
        id: saved.id,
        kind: 'filament',
        name: 'Hot PETG',
        base: 'vendor:Prusament PETG',
        values: { temperature: '250' },
      },
    ]);
  });

  it('reads nothing from a record it cannot read', () => {
    const remember = memory();
    remember.write(INDEX_KEY, '{');
    expect(new UserPresets(remember).list).toEqual([]);
    remember.write(
      INDEX_KEY,
      JSON.stringify([{ id: 'x', kind: 'printer', name: 'No', base: 'b' }]),
    );
    expect(new UserPresets(remember).list).toEqual([]);
  });
});
