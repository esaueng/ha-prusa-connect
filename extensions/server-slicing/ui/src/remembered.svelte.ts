// What the page keeps for the person between visits, in the module's own store.
//
// The core keeps a record only under a key of one DNS-1123 label: lowercase
// letters, digits and inner hyphens, at most 63 of them (`validStateKey` in
// internal/transport/http/httpapi/modulestate.go). The library's ModuleStore
// refuses any other key before it sends. The page names its records with dots
// and printer ids, which hold any character, so every name is encoded into one
// label on its way to the store, here and nowhere else.

import type { ListingStore } from '@prusa/connect-ui/primitives';
import type { ScopedStore } from '@prusa/connect-ui/slots';

/** The longest key the core accepts. */
const MAX_KEY = 63;

const encoder = new TextEncoder();

const PLAIN = /^[a-z0-9]$/u;

/** FNV-1a over the UTF-8 bytes, 64 bits as 16 hex digits. A short name, not a secret. */
const digest = (text: string): string => {
  let hash = 0xcbf29ce484222325n;
  for (const byte of encoder.encode(text)) {
    hash ^= BigInt(byte);
    hash = (hash * 0x100000001b3n) & 0xffffffffffffffffn;
  }
  return hash.toString(16).padStart(16, '0');
};

/**
 * The store key a name is kept under.
 *
 * A lowercase letter or a digit stands for itself. Every other character is
 * written as its UTF-8 bytes, each one a hyphen and two hex digits, so `.` is
 * `-2e` and `-` is `-2d`. Every hyphen starts an escape, so two names never
 * share a key.
 *
 * A name that would start with an escape, or come out longer than 63, is kept
 * under `h--` and a 64-bit digest of it instead. No escaped name holds two
 * hyphens in a row, so a digest key never meets one.
 */
export const storeKey = (name: string): string => {
  let key = '';
  for (const char of name) {
    if (PLAIN.test(char)) {
      key += char;
      continue;
    }
    for (const byte of encoder.encode(char))
      key += `-${byte.toString(16).padStart(2, '0')}`;
  }
  if (key !== '' && !key.startsWith('-') && key.length <= MAX_KEY) return key;
  return `h--${digest(name)}`;
};

/** A store the page reads and writes by name, and that says what it did not keep. */
export interface Remembered extends ListingStore {
  /**
   * True when the store does not hold the value last written under `name`,
   * because it refused the key or the core refused the write. Absent on a
   * store that keeps every write, such as one held in memory.
   */
  unsaved?(name: string): boolean;
}

/**
 * The module's store, read and written by name.
 *
 * The library's store applies a write at once and puts the record back when
 * the core refuses it, so a write it did not keep shows as a record that no
 * longer holds what was written.
 */
export class ModuleRecords implements Remembered {
  readonly #store: ScopedStore;
  /** What this page last wrote under each name. */
  #written = $state<Record<string, string>>({});

  constructor(store: ScopedStore) {
    this.#store = store;
  }

  read(name: string): string | null {
    return this.#store.get(storeKey(name)) ?? null;
  }

  write(name: string, value: string): void {
    this.#written[name] = value;
    this.#store.set(storeKey(name), value);
  }

  unsaved(name: string): boolean {
    const written = this.#written[name];
    return written !== undefined && this.#store.get(storeKey(name)) !== written;
  }
}
