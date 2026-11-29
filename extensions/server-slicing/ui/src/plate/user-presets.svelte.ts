// A person's own print and filament presets, which the server keeps for that
// person alone (ADR-20261129-qy3 rule 8). Each is a vendor or saved preset and
// the values changed over it, so a job never names one: it sends the base
// preset and the values as overrides.
//
// The page names each preset with an id of its own choosing, and a save is a
// put of that id. The server makes a preset it does not have and writes over
// one it has, so a save sent again after no answer is the same write. A save
// of the same preset reuses the id of the one that was not answered.
//
// The presets were once kept in the person's module store, one record each
// beside an index of their ids. The first time the page reads the presets,
// it puts each one found there on the server as `moved-<old id>`, create-only,
// so a move that arrives late leaves alone what the person changed since. A
// record is emptied only once the server says that id is there, or that the
// person deleted it. A refusal that may pass leaves the record for the next time the
// page opens; one that says the preset itself is not valid leaves it too, and
// the page offers to discard it. A plate that chose `user:<old id>` is
// written over to choose `user:moved-<old id>`, and an old choice read later
// is taken as that too. A plate that chose one the person deleted since takes
// the preset it was made from, and the page says so.
import { describeFault, type FaultText } from '@prusa/connect-ui/i18n';

import type { ServerUserPreset, UserPresetDraft } from '../api';
import type { Remembered } from '../remembered.svelte';
import type { SettingSection } from '../settings/types';
import type { PrepareApi } from '../views/prepare-panel/prepare-api';
import {
  checkedValues,
  USER_PREFIX,
  type UserPreset,
  type Values,
} from './presets';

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

/** The id a preset moved from the module store is kept under on the server. */
export const movedId = (id: string): string => `moved-${id}`;

/**
 * Why a change of the presets was not made, as a key under
 * `slicer.presets.refused`: the person keeps as many as there may be, the
 * name is empty or too long, the preset is larger than the server keeps, the
 * presets are still being read, the server did not take its settings, or the
 * server could not be reached or failed.
 */
export type PresetRefusal =
  'full' | 'name' | 'large' | 'reading' | 'invalid' | 'failed';

/** A preset of the module store the server will not take as it is. */
export interface UnmovedPreset {
  readonly id: string;
  readonly name: string;
  /** What the server said, in English. */
  readonly reason: string;
}

const DELETED = 'server-slicing/PRESET_DELETED';
const ALREADY_MOVED = 'server-slicing/PRESET_ALREADY_MOVED';

/** The codes that say the preset itself is not one the server takes. */
const NOT_VALID: Readonly<Record<string, PresetRefusal>> = {
  'server-slicing/PRESET_TOO_LARGE': 'large',
  'server-slicing/INVALID': 'invalid',
};

const refusalOf = (error: unknown): PresetRefusal => {
  const code = describeFault(error).code ?? '';
  if (code === 'server-slicing/PRESETS_FULL') return 'full';
  return NOT_VALID[code] ?? 'failed';
};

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
  problem: served.problem,
});

const nameOf = (name: string): string | undefined => {
  const trimmed = name.trim();
  return trimmed === '' || trimmed.length > MAX_NAME ? undefined : trimmed;
};

/**
 * A stored plate choice with each `user:<old id>` of a moved preset written
 * as `user:moved-<old id>` and each of a deleted one left out, so the plate
 * takes the preset it was made from, or undefined when it names neither.
 */
const movedChoice = (
  text: string | null,
  moved: readonly string[],
  gone: readonly string[],
): string | undefined => {
  if (!text) return undefined;
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return undefined;
  }
  if (typeof value !== 'object' || value === null || Array.isArray(value))
    return undefined;
  let changed = false;
  const out: Record<string, unknown> = {};
  for (const [key, field] of Object.entries(value)) {
    const old =
      typeof field === 'string' && field.startsWith(USER_PREFIX)
        ? field.slice(USER_PREFIX.length)
        : undefined;
    if (old !== undefined && moved.includes(old)) {
      out[key] = USER_PREFIX + movedId(old);
      changed = true;
    } else if (old !== undefined && gone.includes(old)) changed = true;
    else out[key] = field;
  }
  return changed ? JSON.stringify(out) : undefined;
};

/** A save sent under an id, and the preset it sent. */
interface Attempt {
  readonly id: string;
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
  #unmoved = $state.raw<readonly UnmovedPreset[]>([]);
  #dropped = $state(0);
  /** The last save the server did not answer, which a retry sends again. */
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

  /** The presets of the module store the server would not take. */
  get unmoved(): readonly UnmovedPreset[] {
    return this.#unmoved;
  }

  /**
   * How many stored plate choices named a preset the person deleted after
   * it was moved, and take the preset it was made from now.
   */
  get dropped(): number {
    return this.#dropped;
  }

  get(id: string): UserPreset | undefined {
    return this.#list.find((one) => one.id === id);
  }

