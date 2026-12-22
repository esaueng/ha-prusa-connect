// Where the parts of a plate came from. The plate is saved as a project of its
// own, so without this nothing ties a slice to the model a person has in
// Storage.
import { parseFileRef } from '@prusa/connect-ui/slots';

import type { JobModel } from '../api';
import type { Part } from './part';

/** The most models a job names, as the server takes them. */
const MAX_MODELS = 64;

/**
 * The most bytes they take in the request. The server refuses a body over
 * 32 KiB, of which the settings of a job take less than half. A plate is
 * sliced whether or not every model fits in the list.
 */
const MAX_BYTES = 8 << 10;

const bytesOf = (model: JobModel): number =>
  new TextEncoder().encode(JSON.stringify(model)).length + 1;

/**
 * The files in Storage the parts were read from, each once, in their order.
 * The first ones are kept when there are more than a request takes.
 */
export const modelsOf = (
  parts: readonly Pick<Part, 'origin'>[],
): JobModel[] => {
  const models: JobModel[] = [];
  let left = MAX_BYTES;
  for (const origin of new Set(parts.map((part) => part.origin))) {
    const file = origin === undefined ? undefined : parseFileRef(origin);
    if (!file) continue;
    const model = { storage: file.storage, path: file.path };
    left -= bytesOf(model);
    if (left < 0 || models.length === MAX_MODELS) break;
    models.push(model);
  }

  return models;
};
