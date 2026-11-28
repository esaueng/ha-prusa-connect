import { ModuleStore } from '@prusa/connect-ui/slots';
import { describe, expect, it } from 'vitest';

import { choicesKey, PRINTER_KEY } from './plate/print-settings';
import { ModuleRecords, storeKey } from './remembered.svelte';
import { NAMESPACE, serverRefusal, StateBackend } from './test/module-state';

// Every name the page keeps a record under, and ids no printer has yet.
const names = [
  PRINTER_KEY,
  choicesKey(undefined),
  choicesKey('henry'),
  choicesKey('none'),
  choicesKey('9f2a4c18-6d3b-4e07-b5a1-8c0f2d7e4b93'),
  choicesKey('Prusa XL #2'),
  choicesKey('tiskárna/šachty'),
  choicesKey('a'.repeat(128)),
  choicesKey('a'.repeat(129)),
  choicesKey(''),
  'listing.slicer.jobs',
  'listing.slicer.releases',
  '',
  '-',
  '.hidden',
  'UPPER',
  'plain',
  'with-hyphen',
  'h--0',
];

describe('the store key a name is kept under', () => {
  it('is one the core accepts, for any name', () => {
    for (const name of names)
      expect(serverRefusal(storeKey(name))).toBe(undefined);
  });

  it('is a different key for every name', () => {
    const keys = names.map(storeKey);
    expect(new Set(keys).size).toBe(names.length);
  });

  it('keeps a printer whose id is a UUID readable', () => {
    expect(storeKey(PRINTER_KEY)).toBe('plate-2eprinter');
    expect(storeKey(choicesKey('9f2a4c18-6d3b-4e07-b5a1-8c0f2d7e4b93'))).toBe(
      'plate-2echoices-2e9f2a4c18-2d6d3b-2d4e07-2db5a1-2d8c0f2d7e4b93',
    );
  });

  it('is refused by the test core exactly where the server refuses it', async () => {
    const core = new StateBackend();
    const refused = core.client().putModuleState({
      path: { namespace: NAMESPACE, key: PRINTER_KEY },
      body: { value: 'charlie' },
    });
    await expect(refused).rejects.toMatchObject({
      status: 422,
      code: 'core.validation/REQUEST_INVALID',
    });
    expect(core.records.size).toBe(0);
    expect(serverRefusal('a'.repeat(63))).toBe(undefined);
    expect(serverRefusal('a'.repeat(64))).toBeDefined();
    expect(serverRefusal('-a')).toBeDefined();
    expect(serverRefusal('a-')).toBeDefined();
    expect(serverRefusal('a-b')).toBe(undefined);
  });

  it('hashes a name too long for one label', () => {
    expect(storeKey(choicesKey('a'.repeat(128)))).toMatch(/^h--[0-9a-f]{16}$/u);
  });
});

describe('the module records', () => {
  it('reads back what it wrote, from a store opened again on the same core', async () => {
    const core = new StateBackend();
    const first = await core.open();
    first.remembered.write(PRINTER_KEY, 'charlie');
    first.remembered.write(choicesKey('Prusa XL #2'), '{"walls":3}');
    first.remembered.write('listing.slicer.jobs', '{"view":"cards"}');
    await expect.poll(() => core.records.size).toBe(3);
    await core.settled();
    expect(first.store.error).toBe(undefined);
    expect(core.refused).toEqual([]);

    const again = await core.open();
    expect(again.remembered.read(PRINTER_KEY)).toBe('charlie');
    expect(again.remembered.read(choicesKey('Prusa XL #2'))).toBe(
      '{"walls":3}',
    );
    expect(again.remembered.read('listing.slicer.jobs')).toBe(
      '{"view":"cards"}',
    );
  });

  it('says a write the core refused was not kept', async () => {
    const core = new StateBackend();
    const { store, remembered } = await core.open();
    core.failWrites = 500;
    remembered.write(PRINTER_KEY, 'charlie');
    expect(remembered.unsaved(PRINTER_KEY)).toBe(false);

    await expect.poll(() => remembered.unsaved(PRINTER_KEY)).toBe(true);
    expect(store.error).toBeDefined();
    expect(remembered.read(PRINTER_KEY)).toBe(null);
  });

  it('says a write under a key the store refuses was not kept', () => {
    // A store handed the raw name, as the page did before, refuses it at once.
    const store = new ModuleStore(NAMESPACE, { storage: null });
    store.set(PRINTER_KEY, 'charlie');
    expect(store.error?.message).toMatch(/not one label/u);

    const remembered = new ModuleRecords(store);
    remembered.write(PRINTER_KEY, 'charlie');
    expect(remembered.unsaved(PRINTER_KEY)).toBe(false);
    expect(remembered.unsaved('never.written')).toBe(false);
  });
});
