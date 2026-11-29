import { describe, expect, it } from 'vitest';

import { SETTINGS } from './catalog';
import { checkedField, choiceKey, firstItem, slug } from './fields';
import { searchSettings, visiblePages } from './visible';

const definition = (key: string) => {
  const found = SETTINGS[key];
  if (!found) throw new Error(`${key} is not in the catalog`);
  return found;
};

describe('one field of the drawer', () => {
  it.each([
    ['perimeters', '3', '3'],
    ['perimeters', '2.5', undefined],
    ['perimeters', '-1', undefined],
    ['layer_height', '0,15', '0.15'],
    ['layer_height', 'fine', undefined],
    ['fill_density', '40', '40%'],
    ['fill_density', '40%', '40%'],
    ['fill_density', '140%', undefined],
    ['first_layer_height', '75%', '75%'],
    ['first_layer_height', '0.3', '0.3'],
    ['temperature', '1600', undefined],
    ['temperature', '', undefined],
    ['filament_retract_length', '', 'nil'],
  ])('reads %s typed as %j as %j', (key, typed, want) => {
    expect(checkedField(definition(key), typed)).toBe(want);
  });

  it('shows the first value of a setting kept for each extruder', () => {
    expect(firstItem('215,220')).toBe('215');
    expect(firstItem(undefined)).toBeUndefined();
  });

  it('names a choice as the generator names it', () => {
    expect(slug('outer_only')).toBe('outerOnly');
    expect(slug('3dhoneycomb')).toBe('3dhoneycomb');
    expect(slug('FFF')).toBe('fFF');
    expect(choiceKey('brim_type', 'no_brim')).toBe(
      'slicer.ps.setting.brim_type.choice.noBrim',
    );
  });
});

describe('the settings each mode shows', () => {
  const keys = (mode: 'advanced' | 'expert', extruders = 1) =>
    visiblePages(mode, extruders).flatMap((page) =>
      page.groups.flatMap((group) => group.settings),
    );

  it("shows PrusaSlicer's Advanced settings in Advanced, and every one in Expert", () => {
    const advanced = keys('advanced');
    const expert = keys('expert', 5);
    expect(advanced).toContain('perimeters');
    expect(advanced).toContain('external_perimeter_speed');
    expect(advanced.every((key) => SETTINGS[key]?.mode !== 'expert')).toBe(
      true,
    );
    expect(expert.length).toBeGreaterThan(advanced.length);
    expect(new Set(expert)).toEqual(new Set(Object.keys(SETTINGS)));
  });

  it('draws the page of several extruders for a printer with several', () => {
    const pages = (extruders: number) =>
      visiblePages('expert', extruders).map((page) => page.key);
    expect(pages(1)).not.toContain('slicer.ps.page.print.multipleExtruders');
    expect(pages(5)).toContain('slicer.ps.page.print.multipleExtruders');
  });

  it('finds settings by every word of their label or key', () => {
    const label = (key: string): string =>
      key === 'perimeter_speed' ? 'Perimeters' : key;
    expect(
      searchSettings('perimeter speed', label).map((one) => one.key),
    ).toContain('perimeter_speed');
    expect(searchSettings('   ', label)).toEqual([]);
    expect(searchSettings('nothing like this', label)).toEqual([]);
  });
});
