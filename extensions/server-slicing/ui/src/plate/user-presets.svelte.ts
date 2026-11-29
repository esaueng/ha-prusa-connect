// A person's own print and filament presets, which the server keeps for that
// person alone (ADR-20261129-qy3 rule 8). Each is a vendor or saved preset and
// the values changed over it, so a job never names one: it sends the base
// preset and the values as overrides.
//
// The server makes a preset and counts the person's presets in one step, and
// a create carries a key of the page's own. A create the server may have made
// without the page hearing back is sent again under the same key, so a retry
// answers the preset the first one made and never makes a second.
//
// The presets were once kept in the person's module store, one record each
// beside an index of their ids. The first time the page reads the presets, it
// creates each one found there on the server under a key made from its old
// id, so a run cut short and run again makes none twice. Once every one is on
// the server or was refused for good, the old records are emptied and a mark
// says they are never read again.
import { describeFault, type FaultText } from '@prusa/connect-ui/i18n';

import type { ServerUserPreset, UserPresetDraft } from '../api';
import type { Remembered } from '../remembered.svelte';
import type { SettingSection } from '../settings/types';
import type { PrepareApi } from '../views/prepare-panel/prepare-api';
import { checkedValues, type UserPreset, type Values } from './presets';

/** The record that listed the presets kept in the module store, by id. */
export const OLD_INDEX_KEY = 'presets.user';

/** The record that held one preset kept in the module store. */
export const oldPresetKey = (id: string): string => `presets.user.${id}`;

/** The record that says the old presets were moved to the server. */
export const MOVED_KEY = 'presets.user.moved';

/** How many presets one person keeps, until the server says. */
export const MAX_PRESETS = 32;

/** The longest name of a preset. */
export const MAX_NAME = 60;

/** The key a preset moved from the module store is created under. */
export const movedKey = (id: string): string => `moved-${id}`;

/**
 * Why a change of the presets was not made, as a key under
 * `slicer.presets.refused`: the person keeps as many as there may be, the
 * name is empty or too long, the preset is larger than the server keeps, the
 * presets are still being read, the server did not take its settings, or the
 * server could not be reached or failed.
 */
export type PresetRefusal =
  'full' | 'name' | 'large' | 'reading' | 'invalid' | 'failed';

/** The module's codes a change of the presets is refused with for good. */
const REFUSALS: Readonly<Record<string, PresetRefusal>> = {
  'server-slicing/PRESETS_FULL': 'full',
  'server-slicing/PRESET_TOO_LARGE': 'large',
  'server-slicing/INVALID': 'invalid',
  'server-slicing/IDEMPOTENCY_KEY_REUSED': 'invalid',
};

const refusalOf = (error: unknown): PresetRefusal =>
  REFUSALS[describeFault(error).code ?? ''] ?? 'failed';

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

/** A preset as a record of the module store held it. */
const oldDraftOf = (text: string | null): UserPresetDraft | undefined => {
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
    ? { kind, name, base, values: checkedValues(values) }
    : undefined;
};

const presetOf = (served: ServerUserPreset): UserPreset => ({
  id: served.id,
  kind: served.kind,
  name: served.name,
  base: served.base,
  values: checkedValues(served.values),
});

const newKey = (): string =>
  Array.from(crypto.getRandomValues(new Uint8Array(16)), (byte) =>
    byte.toString(16).padStart(2, '0'),
  ).join('');

const nameOf = (name: string): string | undefined => {
  const trimmed = name.trim();
  return trimmed === '' || trimmed.length > MAX_NAME ? undefined : trimmed;
};

/** A create sent under a key, and the preset it sent. */
interface Attempt {
  readonly key: string;
  readonly draft: string;
}

/**
 * The presets of the person on the page, as the server last answered them.
 * The list is replaced whole when the server answers, so it is read-only by
 * design.
 */
export class UserPresets {
  readonly #api: PrepareApi['ownPresets'];
  readonly #remember: Remembered;
  #list = $state.raw<readonly UserPreset[]>([]);
  #max = $state(MAX_PRESETS);
  #loaded = $state(false);
  #fault = $state.raw<FaultText>();
  /** The last create the server did not answer, which a retry sends again. */
  #attempt: Attempt | undefined;

  constructor(api: PrepareApi['ownPresets'], remember: Remembered) {
    this.#api = api;
    this.#remember = remember;
  }

  /** Every preset, in the order they were made. */
  get list(): readonly UserPreset[] {
    return this.#list;
  }

  /** True once the presets were read from the server. */
  get loaded(): boolean {
    return this.#loaded;
  }

