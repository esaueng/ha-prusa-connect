import { describe, expect, it } from 'vitest';

import { printerChoicesOf } from './printers';
import {
  autoPrinterPreset,
  checkedValues,
  filamentChoices,
  modifiedKeys,
  printChoices,
  simpleOf,
  simpleValues,
  type UserPreset,
  withChange,
} from './presets';
import {
  charlie,
  henry,
  printer,
  xl,
} from '../views/prepare-panel/prepare-fixtures';
import {
  compatibleOf,
  CORE_ONE,
  MK4S,
  presetList,
  XL,
  XL5,
} from '../test/presets';

const choiceOf = (device: Parameters<typeof printerChoicesOf>[0][number]) => {
  const [choice] = printerChoicesOf([device]);
  if (!choice) throw new Error('no printer');
  return choice;
};

describe('the printer preset of a printer', () => {
  it("maps a printer to its model's vendor preset, preferring the input-shaper model", () => {
    expect(autoPrinterPreset(choiceOf(henry), presetList.printers)).toBe(
      CORE_ONE,
    );
    expect(autoPrinterPreset(choiceOf(charlie), presetList.printers)).toBe(
      MK4S,
    );
    // The XL reports the model XL, and the bundle has the XLIS.
    expect(autoPrinterPreset(choiceOf(xl), presetList.printers)).toBe(XL);
  });

  it('takes the nozzle the printer reports', () => {
    const big = {
      ...presetList.printers[2]!,
      id: 'vendor:Original Prusa MK4S HF0.6 nozzle',
      nozzle_mm: 0.6,
      nozzles_mm: [0.6],
    };
    const reporting = printer('six', 'Six', 'IDLE', {
      model: 'MK4S',
      state: {
        '/state': 'IDLE',
        '/tools/0/features/nozzle_diameter': 0.6,
        '/tools/0/features/nozzle_high_flow': true,
      },
    });
    expect(
      autoPrinterPreset(choiceOf(reporting), [...presetList.printers, big]),
    ).toBe(big.id);
  });

  // An XL mapped to the one-tool XLIS whatever its tools, and a model the
  // bundle lacks took the first preset of the list.
  it('matches the tools the printer reports, and chooses nothing it is not sure of', () => {
    const heads = (count: number): Record<string, number | boolean> => {
      const state: Record<string, number | boolean> = {};
      for (let at = 0; at < count; at += 1) {
        state[`/tools/${String(at)}/features/nozzle_diameter`] = 0.4;
        state[`/tools/${String(at)}/features/nozzle_high_flow`] = false;
      }
      return state;
    };
    const fiveTools = printer('five', 'Five', 'IDLE', {
      model: 'XL',
      state: { '/state': 'IDLE', ...heads(5) },
    });
    expect(autoPrinterPreset(choiceOf(fiveTools), presetList.printers)).toBe(
      XL5,
    );
    // Two tools: the list has no XL of two.
    const twoTools = printer('two', 'Two', 'IDLE', {
      model: 'XL',
      state: { '/state': 'IDLE', ...heads(2) },
    });
    expect(
      autoPrinterPreset(choiceOf(twoTools), presetList.printers),
    ).toBeUndefined();
    // No tool reported: the XL of one tool and of five both fit.
    const silent = printer('silent', 'Silent', 'IDLE', {
      model: 'XL',
      state: { '/state': 'IDLE' },
    });
    expect(
      autoPrinterPreset(choiceOf(silent), presetList.printers),
    ).toBeUndefined();
    // A model the bundle lacks takes no preset at all.
    const odd = printer('odd', 'Odd', 'IDLE', { model: 'Voron' });
    expect(
      autoPrinterPreset(choiceOf(odd), presetList.printers),
    ).toBeUndefined();
    expect(autoPrinterPreset(undefined, presetList.printers)).toBeUndefined();
  });

  // An XL of a 0.4 and a 0.6 nozzle mapped to a preset of 0.4 on both, as
  // only the first tool was compared.
  it('compares the nozzle of every tool, and chooses nothing for a tool it is not told of', () => {
    const xl2 = (id: string, nozzles: number[]) => ({
      ...presetList.printers[3]!,
      id,
      model: 'XL2IS',
      extruders: 2,
      nozzles_mm: nozzles,
      high_flows: [false, false],
    });
    const same = xl2('vendor:XL 2T 0.4', [0.4, 0.4]);
    const mixed = xl2('vendor:XL 2T 0.4 0.6', [0.4, 0.6]);
    const tools = (second: number | undefined) =>
      printer('two', 'Two', 'IDLE', {
        model: 'XL',
        state: {
          '/state': 'IDLE',
          '/tools/0/features/nozzle_diameter': 0.4,
          '/tools/0/features/nozzle_high_flow': false,
          '/tools/1/features/nozzle_high_flow': false,
          ...(second === undefined
            ? {}
            : { '/tools/1/features/nozzle_diameter': second }),
        },
      });
    expect(
      autoPrinterPreset(choiceOf(tools(0.6)), [...presetList.printers, same]),
    ).toBeUndefined();
    expect(
      autoPrinterPreset(choiceOf(tools(0.6)), [
        ...presetList.printers,
        same,
        mixed,
      ]),
    ).toBe(mixed.id);
    expect(
      autoPrinterPreset(choiceOf(tools(0.4)), [
        ...presetList.printers,
        same,
        mixed,
      ]),
    ).toBe(same.id);
    // The second tool's nozzle is not reported.
    expect(
      autoPrinterPreset(choiceOf(tools(undefined)), [
        ...presetList.printers,
        same,
        mixed,
      ]),
    ).toBeUndefined();
  });

  it('chooses nothing between a high-flow and a plain nozzle it cannot tell apart', () => {
    const plain = {
      ...presetList.printers[2]!,
      id: 'vendor:Original Prusa MK4S 0.4 nozzle',
      variant: '0.4',
      high_flow: false,
      high_flows: [false],
    };
    const unknownFlow = printer('flow', 'Flow', 'IDLE', {
      model: 'MK4S',
      state: { '/state': 'IDLE', '/tools/0/features/nozzle_diameter': 0.4 },
    });
    expect(
      autoPrinterPreset(choiceOf(unknownFlow), [...presetList.printers, plain]),
    ).toBeUndefined();
    expect(
      autoPrinterPreset(choiceOf(charlie), [...presetList.printers, plain]),
    ).toBe(MK4S);
  });
});

