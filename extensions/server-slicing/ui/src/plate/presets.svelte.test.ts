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
import { compatibleOf, CORE_ONE, MK4S, presetList, XL } from '../test/presets';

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

  // A printer of several tools was matched to a preset of as many extruders,
  // tool by tool in the order reported, though a printer may leave a tool's
  // number or its high-flow flag out.
  it('never matches a printer of several tools, and asks instead', () => {
    const xl2 = {
      ...presetList.printers[3]!,
      id: 'vendor:Original Prusa XL 2T Input Shaper 0.4 nozzle',
      model: 'XL2IS',
      extruders: 2,
      nozzles_mm: [0.4, 0.4],
      high_flows: [false, false],
    };
    const presets = [...presetList.printers, xl2];
    const heads = (
      tools: readonly number[],
      flag: (tool: number) => boolean | undefined = () => false,
    ): Record<string, number | boolean> => {
      const state: Record<string, number | boolean> = {};
      for (const tool of tools) {
        state[`/tools/${String(tool)}/features/nozzle_diameter`] = 0.4;
        const highFlow = flag(tool);
        if (highFlow !== undefined)
          state[`/tools/${String(tool)}/features/nozzle_high_flow`] = highFlow;
      }
      return state;
    };
    const xlOf = (state: Record<string, number | boolean>) =>
      choiceOf(
        printer('many', 'Many', 'IDLE', {
          model: 'XL',
          state: { '/state': 'IDLE', ...state },
        }),
      );
    // Tools 0 and 2, tool 1 taken off.
    expect(autoPrinterPreset(xlOf(heads([0, 2])), presets)).toBeUndefined();
    // Five tools, one of which does not say whether its nozzle is high-flow.
    expect(
      autoPrinterPreset(
        xlOf(
          heads([0, 1, 2, 3, 4], (tool) => (tool === 3 ? undefined : false)),
        ),
        presets,
      ),
    ).toBeUndefined();
    // Five tools, every one reported.
    expect(
      autoPrinterPreset(xlOf(heads([0, 1, 2, 3, 4])), presets),
    ).toBeUndefined();
    // Five tools, the four after tool 0 disabled: still an XL of five.
    const disabled = heads([0, 1, 2, 3, 4]);
    for (const tool of [1, 2, 3, 4])
      disabled[`/tools/${String(tool)}/enabled`] = false;
    expect(autoPrinterPreset(xlOf(disabled), presets)).toBeUndefined();
    // The same XL of one tool is matched.
    expect(autoPrinterPreset(xlOf(heads([0])), presets)).toBe(XL);
    // One tool, but not tool 0.
    expect(autoPrinterPreset(xlOf(heads([1])), presets)).toBeUndefined();
    // No tool reported.
    expect(autoPrinterPreset(xlOf({}), presets)).toBeUndefined();
    // A model the bundle lacks takes no preset at all.
    const odd = printer('odd', 'Odd', 'IDLE', {
      model: 'Voron',
      state: { '/state': 'IDLE', ...heads([0]) },
    });
    expect(autoPrinterPreset(choiceOf(odd), presets)).toBeUndefined();
    expect(autoPrinterPreset(undefined, presets)).toBeUndefined();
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
    // Not told the flag, the printer is not matched even to the one preset
    // of its nozzle.
    expect(
      autoPrinterPreset(choiceOf(unknownFlow), presetList.printers),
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
