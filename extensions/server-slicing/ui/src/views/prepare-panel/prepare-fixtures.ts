// What the workspace's stories and tests draw instead of the server: a saved
// profile, a model in Storage, printers in the shape the fleet lists them, and
// an API that answers at once.
import type { Device } from '@prusa/connect-ui/domain';
import { BoxGeometry, Matrix4 } from 'three';

import type { Job, ProfileSettings, STLBed } from '../../api';
import {
  compatibleOf,
  OwnPresetServer,
  presetList,
  valuesOf,
} from '../../test/presets';
import { threeMF, WEDGE_MODEL, zip } from '../../test/zip';
import { makeSTL } from './model';
import type { PrepareApi, StoredModel } from './prepare-api';
import { ThreeMFArchive } from './three-mf-archive';

/** A remembered store that keeps nothing between tests. */
export { listing, memory } from '../../test/module-state';

export const bed = {
  min_x: 0,
  min_y: 0,
  max_x: 250,
  max_y: 220,
  height: 270,
} satisfies STLBed;

export const profileSettings: Record<string, ProfileSettings> = {
  'core-one-petg': {
    filament_type: 'PETG',
    layer_height_mm: 0.2,
    infill_percent: 15,
    walls: 2,
    supports: 'off',
    brim_width_mm: 0,
  },
};

/** A box 10 × 20 × 30 mm, saved as a plain STL. */
export const modelFile = (name = 'bracket.stl'): File => {
  const geometry = new BoxGeometry(10, 20, 30);
  const file = new File(
    [makeSTL([{ geometry, matrix: new Matrix4() }], false)],
    name,
  );
  geometry.dispose();
  return file;
};

export const loadFixture = async (
  name: string,
  fileName = name,
): Promise<File> => {
  const url = new URL(`./testdata/${name}`, import.meta.url);
  // eslint-disable-next-line no-restricted-globals -- The fixture is a bundled asset and calls no core API.
  const response = await fetch(url);
  if (!response.ok) throw new Error(`Could not load fixture ${name}`);
  return new File([await response.blob()], fileName);
};

export const assembledFile = (): Promise<File> => loadFixture('assembled.3mf');

// A 1 × 1 PNG, for a picture saved under a model's extension.
const PNG = Uint8Array.from(
  atob(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==',
  ),
  (char) => char.charCodeAt(0),
);

/** Files that each fail to open in a way of their own. */
export const failingFiles = {
  /** The Prusa volumes project with its one model part made a modifier. */
  modifierOnly: async (): Promise<File> => {
    const source = await loadFixture('prusa-volumes.3mf');
    const archive = new ThreeMFArchive(
      new Uint8Array(await source.arrayBuffer()),
    );
    const model = await archive.read('3D/3dmodel.model');
    const config = await archive.read('Metadata/Slic3r_PE_model.config');
    if (!model || !config) throw new Error('The fixture lost a part');
    const bytes = await zip([
      { name: '3D/3dmodel.model', data: model },
      {
        name: 'Metadata/Slic3r_PE_model.config',
        data: new TextDecoder()
          .decode(config)
          .replace('value="ModelPart"', 'value="ParameterModifier"'),
      },
    ]);
    return new File([Uint8Array.from(bytes)], 'modifier-only.3mf');
  },
  /** A ZIP archive that holds only a text file. */
  noModel: async (): Promise<File> =>
    new File(
      [Uint8Array.from(await zip([{ name: 'readme.txt', data: 'hello' }]))],
      'no-model.3mf',
    ),
  /** A good 3MF with its last 58 bytes cut off. */
  damaged: async (): Promise<File> => {
    const bytes = await zip(threeMF(WEDGE_MODEL));
    return new File([bytes.slice(0, -58)], 'corrupt-zip.3mf');
  },
  /** A binary STL header that counts no triangles. */
  zeroTriangles: (name = 'zero-triangles.stl'): File =>
    new File([new Uint8Array(84)], name),
  /** A binary STL of a 10 mm cube with its last 17 bytes cut off. */
  truncated: (): File => {
    const geometry = new BoxGeometry(10, 10, 10);
    const bytes = makeSTL([{ geometry, matrix: new Matrix4() }], false);
    geometry.dispose();
    return new File([bytes.slice(0, -17)], 'truncated.stl');
  },
  picture: (name: string): File => new File([PNG], name),
};

/** Nine files that fail, each for its own reason, then one that opens. */
export const failingBatch = async (): Promise<File[]> => [
  failingFiles.truncated(),
  failingFiles.zeroTriangles(),
  failingFiles.picture('png-as-stl.stl'),
  await failingFiles.damaged(),
  await failingFiles.noModel(),
  await failingFiles.modifierOnly(),
  await loadFixture('bad-index.3mf'),
  await loadFixture('cycle.3mf'),
  failingFiles.picture('png-as-step.step'),
  modelFile('tiny-box-10mm.stl'),
];

