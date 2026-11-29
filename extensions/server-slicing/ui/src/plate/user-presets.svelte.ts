// A person's own print and filament presets, kept in that person's module
// store. Each is a vendor or saved preset and the values changed over it, so
// the server never reads one: a job names the base preset and sends the values
// as overrides. Nobody else sees or changes them (ADR-20261129-qy3 rule 8).
//
// The index is one record and the values of each preset another, because the
// core keeps at most 4 kB in one record.
import type { Remembered } from '../remembered.svelte';
import type { SettingSection } from '../settings/types';
import { checkedValues, type UserPreset, type Values } from './presets';

/** The record that lists the presets. */
export const INDEX_KEY = 'presets.user';

/** The record that holds one preset's values. */
export const valuesKey = (id: string): string => `presets.user.${id}`;

/** How many presets one person keeps, so the index fits one record. */
export const MAX_PRESETS = 32;

/** The longest name of a preset. */
export const MAX_NAME = 60;

interface Entry {
  readonly id: string;
  readonly kind: SettingSection;
  readonly name: string;
  readonly base: string;
}

const entriesOf = (text: string | null): Entry[] => {
  if (!text) return [];
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return [];
  }
  if (!Array.isArray(value)) return [];
  return value.flatMap((item: unknown): Entry[] => {
    if (typeof item !== 'object' || item === null) return [];
    const { id, kind, name, base } = item as Record<string, unknown>;
    return typeof id === 'string' &&
      (kind === 'print' || kind === 'filament') &&
      typeof name === 'string' &&
      typeof base === 'string'
      ? [{ id, kind, name, base }]
      : [];
  });
};

const valuesOf = (text: string | null): Values => {
  if (!text) return {};
  try {
    return checkedValues(JSON.parse(text));
  } catch {
    return {};
  }
};

const newId = (): string =>
  Array.from(crypto.getRandomValues(new Uint8Array(6)), (byte) =>
    byte.toString(16).padStart(2, '0'),
  ).join('');

/** Why a preset could not be saved, as a key under `slicer.presets.refused`. */
export type PresetRefusal = 'full' | 'name';

/**
 * The presets of the person on the page. A shared store of this page: the
 * presets are read from the person's records whenever they are drawn, so a
 * change from another tab shows once the store has it.
 */
export class UserPresets {
  readonly #remember: Remembered;

  constructor(remember: Remembered) {
    this.#remember = remember;
  }

  /** Every preset, in the order they were saved. Read-only by design. */
  get list(): readonly UserPreset[] {
    return entriesOf(this.#remember.read(INDEX_KEY)).map((entry) => ({
      ...entry,
      values: valuesOf(this.#remember.read(valuesKey(entry.id))),
    }));
  }

  get(id: string): UserPreset | undefined {
    return this.list.find((one) => one.id === id);
  }

  /** True when the store did not keep the last change of a preset. */
  unsaved(id?: string): boolean {
    const index = this.#remember.unsaved?.(INDEX_KEY) ?? false;
    return id === undefined
      ? index
      : index || (this.#remember.unsaved?.(valuesKey(id)) ?? false);
  }

  /** Saves a new preset and answers its id, or why it was not saved. */
  save(
    kind: SettingSection,
    name: string,
    base: string,
    values: Values,
  ): { id: string } | { refused: PresetRefusal } {
    const trimmed = name.trim();
    if (trimmed === '' || trimmed.length > MAX_NAME) return { refused: 'name' };
    if (entriesOf(this.#remember.read(INDEX_KEY)).length >= MAX_PRESETS)
      return { refused: 'full' };
    const id = newId();
    this.#remember.write(valuesKey(id), JSON.stringify(checkedValues(values)));
    this.#remember.update(INDEX_KEY, (stored) =>
      JSON.stringify([...entriesOf(stored), { id, kind, name: trimmed, base }]),
    );
    return { id };
  }

  /** Writes new values over a preset. */
  update(id: string, values: Values): void {
    this.#remember.write(valuesKey(id), JSON.stringify(checkedValues(values)));
  }

  rename(id: string, name: string): PresetRefusal | undefined {
    const trimmed = name.trim();
    if (trimmed === '' || trimmed.length > MAX_NAME) return 'name';
    this.#remember.update(INDEX_KEY, (stored) =>
      JSON.stringify(
        entriesOf(stored).map((one) =>
          one.id === id ? { ...one, name: trimmed } : one,
        ),
      ),
    );
    return undefined;
  }

  /** Removes a preset. Its values record is left empty. */
  remove(id: string): void {
    this.#remember.update(INDEX_KEY, (stored) =>
      JSON.stringify(entriesOf(stored).filter((one) => one.id !== id)),
    );
    this.#remember.write(valuesKey(id), '{}');
  }
}
