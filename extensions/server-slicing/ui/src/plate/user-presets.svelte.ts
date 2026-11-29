// A person's own print and filament presets, kept in that person's module
// store. Each is a vendor or saved preset and the values changed over it, so
// the server never reads one: a job names the base preset and sends the values
// as overrides. Nobody else sees or changes them (ADR-20261129-qy3 rule 8).
//
// The core keeps at most 4 kB in one record. So each preset is a record of its
// own, and the index lists the presets by id alone.
import type { Remembered } from '../remembered.svelte';
import type { SettingSection } from '../settings/types';
import { checkedValues, type UserPreset, type Values } from './presets';

/** The record that lists the presets, by id. */
export const INDEX_KEY = 'presets.user';

/** The record that holds one preset. */
export const presetKey = (id: string): string => `presets.user.${id}`;

/** How many presets one person keeps. */
export const MAX_PRESETS = 32;

/** The longest name of a preset. */
export const MAX_NAME = 60;

/** The most bytes the core keeps in one record. */
export const MAX_RECORD_BYTES = 4096;

const encoder = new TextEncoder();

const idsOf = (text: string | null): string[] => {
  if (!text) return [];
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return [];
  }
  return Array.isArray(value)
    ? value.filter((id): id is string => typeof id === 'string')
    : [];
};

const presetOf = (id: string, text: string | null): UserPreset | undefined => {
  if (!text) return undefined;
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return undefined;
  }
  if (typeof value !== 'object' || value === null) return undefined;
  const { kind, name, base, values } = value as Record<string, unknown>;
  return (kind === 'print' || kind === 'filament') &&
    typeof name === 'string' &&
    typeof base === 'string'
    ? { id, kind, name, base, values: checkedValues(values) }
    : undefined;
};

const newId = (): string =>
  Array.from(crypto.getRandomValues(new Uint8Array(6)), (byte) =>
    byte.toString(16).padStart(2, '0'),
  ).join('');

/**
 * Why a preset was not saved, as a key under `slicer.presets.refused`: the
 * person keeps as many as there may be, the name is empty or too long, the
 * preset is larger than one record, or the person's presets are still being
 * read.
 */
export type PresetRefusal = 'full' | 'name' | 'large' | 'reading';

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
    return idsOf(this.#remember.read(INDEX_KEY)).flatMap((id) => {
      const preset = presetOf(id, this.#remember.read(presetKey(id)));
      return preset ? [preset] : [];
    });
  }

  get(id: string): UserPreset | undefined {
    return this.list.find((one) => one.id === id);
  }

  /**
   * True when the store did not keep the last change of the presets, or of
   * one of them: the core refused it.
   */
  unsaved(id?: string): boolean {
    const unsaved = (name: string): boolean =>
      this.#remember.unsaved?.(name) ?? false;
    if (id !== undefined) return unsaved(INDEX_KEY) || unsaved(presetKey(id));
    return (
      unsaved(INDEX_KEY) ||
      idsOf(this.#remember.read(INDEX_KEY)).some((one) =>
        unsaved(presetKey(one)),
      )
    );
  }

  /** Saves a new preset and answers its id, or why it was not saved. */
  save(
    kind: SettingSection,
    name: string,
    base: string,
    values: Values,
  ): { id: string } | { refused: PresetRefusal } {
    // The count is only known once the person's records are read.
    if (this.#remember.reading) return { refused: 'reading' };
    const trimmed = name.trim();
    if (trimmed === '' || trimmed.length > MAX_NAME) return { refused: 'name' };
    // An id whose record the core did not keep is no preset and takes no
    // place among the ones kept.
    if (this.list.length >= MAX_PRESETS) return { refused: 'full' };
    const id = newId();
    // The record first, then the index, so the index never names a record
    // that was not written. A write the core refuses shows in unsaved.
    const refused = this.#put({ id, kind, name: trimmed, base, values });
    if (refused) return { refused };
    this.#remember.update(INDEX_KEY, (stored) =>
      JSON.stringify([...this.#kept(stored), id]),
    );
    return { id };
  }

  /** Writes new values over a preset, or answers why it cannot. */
  update(id: string, values: Values): PresetRefusal | undefined {
    const preset = this.get(id);
    return preset ? this.#put({ ...preset, values }) : 'name';
  }

  rename(id: string, name: string): PresetRefusal | undefined {
    const trimmed = name.trim();
    if (trimmed === '' || trimmed.length > MAX_NAME) return 'name';
    const preset = this.get(id);
    return preset ? this.#put({ ...preset, name: trimmed }) : 'name';
  }

  /** The ids of an index whose record is there. */
  #kept(stored: string | null): string[] {
    return idsOf(stored).filter(
      (id) => presetOf(id, this.#remember.read(presetKey(id))) !== undefined,
    );
  }

  /** Removes a preset. Its record is left empty. */
  remove(id: string): void {
    this.#remember.update(INDEX_KEY, (stored) =>
      JSON.stringify(idsOf(stored).filter((one) => one !== id)),
    );
    this.#remember.write(presetKey(id), '');
  }

  /** Writes one preset's record, when it fits one record. */
  #put(preset: UserPreset): PresetRefusal | undefined {
    const text = JSON.stringify({
      kind: preset.kind,
      name: preset.name,
      base: preset.base,
      values: checkedValues(preset.values),
    });
    // The core counts the record as the JSON string it is sent as.
    if (encoder.encode(JSON.stringify(text)).length > MAX_RECORD_BYTES)
      return 'large';
    this.#remember.write(presetKey(preset.id), text);
    return undefined;
  }
}
