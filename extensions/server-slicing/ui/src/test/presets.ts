// The presets the stories and tests draw instead of the server's: a saved
// profile, three vendor printers, and the prints and filaments that fit
// them, in the shapes GET /presets, /presets/compatible and /presets/values
// answer.
import type {
  CompatiblePresets,
  PresetList,
  PresetSelection,
  PresetValues,
  PrinterPreset,
  ServerUserPreset,
  UserPresetDraft,
  UserPresetList,
} from '../api';
import type { PrepareApi } from '../views/prepare-panel/prepare-api';

export const CORE_ONE = 'vendor:Prusa CORE One HF0.4 nozzle';
export const MK4S = 'vendor:Original Prusa MK4S HF0.4 nozzle';
export const XL = 'vendor:Original Prusa XL Input Shaper 0.4 nozzle';
export const XL5 = 'vendor:Original Prusa XL 5T Input Shaper 0.4 nozzle';
export const SAVED = 'profile:core-one-petg';

const vendor = (
  id: string,
  model: string,
  bed: [number, number, number],
): PrinterPreset => ({
  id,
  name: id.slice('vendor:'.length),
  source: 'vendor',
  model,
  variant: id.includes('HF') ? 'HF0.4' : '0.4',
  nozzle_mm: 0.4,
  high_flow: id.includes('HF'),
  extruders: 1,
  nozzles_mm: [0.4],
  high_flows: [id.includes('HF')],
  bed: { min_x: 0, min_y: 0, max_x: bed[0], max_y: bed[1], height: bed[2] },
});

export const presetList: PresetList = {
  slicer: '2.9.6',
  vendor: { name: 'Prusa Research', version: '2.4.14' },
  printers: [
    {
      id: SAVED,
      name: 'core-one-petg',
      source: 'profile',
      nozzle_mm: 0.4,
      extruders: 1,
      nozzles_mm: [0.4],
      high_flows: [false],
      bed: { min_x: 0, min_y: 0, max_x: 250, max_y: 220, height: 270 },
    },
    vendor(CORE_ONE, 'COREONE', [250, 220, 270]),
    vendor(MK4S, 'MK4S', [250, 210, 220]),
    vendor(XL, 'XLIS', [360, 360, 360]),
    {
      ...vendor(XL5, 'XL5IS', [360, 360, 360]),
      extruders: 5,
      nozzles_mm: [0.4, 0.4, 0.4, 0.4, 0.4],
      high_flows: [false, false, false, false, false],
    },
  ],
};

const shortOf = (printer: string): string => {
  if (printer === MK4S) return 'MK4S';
  if (printer === XL) return 'XLIS';
  return 'COREONE';
};

/** What fits each printer: two prints and two filaments of its own. */
export const compatibleOf = (printer: string): CompatiblePresets => {
  if (printer === SAVED)
    return {
      printer,
      prints: [{ id: SAVED, name: 'core-one-petg', source: 'profile' }],
      filaments: [{ id: SAVED, name: 'core-one-petg', source: 'profile' }],
      default_print: SAVED,
      default_filament: SAVED,
    };
  const short = shortOf(printer);
  const speed = `vendor:0.20mm SPEED @${short}`;
  const quality = `vendor:0.15mm QUALITY @${short}`;
  return {
    printer,
    prints: [
      {
        id: speed,
        name: `0.20mm SPEED @${short}`,
        source: 'vendor',
        layer_height_mm: 0.2,
      },
      {
        id: quality,
        name: `0.15mm QUALITY @${short}`,
        source: 'vendor',
        layer_height_mm: 0.15,
      },
    ],
    filaments: [
      {
        id: `vendor:Prusament PLA @${short}`,
        name: `Prusament PLA @${short}`,
        alias: 'Prusament PLA',
        source: 'vendor',
        type: 'PLA',
      },
      {
        id: `vendor:Prusament PETG @${short}`,
        name: `Prusament PETG @${short}`,
        alias: 'Prusament PETG',
        source: 'vendor',
        type: 'PETG',
        not_with: [quality],
      },
    ],
    default_print: speed,
    default_filament: `vendor:Prusament PLA @${short}`,
  };
};

/** The settings of a print and a filament preset. */
export const valuesOf = (selection: PresetSelection): PresetValues => ({
  print: {
    layer_height: selection.print.includes('0.15') ? '0.15' : '0.2',
    fill_density: '15%',
    fill_pattern: 'gyroid',
    perimeters: '2',
    top_solid_layers: '5',
    perimeter_speed: '45',
    support_material: '0',
    support_material_auto: '1',
    support_material_buildplate_only: '0',
    brim_width: '0',
    brim_type: 'no_brim',
    seam_position: 'aligned',
  },
  filament: {
    temperature: selection.filament.includes('PETG') ? '240' : '215',
    first_layer_temperature: '220',
    bed_temperature: '60',
    fan_always_on: '1',
    filament_retract_length: 'nil',
  },
});

