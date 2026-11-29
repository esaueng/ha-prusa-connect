import { describe, expect, it, vi } from 'vitest';

import { testPrepare } from '../views/prepare-panel/prepare-fixtures';
import { CORE_ONE } from '../test/presets';
import { PresetStore } from './preset-store.svelte';

const SELECTION = {
  printer: CORE_ONE,
  print: 'vendor:0.20mm SPEED @COREONE',
  filament: 'vendor:Prusament PLA @COREONE',
};

describe('the presets of a workspace', () => {
  it('reads each piece once, however often it is asked for', async () => {
    const api = {
      presets: vi.fn(testPrepare.presets),
      compatible: vi.fn(testPrepare.compatible),
      values: vi.fn(testPrepare.values),
    };
    const store = new PresetStore(api);
    const { signal } = new AbortController();
    expect(store.list).toBeUndefined();

    await Promise.all([store.load(signal), store.load(signal)]);
    await Promise.all([
      store.fits(CORE_ONE, signal),
      store.fits(CORE_ONE, signal),
    ]);
    await store.fits(CORE_ONE, signal);
    await store.values(SELECTION, signal);
    await store.values({ ...SELECTION, printer: 'another' }, signal);

    expect(api.presets).toHaveBeenCalledTimes(1);
    expect(api.compatible).toHaveBeenCalledTimes(1);
    expect(api.values).toHaveBeenCalledTimes(1);
    expect(store.list?.printers).toHaveLength(4);
    expect(store.compatibleFor(CORE_ONE)?.default_print).toBe(SELECTION.print);
    expect(store.valuesFor(SELECTION)?.print.perimeters).toBe('2');
  });

  it('keeps the fault of a request, and reads again when asked again', async () => {
    let fail = true;
    const store = new PresetStore({
      ...testPrepare,
      compatible: (printer) =>
        fail
          ? Promise.reject(
              Object.assign(new Error('no bundle'), {
                code: 'server-slicing/INVALID',
              }),
            )
          : testPrepare.compatible(printer, new AbortController().signal),
    });
    const { signal } = new AbortController();
    await store.fits(CORE_ONE, signal);
    expect(store.faultFor(CORE_ONE)?.code).toBe('server-slicing/INVALID');
    expect(store.loadingFor(CORE_ONE)).toBe(false);

    fail = false;
    await store.fits(CORE_ONE, signal);
    expect(store.faultFor(CORE_ONE)).toBeUndefined();
    expect(store.compatibleFor(CORE_ONE)).toBeDefined();
  });
});
