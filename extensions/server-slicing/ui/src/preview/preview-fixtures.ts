// Previews of the sliced fixtures, for the stories and the tests: a job that
// wrote one of the files under testdata/, and readers that read it through
// the real worker, never finish, or fail.
import type { Job } from '../api';
import { fixtureBytes, type FixtureName, fixtureSource } from './fixtures';
import { type PreviewReader, PreviewStore } from './preview.svelte';
import { readToolpath } from './read-toolpath';

/** A finished job that wrote `name`, of `size` bytes. */
export const fixtureJob = (
  name: FixtureName,
  size = 0,
  id: string = name,
): Job => ({
  id,
  state: 'done',
  progress: 100,
  source: { storage: 'local', path: 'plate-placed.stl' },
  output: { storage: 'local' },
  by: 'slicer',
  selection: {},
  overwrite: false,
  created_at: '2026-11-28T12:00:00Z',
  result: {
    storage: 'local',
    path: `sliced/${name}`,
    size,
    format: name.endsWith('.bgcode') ? 'bgcode' : 'gcode',
    slicer: '2.9.6',
    duration_ms: 2400,
    objects: [],
    thumbnails: [],
  },
});

/** Reads the fixture a job names, through the worker. */
export const fixtureReader: PreviewReader = async (job, signal, progress) => {
  const name = job.result?.path.split('/').at(-1) ?? '';
  // fixtureJob names the file after a fixture, so the name is one of them.
  const source = await fixtureSource(name as FixtureName);
  return readToolpath(source, { signal, progress });
};

/** Reads a third of the file, then waits for ever. */
export const stalledReader: PreviewReader = (job, signal, progress) => {
  progress(Math.round((job.result?.size ?? 0) / 3));
  return new Promise((_, reject) => {
    signal.addEventListener('abort', () => {
      reject(new DOMException('Stopped', 'AbortError'));
    });
  });
};

export const failingReader: PreviewReader = () =>
  Promise.reject(
    Object.assign(new Error('The storage refused the file'), {
      code: 'core.storage/NOT_FOUND',
    }),
  );

/**
 * A preview of a fixture, opened at once. `setup` runs once it is read, to
 * move the sliders or change the scheme.
 */
export const previewOf = (
  name: FixtureName,
  setup?: (preview: PreviewStore) => void,
  reader: PreviewReader = fixtureReader,
): PreviewStore => {
  const preview = new PreviewStore(reader);
  void fixtureBytes(name).then(async (bytes) => {
    await preview.open(fixtureJob(name, bytes.byteLength));
    setup?.(preview);
  });
  return preview;
};

/** A preview whose read was stopped partway. */
export const stoppedPreview = (): PreviewStore => {
  const preview = new PreviewStore(stalledReader);
  void preview.open(fixtureJob('tee-supports.bgcode', 88_763));
  preview.cancel();
  return preview;
};
