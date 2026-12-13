// The Preview's reader of a job's G-code: the file from the storage the job
// wrote it to, streamed into the worker.
import type { Job } from '../api';
import type { PreviewReader } from './preview.svelte';
import { readToolpath } from './read-toolpath';

/** Opens a file in a storage as a stream of its bytes. */
export type GcodeOpener = (
  storage: string,
  path: string,
  signal: AbortSignal,
) => Promise<ReadableStream<Uint8Array>>;

export const readerOn =
  (open: GcodeOpener): PreviewReader =>
  async (job: Job, signal, progress) => {
    const result = job.result;
    if (!result) throw new Error('The job wrote no G-code');
    const body = await open(result.storage, result.path, signal);
    return readToolpath({ body, size: result.size }, { signal, progress });
  };
