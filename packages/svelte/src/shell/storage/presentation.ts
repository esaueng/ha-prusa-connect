// What the storage listing asks the server about the files it is drawing.
import { isPrintFile } from '../../domain';
import type { FolderCrumb } from '../../primitives';

/** The models a slicer opens. The server reads some, a module reads others. */
const MODEL_FILE = /\.(?:3mf|stl|obj|step|stp|amf)$/i;

/**
 * Whether the server may know what is inside a file of this name, and hold a
 * picture of it. A print file carries both. A model has them when a module
 * reads its type, and only the server knows which modules it runs.
 *
 * Every other file is left out, because each question opens the file there.
 */
export const isWorthAsking = (name: string): boolean =>
  isPrintFile(name) || MODEL_FILE.test(name);

/**
 * How many files are asked about at the same time.
 *
 * A page holds up to a hundred rows and the server opens each file to answer,
 * so asking about all of them at once puts a hundred requests on a Raspberry
 * Pi that is also feeding a printer. Four keeps the pictures arriving while
 * the reader looks at the top of the page.
 */
export const DESCRIBE_AT_ONCE = 4;

/**
 * How many models are asked about at the same time, beside the print files.
 *
 * A module reads a model, which can take many seconds, and the server runs two
 * such calls at once for one module (ADR-20261027-wvj rule 9). More would only
 * wait there, on connections the rest of the page needs.
 */
export const MODELS_AT_ONCE = 2;

/** What the fan-out needs of the storage store, and no more. */
export interface DescribeSource {
  describe(storage: string, path: string, signal?: AbortSignal): Promise<void>;
}

/**
 * Asks the server about each file in turn, a few at a time.
 *
 * The signal is the screen's. A reader who turns the page abandons the rest of
 * the batch rather than letting it finish into a listing that has moved on.
 *
 * A read that failed is left where it fell. The store already records a file
 * it could not read as one that said nothing, and a failure raised out of a
 * worker would end that worker, shrink the pool for the rest of the page and
 * reject the batch as a whole.
 */
export const describeInTurn = async (
  source: DescribeSource,
  storage: string,
  paths: readonly string[],
  signal: AbortSignal,
  atOnce = DESCRIBE_AT_ONCE,
): Promise<void> => {
  let next = 0;

  const worker = async (): Promise<void> => {
    while (next < paths.length) {
      if (signal.aborted) return;
      const path = paths[next];
      next += 1;
      if (path === undefined) return;

      try {
        await source.describe(storage, path, signal);
      } catch {
        // The next file is still worth asking about.
      }
    }
  };

  const workers = Math.min(atOnce, paths.length);

  await Promise.all(Array.from({ length: workers }, () => worker()));
};

/**
 * Asks the server about the files of one page. The models wait in a line of
 * their own, so a slow one holds up no print file.
 */
export const describePage = async (
  source: DescribeSource,
  storage: string,
  paths: readonly string[],
  signal: AbortSignal,
): Promise<void> => {
  const wanted = paths.filter(isWorthAsking);
  const prints = wanted.filter(isPrintFile);
  const models = wanted.filter((path) => !isPrintFile(path));

  await Promise.all([
    describeInTurn(source, storage, prints, signal),
    describeInTurn(source, storage, models, signal, MODELS_AT_ONCE),
  ]);
};

/**
 * The path split into the steps a reader walks back through, the storage's own
 * display name leading. An empty path is the storage root, which is the one
 * crumb every trail starts with.
 */
export const trailOf = (root: string, path: string): FolderCrumb[] => {
  const parts = path.split('/').filter((part) => part !== '');

  return [
    { label: root, path: '' },
    ...parts.map((part, index) => ({
      label: part,
      path: parts.slice(0, index + 1).join('/'),
    })),
  ];
};

/**
 * A name split where a rename leaves it alone: the extension of a file stays
 * and the reader edits the stem. A folder, and a name that only starts with a
 * dot, have no extension.
 */
export const splitName = (
  name: string,
  folder: boolean,
): { stem: string; extension: string } => {
  const dot = name.lastIndexOf('.');
  if (folder || dot <= 0) return { stem: name, extension: '' };

  return { stem: name.slice(0, dot), extension: name.slice(dot) };
};

/** The path of an entry's neighbour in the same folder, under another name. */
export const siblingPath = (path: string, name: string): string =>
  `${path.slice(0, path.lastIndexOf('/') + 1)}${name}`;