  /** Why the presets could not be read. */
  get fault(): FaultText | undefined {
    return this.#fault;
  }

  get(id: string): UserPreset | undefined {
    return this.#list.find((one) => one.id === id);
  }

  /**
   * Reads the presets, after moving any the module store holds to the
   * server.
   */
  async load(signal: AbortSignal): Promise<void> {
    try {
      await this.#move(signal);
      const served = await this.#api.list(signal);
      this.#list = served.items.map(presetOf);
      this.#max = served.max;
      this.#loaded = true;
      this.#fault = undefined;
    } catch (error) {
      if (!signal.aborted) this.#fault = describeFault(error);
    }
  }

  /** Saves a new preset and answers its id, or why it was not saved. */
  async save(
    kind: SettingSection,
    name: string,
    base: string,
    values: Values,
    signal: AbortSignal,
  ): Promise<{ id: string } | { refused: PresetRefusal }> {
    if (!this.#loaded) return { refused: 'reading' };
    const trimmed = nameOf(name);
    if (trimmed === undefined) return { refused: 'name' };
    if (this.#list.length >= this.#max) return { refused: 'full' };
    const draft: UserPresetDraft = {
      kind,
      name: trimmed,
      base,
      values: checkedValues(values),
    };
    const text = JSON.stringify(draft);
    // The same preset sent again after no answer is the same create.
    const key = this.#attempt?.draft === text ? this.#attempt.key : newKey();
    this.#attempt = { key, draft: text };
    try {
      const made = presetOf(await this.#api.create(key, draft, signal));
      this.#attempt = undefined;
      this.#list = [...this.#list.filter((one) => one.id !== made.id), made];
      return { id: made.id };
    } catch (error) {
      return { refused: refusalOf(error) };
    }
  }

  /** Writes new values over a preset, or answers why it cannot. */
  update(
    id: string,
    values: Values,
    signal: AbortSignal,
  ): Promise<PresetRefusal | undefined> {
    const preset = this.get(id);
    return preset
      ? this.#put({ ...preset, values }, signal)
      : Promise.resolve('name');
  }

  rename(
    id: string,
    name: string,
    signal: AbortSignal,
  ): Promise<PresetRefusal | undefined> {
    const trimmed = nameOf(name);
    const preset = this.get(id);
    return trimmed === undefined || !preset
      ? Promise.resolve('name')
      : this.#put({ ...preset, name: trimmed }, signal);
  }

  /** Deletes a preset. One the server has no longer is deleted already. */
  async remove(
    id: string,
    signal: AbortSignal,
  ): Promise<PresetRefusal | undefined> {
    try {
      await this.#api.remove(id, signal);
    } catch (error) {
      if (describeFault(error).code !== 'server-slicing/PRESET_NOT_FOUND')
        return refusalOf(error);
    }
    this.#list = this.#list.filter((one) => one.id !== id);
    return undefined;
  }

  async #put(
    preset: UserPreset,
    signal: AbortSignal,
  ): Promise<PresetRefusal | undefined> {
    try {
      const written = presetOf(
        await this.#api.update(
          preset.id,
          {
            kind: preset.kind,
            name: preset.name,
            base: preset.base,
            values: checkedValues(preset.values),
          },
          signal,
        ),
      );
      this.#list = this.#list.map((one) =>
        one.id === written.id ? written : one,
      );
      return undefined;
    } catch (error) {
      return refusalOf(error);
    }
  }

  /**
   * Creates on the server each preset the module store holds, and empties
   * the old records once every one is there or was refused for good. A
   * failure that may pass leaves them for the next time the page opens.
   */
  async #move(signal: AbortSignal): Promise<void> {
    const remember = this.#remember;
    if (!((await remember.ready?.()) ?? true)) return;
    if (remember.read(MOVED_KEY) === '1') return;
    const ids = idsOf(remember.read(OLD_INDEX_KEY));
    let done = true;
    for (const id of ids) {
      const draft = oldDraftOf(remember.read(oldPresetKey(id)));
      if (!draft) continue;
      try {
        await this.#api.create(movedKey(id), draft, signal);
      } catch (error) {
        if (signal.aborted) throw error;
        // A preset the server will never take is left behind.
        if (refusalOf(error) === 'failed') done = false;
      }
    }
    if (!done || ids.length === 0) return;
    remember.write(MOVED_KEY, '1');
    remember.write(OLD_INDEX_KEY, '');
    for (const id of ids) remember.write(oldPresetKey(id), '');
  }
}