/** A refusal as the client throws it, with the module's code. */
export const refusalOf = (code: string, status: number): Error =>
  Object.assign(new Error(code), { code, status, retryable: false });

/**
 * The routes of a person's own presets, for one person, held in memory as
 * the module holds them: a create counts the presets in the same step, and a
 * create sent again under its key answers the preset it made.
 */
export class OwnPresetServer implements Required<PrepareApi['ownPresets']> {
  readonly presets: ServerUserPreset[] = [];
  /** The key of every create that made a preset, with its id and preset. */
  readonly keys = new Map<string, { id: string; draft: string }>();
  /** Every create that reached the server, by key. */
  readonly created: string[] = [];
  max = 32;
  /** Makes the next create, then answers it as a connection that dropped. */
  loseNextReply = false;
  /** Answers every request with this, while it is set. */
  failWith: Error | undefined;
  #next = 0;

  readonly list = (): Promise<UserPresetList> =>
    this.#answer(() => ({
      items: this.presets.map((one) => ({ ...one, values: { ...one.values } })),
      max: this.max,
    }));

  readonly create = (
    key: string,
    draft: UserPresetDraft,
  ): Promise<ServerUserPreset> =>
    this.#answer(() => {
      this.created.push(key);
      const text = JSON.stringify(draft);
      const earlier = this.keys.get(key);
      if (earlier) {
        if (earlier.draft !== text)
          throw refusalOf('server-slicing/IDEMPOTENCY_KEY_REUSED', 409);
        const made = this.presets.find((one) => one.id === earlier.id);
        if (made) return { ...made };
      }
      if (this.presets.length >= this.max)
        throw refusalOf('server-slicing/PRESETS_FULL', 409);
      this.#next += 1;
      const made: ServerUserPreset = {
        id: `p${String(this.#next)}`,
        kind: draft.kind,
        name: draft.name,
        base: draft.base,
        values: { ...draft.values },
      };
      this.presets.push(made);
      this.keys.set(key, { id: made.id, draft: text });
      if (this.loseNextReply) {
        this.loseNextReply = false;
        throw new TypeError('Failed to fetch');
      }
      return { ...made };
    });

  readonly update = (
    id: string,
    draft: UserPresetDraft,
  ): Promise<ServerUserPreset> =>
    this.#answer(() => {
      const at = this.presets.findIndex((one) => one.id === id);
      if (at < 0) throw refusalOf('server-slicing/PRESET_NOT_FOUND', 404);
      const written: ServerUserPreset = {
        id,
        kind: draft.kind,
        name: draft.name,
        base: draft.base,
        values: { ...draft.values },
      };
      this.presets[at] = written;
      return { ...written };
    });

  readonly remove = (id: string): Promise<void> =>
    this.#answer(() => {
      const at = this.presets.findIndex((one) => one.id === id);
      if (at < 0) throw refusalOf('server-slicing/PRESET_NOT_FOUND', 404);
      this.presets.splice(at, 1);
    });

  #answer<T>(work: () => T): Promise<T> {
    if (this.failWith) return Promise.reject(this.failWith);
    try {
      return Promise.resolve(work());
    } catch (error) {
      return Promise.reject(
        error instanceof Error ? error : new Error('failed'),
      );
    }
  }
}

const storyPresets = new OwnPresetServer();

/** The preset operations of the module's routes, answering the fixtures. */
export const presetOperations = {
  listPresets: () => Promise.resolve(presetList),
  listCompatiblePresets: (request: { query: { printer: string } }) =>
    Promise.resolve(compatibleOf(request.query.printer)),
  readPresetValues: (request: { query: PresetSelection }) =>
    Promise.resolve(valuesOf(request.query)),
  listUserPresets: () => storyPresets.list(),
  createUserPreset: (request: {
    header: { 'Idempotency-Key': string };
    body: UserPresetDraft;
  }) => storyPresets.create(request.header['Idempotency-Key'], request.body),
  updateUserPreset: (request: {
    path: { id: string };
    body: UserPresetDraft;
  }) => storyPresets.update(request.path.id, request.body),
  deleteUserPreset: (request: { path: { id: string } }) =>
    storyPresets.remove(request.path.id),
};

/** The routes of a person's own presets, for a test that reads none. */
export const noOwnPresets = {
  listUserPresets: () => Promise.reject(new Error('no own presets here')),
  createUserPreset: () => Promise.reject(new Error('no own presets here')),
  updateUserPreset: () => Promise.reject(new Error('no own presets here')),
  deleteUserPreset: () => Promise.reject(new Error('no own presets here')),
};
