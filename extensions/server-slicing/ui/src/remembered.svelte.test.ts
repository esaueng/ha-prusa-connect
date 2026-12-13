import { ModuleStore, type ScopedStore } from '@prusa/connect-ui/slots';
import { flushSync } from 'svelte';
import { describe, expect, it } from 'vitest';

import { askBeforeLeaving } from './leave-guard.svelte';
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

/** Lets the core's waiting writes through, the newest first, until none waits. */
const letThroughNewestFirst = async (core: StateBackend): Promise<void> => {
  for (;;) {
    // Long enough for the SDK to send what the store sends next.
    await new Promise((resolve) => setTimeout(resolve, 20));
    if (core.heldWrites === 0) return;
    core.releaseNewest();
  }
};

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

  it('gives a surrogate with no partner a key of its own', () => {
    const lone = ['\uD800', '\uDC00', 'a\uD800b'];
    const replaced = ['\uFFFD', '\uFFFD', 'a\uFFFDb'];
    for (const [at, name] of lone.entries()) {
      expect(serverRefusal(storeKey(name))).toBe(undefined);
      expect(storeKey(name)).not.toBe(storeKey(replaced[at] ?? ''));
    }
    const long = 'a'.repeat(80);
    expect(storeKey(`${long}\uD800`)).not.toBe(storeKey(`${long}\uFFFD`));
    // A surrogate pair is one character, written as its UTF-8.
    expect(storeKey('a\uD83D\uDE00')).toBe('a-f0-9f-98-80');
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
    core.refuse = () => 500;
    remembered.write(PRINTER_KEY, 'charlie');
    expect(remembered.unsaved(PRINTER_KEY)).toBe(false);

    await expect.poll(() => remembered.unsaved(PRINTER_KEY)).toBe(true);
    expect(store.error).toBeDefined();
    expect(store.get(storeKey(PRINTER_KEY))).toBe(undefined);
    // The page still draws the choice, for the plate on the screen.
    expect(remembered.read(PRINTER_KEY)).toBe('charlie');
  });

  it('writes nothing until the records are read, then makes each change on them', async () => {
    const core = new StateBackend();
    core.records.set(storeKey('plate.choices.henry'), 'stored');
    const release = core.holdReads();
    const { store, remembered } = core.connect();

    remembered.update(
      'plate.choices.henry',
      (stored) => `${String(stored)}+walls`,
    );
    remembered.update(
      'plate.choices.henry',
      (stored) => `${String(stored)}+brim`,
    );
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(core.writes).toEqual([]);
    expect(remembered.read('plate.choices.henry')).toBe('null+walls+brim');

    release();
    await store.ready();
    await expect
      .poll(() => core.records.get(storeKey('plate.choices.henry')))
      .toBe('stored+walls+brim');
    expect(core.writes).toHaveLength(1);
    expect(remembered.unsaved('plate.choices.henry')).toBe(false);
  });

  it('writes nothing and says so when the records could not be read', async () => {
    const puts: string[] = [];
    const store = new ModuleStore(NAMESPACE, {
      storage: null,
      client: {
        listModuleState: () => Promise.reject(new Error('offline')),
        getModuleState: () => Promise.reject(new Error('offline')),
        putModuleState: ({ path }) => {
          puts.push(path.key);
          return Promise.resolve({ key: path.key, value: '' });
        },
        deleteModuleState: () => Promise.resolve(),
      },
    });
    const remembered = new ModuleRecords(store);
    remembered.write(PRINTER_KEY, 'charlie');
    await store.ready();

    await expect.poll(() => remembered.unsaved(PRINTER_KEY)).toBe(true);
    expect(puts).toEqual([]);
    expect(remembered.read(PRINTER_KEY)).toBe('charlie');
  });

  it('leaves the newest value on the core when an older write is answered last', async () => {
    const core = new StateBackend();
    const { remembered } = await core.open();
    core.holdWrites();

    remembered.write(PRINTER_KEY, 'charlie');
    remembered.write(PRINTER_KEY, 'xl');
    await letThroughNewestFirst(core);
    await core.settled();

    expect(core.records.get(storeKey(PRINTER_KEY))).toBe('xl');
    expect(remembered.read(PRINTER_KEY)).toBe('xl');
    expect(remembered.unsaved(PRINTER_KEY)).toBe(false);
  });

  it('does not say a write failed when a newer one was kept', async () => {
    const core = new StateBackend();
    const { store, remembered } = await core.open();
    core.refuse = (_key, value) => (value === 'charlie' ? 500 : undefined);
    core.holdWrites();

    remembered.write(PRINTER_KEY, 'charlie');
    remembered.write(PRINTER_KEY, 'xl');
    await letThroughNewestFirst(core);
    await core.settled();

    expect(core.records.get(storeKey(PRINTER_KEY))).toBe('xl');
    expect(remembered.unsaved(PRINTER_KEY)).toBe(false);
    expect(store.error).toBe(undefined);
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

/**
 * The store a host on an older library hands a module: it reads and writes
 * the same, but has no `loadError` and no `saving`. A failed first read shows
 * only in `error`.
 */
class OlderHost implements ScopedStore {
  readonly #store: ModuleStore;

  constructor(store: ModuleStore) {
    this.#store = store;
  }

  get error(): Error | undefined {
    return this.#store.error;
  }

  ready(): Promise<void> {
    return this.#store.ready();
  }

  get(key: string): string | undefined {
    return this.#store.get(key);
  }

  set(key: string, value: string): void {
    this.#store.set(key, value);
  }

  delete(key: string): void {
    this.#store.delete(key);
  }

  keys(): readonly string[] {
    return this.#store.keys();
  }
}

describe('the module records on an older host', () => {
  it('writes nothing and says so when the first read failed', async () => {
    const core = new StateBackend();
    const stored = JSON.stringify({ settings: { walls: 5 } });
    core.records.set(storeKey(choicesKey('henry')), stored);
    core.failReads = 1;
    const { store } = core.connect();
    const remembered = new ModuleRecords(new OlderHost(store));

    remembered.update(choicesKey('henry'), () => '{"settings":{}}');
    await store.ready();
    await new Promise((resolve) => setTimeout(resolve, 20));

    expect(core.writes).toEqual([]);
    expect(core.records.get(storeKey(choicesKey('henry')))).toBe(stored);
    expect(remembered.unsaved(choicesKey('henry'))).toBe(true);
  });

  it('writes again on a later visit after a write was refused', async () => {
    const core = new StateBackend();
    const { store } = await core.open();
    // The host hands every visit the same store.
    const host = new OlderHost(store);
    const first = new ModuleRecords(host);
    await store.ready();
    await new Promise((resolve) => setTimeout(resolve, 0));
    core.refuse = () => 500;
    first.write(PRINTER_KEY, 'charlie');
    await expect.poll(() => first.unsaved(PRINTER_KEY)).toBe(true);
    expect(store.error).toBeDefined();

    core.refuse = undefined;
    const again = new ModuleRecords(host);
    again.write(PRINTER_KEY, 'xl');
    await expect.poll(() => core.records.get(storeKey(PRINTER_KEY))).toBe('xl');
    expect(again.unsaved(PRINTER_KEY)).toBe(false);
  });

  it('writes once the first read has answered', async () => {
    const core = new StateBackend();
    const { store } = core.connect();
    const remembered = new ModuleRecords(new OlderHost(store));

    remembered.write(PRINTER_KEY, 'charlie');
    await expect
      .poll(() => core.records.get(storeKey(PRINTER_KEY)))
      .toBe('charlie');
    expect(remembered.unsaved(PRINTER_KEY)).toBe(false);
  });
});

describe('closing the tab while a choice is on its way', () => {
  const leave = (): boolean => {
    flushSync();
    const event = new Event('beforeunload', { cancelable: true });
    window.dispatchEvent(event);
    return event.defaultPrevented;
  };

  it('asks first while a write waits behind another', async () => {
    const core = new StateBackend();
    const { remembered } = await core.open();
    core.holdWrites();
    const stop = $effect.root(() => {
      askBeforeLeaving(() => remembered.pending);
    });
    try {
      expect(leave()).toBe(false);
      remembered.write(PRINTER_KEY, 'henry');
      remembered.write(PRINTER_KEY, 'charlie');
      expect(leave()).toBe(true);

      await letThroughNewestFirst(core);
      await core.settled();
      await expect.poll(leave).toBe(false);
      expect(core.records.get(storeKey(PRINTER_KEY))).toBe('charlie');
    } finally {
      stop();
    }
  });

  it('asks first while a change waits for the first read', async () => {
    const core = new StateBackend();
    const release = core.holdReads();
    const { store, remembered } = core.connect();
    const stop = $effect.root(() => {
      askBeforeLeaving(() => remembered.pending);
    });
    try {
      remembered.write(PRINTER_KEY, 'charlie');
      expect(leave()).toBe(true);

      release();
      await store.ready();
      await core.settled();
      await expect.poll(leave).toBe(false);
    } finally {
      stop();
    }
  });
});
