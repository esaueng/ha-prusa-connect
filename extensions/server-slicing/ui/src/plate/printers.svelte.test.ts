import { describe, expect, it } from 'vitest';

import {
  charlie,
  henry,
  printer,
  xl,
} from '../views/prepare-panel/prepare-fixtures';
import {
  bedOccupied,
  decidePrint,
  defaultPrinterOf,
  type PlateReadiness,
  printerChoiceOf,
  printerChoicesOf,
} from './printers';

const ready: PlateReadiness = {
  parts: 2,
  outside: 0,
  profile: true,
  slicer: true,
  reading: false,
  storage: true,
  busy: false,
  importing: false,
};

describe('a printer in the picker', () => {
  it('reads the state, the material, the progress and the bed', () => {
    expect(printerChoiceOf(charlie)).toEqual({
      id: 'charlie',
      name: 'Charlie',
      model: 'MK4S',
      state: 'PRINTING',
      stateKey: 'state.PRINTING',
      progress: 63,
      remainingMs: 3_600_000,
      material: 'PETG',
      bed: { min_x: 0, min_y: 0, max_x: 250, max_y: 210, height: 220 },
      mayPrint: true,
      nozzle: { mm: 0.4, highFlow: true },
    });
  });

  it('reads how long the print on it still takes, while one runs', () => {
    const job = {
      device_job_id: '7',
      display_name: 'bracket.gcode',
      id: 'job-7',
      path: 'usb/bracket.gcode',
      progress: 12.4,
      state: 'PRINTING',
      time_remaining_ms: 3_600_000,
    };
    const at = { ...job, running: true };
    expect(printerChoiceOf({ ...henry, job: at })).toMatchObject({
      progress: 12,
      remainingMs: 3_600_000,
    });
    const over = { ...job, running: false };
    expect(printerChoiceOf({ ...henry, job: over })).toMatchObject({
      progress: undefined,
      remainingMs: undefined,
    });
  });

  it('reads a printer that left as offline, whatever it said last', () => {
    expect(printerChoiceOf({ ...henry, connected: false }).state).toBe(
      'OFFLINE',
    );
  });

  it('has no bed when the driver reports none', () => {
    const noVolume = { ...henry };
    delete noVolume.build_volume;
    expect(printerChoiceOf(noVolume).bed).toBeUndefined();
  });

  it('lists the printers that can print now first, each group by name', () => {
    const zed = printer('zed', 'Zed', 'READY');
    const retired = printer('old', 'Old', 'IDLE', {
      retired: { at: '2026-01-01T00:00:00Z', reason: 'ownership_changed' },
    });
    expect(
      printerChoicesOf([charlie, zed, retired, xl, henry]).map((one) => one.id),
    ).toEqual(['henry', 'xl', 'zed', 'charlie']);
  });
});

describe('the printer the plate opens for', () => {
  const noBed = (id: string, name: string, state: string) => {
    const device = printer(id, name, state);
    delete device.build_volume;
    return device;
  };

  it('is one with a known bed, even while a printer without one is free', () => {
    const choices = printerChoicesOf([noBed('klipper', 'A', 'IDLE'), charlie]);
    expect(choices[0]?.id).toBe('klipper');
    expect(defaultPrinterOf(choices)?.id).toBe('charlie');
  });

  it('is a free one among printers alike, and one the person may print on', () => {
    expect(defaultPrinterOf(printerChoicesOf([charlie, henry]))?.id).toBe(
      'henry',
    );
    expect(
      defaultPrinterOf(printerChoicesOf([{ ...henry, verbs: [] }, charlie]))
        ?.id,
    ).toBe('charlie');
  });

  it('is the only printer there is, and none without printers', () => {
    expect(
      defaultPrinterOf(printerChoicesOf([noBed('k', 'K', 'OFFLINE')]))?.id,
    ).toBe('k');
    expect(defaultPrinterOf([])).toBeUndefined();
  });
});

describe('what the Print button does', () => {
  it('prints on an idle or ready printer', () => {
    expect(decidePrint(printerChoiceOf(henry), ready, 'queueInstall')).toEqual({
      action: 'print',
      block: undefined,
    });
    expect(
      decidePrint(
        printerChoiceOf(printer('r', 'R', 'READY')),
        ready,
        'queueInstall',
      ),
    ).toEqual({ action: 'print', block: undefined });
  });

  it('queues on a printer at work', () => {
    for (const state of ['PRINTING', 'PAUSED', 'ATTENTION', 'BUSY']) {
      const busy = printerChoiceOf(printer('b', 'B', state));
      expect(decidePrint(busy, ready, undefined)).toEqual({
        action: 'queue',
        block: undefined,
      });
      // A queue refusal keeps the action disabled.
      expect(decidePrint(busy, ready, 'queueInstall')).toEqual({
        action: 'queue',
        block: 'queueInstall',
      });
    }
  });

  it('prints on a printer whose last print ended, after the bed is said to be clear', () => {
    for (const state of ['FINISHED', 'STOPPED']) {
      const ended = printerChoiceOf(printer('e', 'E', state));
      expect(decidePrint(ended, ready, 'queueInstall')).toEqual({
        action: 'print',
        block: undefined,
      });
      expect(bedOccupied(ended)).toBe(true);
    }
    expect(bedOccupied(printerChoiceOf(henry))).toBe(false);
    expect(bedOccupied(printerChoiceOf(charlie))).toBe(false);
  });

  it('says a missing slicer before the presets it would bring', () => {
    expect(
      decidePrint(
        printerChoiceOf(henry),
        { ...ready, slicer: false, profile: false, outside: 1 },
        undefined,
      ).block,
    ).toBe('noSlicer');
  });

  it('refuses a printer that is away, in error or not the person’s to use', () => {
    expect(
      decidePrint(
        printerChoiceOf({ ...henry, connected: false }),
        ready,
        undefined,
      ).block,
    ).toBe('offline');
    expect(
      decidePrint(printerChoiceOf(printer('e', 'E', 'ERROR')), ready, undefined)
        .block,
    ).toBe('state');
    expect(
      decidePrint(printerChoiceOf({ ...henry, verbs: [] }), ready, undefined)
        .block,
    ).toBe('notAllowed');
    expect(decidePrint(undefined, ready, undefined).block).toBe('noPrinter');
  });

  it('refuses a plate that cannot be sliced before it asks the printer', () => {
    const idle = printerChoiceOf(henry);
    expect(
      decidePrint(idle, { ...ready, parts: 0 }, 'queueInstall').block,
    ).toBe('empty');
    expect(
      decidePrint(idle, { ...ready, outside: 1 }, 'queueInstall').block,
    ).toBe('outside');
    expect(
      decidePrint(idle, { ...ready, profile: false }, 'queueInstall').block,
    ).toBe('noProfile');
    expect(
      decidePrint(idle, { ...ready, slicer: false }, 'queueInstall').block,
    ).toBe('noSlicer');
    expect(
      decidePrint(idle, { ...ready, storage: false }, 'queueInstall').block,
    ).toBe('noStorage');
    expect(
      decidePrint(idle, { ...ready, busy: true }, 'queueInstall').block,
    ).toBe('busy');
    // A plate outside the bed is the first thing said, even on a busy printer.
    expect(
      decidePrint(
        printerChoiceOf(charlie),
        { ...ready, outside: 1 },
        'queueInstall',
      ),
    ).toEqual({ action: 'queue', block: 'outside' });
  });
});
