import { describe, expect, it } from 'vitest';

import {
  changeOf,
  checkedSettings,
  layerHeightsFor,
  readChoices,
  writeChoices,
} from './print-settings';

describe('the choices kept for a printer', () => {
  it('reads back what it wrote', () => {
    const choices = {
      storage: 'local',
      printer: 'vendor:Original Prusa MK4S HF0.4 nozzle',
      print: 'user:a1b2c3d4e5f6',
      filament: 'vendor:Prusament PLA @MK4S HF0.4',
      changes: { fill_density: '25%', temperature: '220' },
    };
    expect(readChoices(writeChoices(choices))).toEqual(choices);
  });

  it('answers the empty choice for nothing kept or text it cannot read', () => {
    for (const text of [null, undefined, '', '{', '"text"', '[]', 'null'])
      expect(readChoices(text)).toEqual({
        storage: undefined,
        printer: undefined,
        print: undefined,
        filament: undefined,
        changes: {},
      });
  });

  it('keeps a change only of a setting a job may make', () => {
    expect(
      readChoices(
        JSON.stringify({
          changes: {
            fill_density: '30%',
            start_gcode: 'M104 S0',
            post_process: '/bin/sh',
            perimeters: 3,
          },
        }),
      ).changes,
    ).toEqual({ fill_density: '30%' });
  });

  it('reads choices kept before presets as the saved profile and its settings', () => {
    const kept = JSON.stringify({
      profile: 'core-one-petg',
      storage: 'local',
      settings: { walls: 3, supports: 'build_plate', infill_percent: 25 },
    });
    expect(readChoices(kept)).toEqual({
      storage: 'local',
      printer: 'profile:core-one-petg',
      print: 'profile:core-one-petg',
      filament: 'profile:core-one-petg',
      changes: {
        perimeters: '3',
        fill_density: '25%',
        support_material: '1',
        support_material_auto: '1',
        support_material_buildplate_only: '1',
      },
    });
  });

  it('changes only the fields and settings an edit touched', () => {
    const before = readChoices(null);
    const after = {
      ...before,
      print: 'vendor:0.15mm QUALITY @MK4S',
      changes: { fill_density: '30%' },
    };
    const stored = {
      storage: 'local',
      printer: 'vendor:Original Prusa MK4S HF0.4 nozzle',
      print: undefined,
      filament: 'vendor:Prusament PETG @MK4S',
      changes: { perimeters: '4' },
    };
    expect(changeOf(before, after)(stored)).toEqual({
      ...stored,
      print: 'vendor:0.15mm QUALITY @MK4S',
      changes: { perimeters: '4', fill_density: '30%' },
    });
    // A setting given back to the preset leaves the changes.
    expect(
      changeOf(
        { ...before, changes: { perimeters: '4' } },
        { ...before, changes: {} },
      )(stored).changes,
    ).toEqual({});
  });

  it('leaves out every Simple value the server would refuse', () => {
    expect(
      checkedSettings({
        layer_height_mm: 0.01,
        infill_percent: 101,
        walls: 0,
        supports: 'trees',
        brim_width_mm: -1,
      }),
    ).toEqual({});
    expect(checkedSettings('layer_height_mm')).toEqual({});
  });
});

describe('the layer heights offered', () => {
  it('stay under three quarters of the nozzle', () => {
    for (const nozzle of [0.25, 0.3, 0.4, 0.5, 0.6, 0.8]) {
      const heights = layerHeightsFor(nozzle);
      expect(heights).toHaveLength(4);
      expect(Math.max(...heights)).toBeLessThanOrEqual(nozzle * 0.75);
    }
  });

  it('are those of the nearest nozzle, and of 0.4 mm when none is known', () => {
    expect(layerHeightsFor(1)).toEqual(layerHeightsFor(0.8));
    expect(layerHeightsFor()).toEqual(layerHeightsFor(0.4));
  });
});
