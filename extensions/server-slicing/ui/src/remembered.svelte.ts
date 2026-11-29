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

/** A UTF-16 surrogate, which stands alone where `for...of` yields one by itself. */
const SURROGATE = /^[\uD800-\uDFFF]$/u;

/**
 * FNV-1a over the UTF-16 code units, 64 bits as 16 hex digits. A short name,
 * not a secret. Code units rather than UTF-8, which writes every unpaired
 * surrogate as U+FFFD, so two names never share the text that is hashed.
 */
const digest = (text: string): string => {
  let hash = 0xcbf29ce484222325n;
  const mix = (byte: number): void => {
    hash ^= BigInt(byte);
    hash = (hash * 0x100000001b3n) & 0xffffffffffffffffn;
  };
  for (let index = 0; index < text.length; index += 1) {
    const unit = text.charCodeAt(index);
    mix(unit >> 8);
    mix(unit & 0xff);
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
 * A name that would start with an escape, would come out longer than 63, or
 * holds a surrogate with no partner, which has no UTF-8, is kept under `h--`
 * and a 64-bit digest of it instead. No escaped name holds two hyphens in a
 * row, so a digest key never meets one.
 */
export const storeKey = (name: string): string => {
  let key = '';
  for (const char of name) {
    if (PLAIN.test(char)) {
      key += char;
      continue;
    }
    if (SURROGATE.test(char)) return `h--${digest(name)}`;
    for (const byte of encoder.encode(char))
      key += `-${byte.toString(16).padStart(2, '0')}`;
  }
  if (key !== '' && !key.startsWith('-') && key.length <= MAX_KEY) return key;
  return `h--${digest(name)}`;
};

/** A change to one stored text: the new text, made from the one stored. */
export type Change = (stored: string | null) => string;

/** A store the page reads and writes by name, and that says what it did not keep. */
export interface Remembered extends ListingStore {
  /**
   * Changes what is kept under `name`. The change is made on the stored
   * text once the store has read it, so a field the change leaves alone keeps
   * the value stored there.
   */
  update(name: string, change: Change): void;
  /**
   * True when the store does not hold what was last written under `name`:
   * the core refused it, or its records could not be read, so a change could
   * not be made on them. Absent on a store that keeps every write, such as
   * one held in memory.
   */
  unsaved?(name: string): boolean;
  /**
   * Resolves once the store has read the person's records, true when it read
   * them and false when it could not. Absent on a store that never reads,
   * such as one held in memory.
   */
  ready?(): Promise<boolean>;
  /**
   * True until the store has read the person's records, or found it could
   * not. What the page draws meanwhile may not be what the person kept.
   */
  readonly reading?: boolean;
}

/**
 * What the library's store says about its first read and its writes. A host
 * that runs an older library leaves out `loadError` and `saving`.
 */
interface FirstRead {
  ready?(): Promise<void>;
  readonly loadError?: Error | undefined;
  readonly error?: Error | undefined;
  readonly saving?: boolean;
}

/**
 * The older stores whose first read this page has seen succeed. The host
 * hands every mount of the page the same store, and an older store keeps its
 * last error until a write succeeds. Once a read is known to have succeeded,
 * a later refusal says nothing about it.
 */
const readSeen = new WeakSet<FirstRead>();

/**
 * True when the store's first read failed.
 *
 * An older store has no `loadError` and puts the reason in `error`. Only this
 * module writes to its store, and it writes nothing until it has judged the
 * read. So a reason there the first time it is judged is the read's. After
 * the read was seen to succeed, the reason is a refused write's.
 */
const readFailed = (store: FirstRead): boolean => {
  if ('loadError' in store) return store.loadError !== undefined;
  if (readSeen.has(store)) return false;
  if (store.error !== undefined) return true;
  readSeen.add(store);
  return false;
};

/**
 * The module's store, read and written by name.
 *
 * Until the store has read the person's records from the core, a change is
 * held here and nothing is written: a write made from what the page drew
 * before the records arrived would replace them. Once they arrive, each
 * change is made on what is stored, in the order made. A read meanwhile
 * answers what the changes make of what the store holds, so the page draws
 * the person's changes at once.
 *
 * The library's store applies a write at once and puts the record back when
 * the core refuses the newest write of a key, so a write it did not keep
 * shows as a record that no longer holds what was written.
 */
export class ModuleRecords implements Remembered {
  readonly #store: ScopedStore & FirstRead;
  /** What this page last wrote under each name. */
  #written = $state<Record<string, string>>({});
  /** The changes held until the store has read the records, by name. */
  #waiting = $state.raw<Readonly<Record<string, readonly Change[]>>>({});
  #reading = $state(true);
  /** The first read failed, so the held changes are never written. */
  #unread = $state(false);
  /** The first read, and whether it read the records. */
  readonly #read: Promise<boolean>;

  constructor(store: ScopedStore) {
    this.#store = store;
    const read = this.#store.ready?.();
    if (!read) {
      this.#reading = false;
      this.#read = Promise.resolve(true);
      return;
    }
    this.#read = read.then(() => {
      this.#reading = false;
      if (readFailed(this.#store)) {
        this.#unread = true;
        return false;
      }
      const waiting = this.#waiting;
      this.#waiting = {};
      for (const [name, changes] of Object.entries(waiting)) {
        const text = changes.reduce<string | null>(
          (stored, change) => change(stored),
          this.#stored(name),
        );
        if (text !== null) this.#put(name, text);
      }
      return true;
    });
  }

  ready(): Promise<boolean> {
    return this.#read;
  }

  get reading(): boolean {
    return this.#reading;
  }

  /**
   * True while a change is held for the first read, or a write is on its way
   * to the core. Closing the tab then loses it.
   *
   * An older store has no `saving` and says nothing when a write is answered.
   * So on an older host only the changes held for the first read count, and a
   * write already sent is not covered.
   */
  get pending(): boolean {
    const held = !this.#unread && Object.keys(this.#waiting).length > 0;
    return held || this.#store.saving === true;
  }

  read(name: string): string | null {
    const base =
      name in this.#written
        ? (this.#written[name] ?? null)
        : this.#stored(name);
    return (this.#waiting[name] ?? []).reduce<string | null>(
      (stored, change) => change(stored),
      base,
    );
  }

  write(name: string, value: string): void {
    this.update(name, () => value);
  }

  update(name: string, change: Change): void {
    if (this.#reading || this.#unread) {
      this.#waiting = {
        ...this.#waiting,
        [name]: [...(this.#waiting[name] ?? []), change],
      };
      return;
    }
    this.#put(name, change(this.read(name)));
  }

  unsaved(name: string): boolean {
    if (this.#unread && name in this.#waiting) return true;
    const written = this.#written[name];
    return written !== undefined && this.#stored(name) !== written;
  }

  #stored(name: string): string | null {
    return this.#store.get(storeKey(name)) ?? null;
  }

  #put(name: string, value: string): void {
    this.#written[name] = value;
    this.#store.set(storeKey(name), value);
  }
}