const own: UserPreset[] = [
  {
    id: 'a1',
    kind: 'print',
    name: 'Strong',
    base: 'vendor:0.20mm SPEED @COREONE',
    values: { perimeters: '4' },
  },
  {
    id: 'b2',
    kind: 'filament',
    name: 'Hot PETG',
    base: 'vendor:Prusament PETG @COREONE',
    values: { temperature: '250' },
  },
  {
    id: 'c3',
    kind: 'print',
    name: 'For the MK4S',
    base: 'vendor:0.20mm SPEED @MK4S',
    values: {},
  },
];

describe('the print and filament choices', () => {
  it("lists the person's own presets over those that fit the printer", () => {
    const prints = printChoices(compatibleOf(CORE_ONE), own);
    expect(prints.map((one) => one.id)).toEqual([
      'user:a1',
      'vendor:0.20mm SPEED @COREONE',
      'vendor:0.15mm QUALITY @COREONE',
    ]);
    expect(prints[0]?.base).toBe('vendor:0.20mm SPEED @COREONE');
  });

  it('leaves out a filament that does not fit the print', () => {
    const quality = 'vendor:0.15mm QUALITY @COREONE';
    expect(
      filamentChoices(compatibleOf(CORE_ONE), quality, own).map(
        (one) => one.id,
      ),
    ).toEqual(['vendor:Prusament PLA @COREONE']);
    expect(
      filamentChoices(compatibleOf(CORE_ONE), undefined, own).map(
        (one) => one.name,
      ),
    ).toEqual(['Hot PETG', 'Prusament PLA', 'Prusament PETG']);
  });
});

describe('the changes over the presets', () => {
  it('drops a change back to the preset value', () => {
    const preset = { perimeters: '2', fill_density: '15%' };
    const changed = withChange({}, preset, 'perimeters', '3');
    expect(changed).toEqual({ perimeters: '3' });
    expect(withChange(changed, preset, 'perimeters', '2')).toEqual({});
    expect(withChange(changed, preset, 'perimeters', undefined)).toEqual({});
    expect(
      modifiedKeys({ perimeters: '3', fill_density: '15%' }, preset),
    ).toEqual(new Set(['perimeters']));
  });

  it('keeps only the settings a job may change', () => {
    expect(
      checkedValues({
        perimeters: '3',
        start_gcode: 'M104 S0',
        nozzle_diameter: '0.6',
        temperature: 210,
        fill_density: 'x'.repeat(129),
      }),
    ).toEqual({ perimeters: '3' });
  });

  it('reads and writes the five Simple settings as PrusaSlicer settings', () => {
    const written = simpleValues({
      layer_height_mm: 0.28,
      infill_percent: 25,
      walls: 3,
      supports: 'build_plate',
      brim_width_mm: 5,
    });
    expect(written).toEqual({
      layer_height: '0.28',
      fill_density: '25%',
      perimeters: '3',
      support_material: '1',
      support_material_auto: '1',
      support_material_buildplate_only: '1',
      brim_width: '5',
      brim_type: 'outer_only',
    });
    expect(simpleOf(written)).toEqual({
      layer_height_mm: 0.28,
      infill_percent: 25,
      walls: 3,
      supports: 'build_plate',
      brim_width_mm: 5,
    });
    expect(simpleOf(simpleValues({ brim_width_mm: 0 }))).toEqual({
      brim_width_mm: 0,
    });
    expect(
      simpleOf({
        support_material: '1',
        support_material_buildplate_only: '0',
      }),
    ).toEqual({ supports: 'everywhere' });
  });
});