  /**
   * A choice of the pickers, with `user:<old id>` of a preset moved from the
   * module store taken as `user:moved-<old id>`.
   */
  resolve(choice: string | undefined): string | undefined {
    if (!choice?.startsWith(USER_PREFIX)) return choice;
    const id = choice.slice(USER_PREFIX.length);
    return !this.get(id) && this.get(movedId(id))
      ? USER_PREFIX + movedId(id)
      : choice;
  }

  /**
   * Reads the presets, after moving any the module store holds to the
   * server. `choices` names the stored plate choices that may name a moved
   * preset.
   */
  async load(
    signal: AbortSignal,
    choices: readonly string[] = [],
  ): Promise<void> {
    try {
      await this.#move(signal, choices);
      await this.#refreshList(signal);
    } catch (error) {
      if (!signal.aborted) this.#fault = describeFault(error);
    }
  }

  async #refreshList(signal: AbortSignal): Promise<void> {
    const served = await this.#api.list(signal);
    this.#list = served.items.map(presetOf);
    this.#max = served.max;
    this.#loaded = true;
    this.#fault = undefined;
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
    // The same preset sent again after no answer is the same write.
    const id =
      this.#attempt?.draft === text ? this.#attempt.id : crypto.randomUUID();
    this.#attempt = { id, draft: text };
    try {
      const made = presetOf(await this.#api.put(id, draft, signal));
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

  async discardLegacy(
    id: string,
    signal: AbortSignal,
    choices: readonly string[],
  ): Promise<PresetRefusal | undefined> {
    const serverId = movedId(id);
    let kept = false;
    try {
      await this.#api.remove(serverId, signal, true);
    } catch (error) {
      if (describeFault(error).code !== ALREADY_MOVED) return refusalOf(error);
      try {
        await this.#refreshList(signal);
      } catch (refreshError) {
        return refusalOf(refreshError);
      }
      kept = this.get(serverId) !== undefined;
    }
    this.#unmoved = this.#unmoved.filter((one) => one.id !== id);
    if (!kept) this.#list = this.#list.filter((one) => one.id !== serverId);
    const remember = this.#remember;
    const moved = kept ? [id] : [];
    const gone = kept ? [] : [id, serverId];
    for (const name of choices) {
      if (movedChoice(remember.read(name), moved, gone) !== undefined)
        remember.update(
          name,
          (now) => movedChoice(now, moved, gone) ?? now ?? '',
        );
    }
    remember.write(oldPresetKey(id), '');
    remember.update(OLD_INDEX_KEY, (now) =>
      JSON.stringify(idsOf(now).filter((one) => one !== id)),
    );
    return undefined;
  }

  async #put(
    preset: UserPreset,
    signal: AbortSignal,
  ): Promise<PresetRefusal | undefined> {
    try {
      const written = presetOf(
        await this.#api.put(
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
   * Puts on the server each preset the module store holds, and empties each
   * record the server confirmed. The plate choices that named a moved
   * preset are written to name it as the server keeps it.
   */
  async #move(signal: AbortSignal, choices: readonly string[]): Promise<void> {
    const remember = this.#remember;
    if (!((await remember.ready?.()) ?? true)) return;
    if (remember.read(MOVED_KEY) === '1') return;
    const ids = idsOf(remember.read(OLD_INDEX_KEY));
    if (ids.length === 0) return;
    const moved: string[] = [];
    const gone: string[] = [];
    const left: string[] = [];
    const unmoved: UnmovedPreset[] = [];
    for (const id of ids) {
      const draft = oldDraftOf(remember.read(oldPresetKey(id)));
      if (!draft) continue;
      try {
        // Create-only, so a move that arrives late leaves alone what the
        // person changed since.
        await this.#api.put(movedId(id), draft, signal, true);
        moved.push(id);
      } catch (error) {
        if (signal.aborted) throw error;
        const fault = describeFault(error);
        if (fault.code === DELETED) {
          // Moved before, and deleted since.
          gone.push(id);
          continue;
        }
        left.push(id);
        if (fault.code !== undefined && fault.code in NOT_VALID)
          unmoved.push({
            id,
            name: draft.name,
            reason: fault.detail ?? fault.title,
          });
      }
    }
    this.#unmoved = unmoved;
    let dropped = 0;
    for (const name of choices) {
      const stored = remember.read(name);
      const next = movedChoice(stored, moved, gone);
      if (next === undefined) continue;
      if (movedChoice(stored, [], gone) !== undefined) dropped += 1;
      remember.update(
        name,
        (now) => movedChoice(now, moved, gone) ?? now ?? '',
      );
    }
    this.#dropped = dropped;
    for (const id of [...moved, ...gone]) remember.write(oldPresetKey(id), '');
    if (left.length > 0) {
      remember.write(OLD_INDEX_KEY, JSON.stringify(left));
      return;
    }
    remember.write(OLD_INDEX_KEY, '');
    remember.write(MOVED_KEY, '1');
  }
}