export const placedJob: Job = {
  id: 'placed-job',
  state: 'queued',
  progress: 0,
  source: { storage: 'local', path: 'bracket-placed.stl' },
  output: { storage: 'local' },
  by: 'slicer',
  selection: {},
  overwrite: false,
  created_at: '2026-11-24T12:00:00Z',
};

export const slicedJob: Job = {
  ...placedJob,
  state: 'done',
  progress: 100,
  result: {
    storage: 'local',
    path: 'sliced/3f9a01c2-bracket-placed-core-one-petg.gcode',
    size: 1024,
    format: 'gcode',
    slicer: '2.9.6',
    duration_ms: 2400,
    estimated_seconds: 12_300,
    objects: [],
    thumbnails: [],
  },
};

/** A storage with a folder of parts and two models beside it. */
export const storedModels = (path: string): StoredModel[] => {
  const file = (name: string, day: number): StoredModel => ({
    path: path === '' ? name : `${path}/${name}`,
    name,
    folder: false,
    size: 48_200,
    modified: `2026-11-${String(day)}T12:00:00Z`,
    thumbnailUrl: undefined,
  });
  if (path !== '') return [file('hinge.stl', 20)];
  return [
    { ...file('Brackets', 21), folder: true, size: 0 },
    file('clip.stl', 24),
    file('housing.step', 22),
  ];
};

export const testPrepare: PrepareApi = {
  destinations: () =>
    Promise.resolve([
      {
        name: 'local',
        label: 'Local files',
        takes: { project: true, stl: true },
      },
    ]),
  sources: () => Promise.resolve([{ name: 'local', label: 'Local files' }]),
  browse: (_storage, path) => Promise.resolve(storedModels(path)),
  read: () => Promise.resolve(modelFile()),
  save: (_storage, name) => Promise.resolve(name),
  submit: () => Promise.resolve(placedJob),
  presets: () => Promise.resolve(presetList),
  compatible: (printer) => Promise.resolve(compatibleOf(printer)),
  values: (selection) => Promise.resolve(valuesOf(selection)),
  // A test that saves presets hands the panel a server of its own.
  ownPresets: new OwnPresetServer(),
  job: () => Promise.resolve(slicedJob),
  cancel: () => Promise.resolve({ ...placedJob, state: 'canceled' }),
  download: () => Promise.resolve(new Blob(['G28\n'])),
  print: () => Promise.resolve(),
  checkQueue: () => Promise.resolve(undefined),
  enqueue: () => Promise.resolve({ waiting: 2 }),
};

const START_PRINT = 'core.command.start_print';

/** One printer as the fleet lists it, in the state `state` with PETG loaded. */
export const printer = (
  id: string,
  name: string,
  state: string,
  more: Partial<Device> = {},
): Device => ({
  actions: [],
  authorization_epoch: 1,
  capabilities: [START_PRINT],
  capability_epoch: 1,
  connected: true,
  driver: 'xbuddy',
  firmware: '6.4.0',
  id,
  issues: [],
  kind: 'printer',
  labels: {},
  tags: [],
  verbs: [START_PRINT],
  link: {
    counted: false,
    dropped_telemetry: 0,
    dropped_telemetry_per_minute: 0,
    measured_over_seconds: 60,
    refused_frames: 0,
    refused_frames_per_minute: 0,
  },
  model: 'CORE One',
  name,
  profile_matched: true,
  serial: `serial-${id}`,
  state: {
    '/state': state,
    '/tools/0/material_package_instance/package/material/abbreviation': 'PETG',
    '/tools/0/features/nozzle_diameter': 0.4,
    '/tools/0/features/nozzle_high_flow': true,
  },
  unit_uid: `unit-${id}`,
  vendor: 'Prusa',
  build_volume: { x_mm: 250, y_mm: 220, z_mm: 270 },
  ...more,
});

export const henry = printer('henry', 'Henry', 'IDLE');
export const charlie = printer('charlie', 'Charlie', 'PRINTING', {
  model: 'MK4S',
  build_volume: { x_mm: 250, y_mm: 210, z_mm: 220 },
  job: {
    device_job_id: '12',
    display_name: 'clip.bgcode',
    id: 'job-12',
    path: 'usb/clip.bgcode',
    progress: 63,
    running: true,
    state: 'PRINTING',
    time_remaining_ms: 3_600_000,
  },
});
export const xl = printer('xl', 'Xavier', 'IDLE', {
  model: 'XL',
  state: {
    '/state': 'IDLE',
    '/tools/0/features/nozzle_diameter': 0.4,
    '/tools/0/features/nozzle_high_flow': false,
  },
  build_volume: { x_mm: 360, y_mm: 360, z_mm: 360 },
});
