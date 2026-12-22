import {
  landingPathOf,
  NoPrinterStorage,
  printFile,
  readDeviceStorages,
  thumbnailUrlOf,
} from '@prusa/connect-ui/data';
import { describeFault } from '@prusa/connect-ui/i18n';
import { parseFileRef, type ModuleHost } from '@prusa/connect-ui/slots';

import type {
  CompatiblePresets,
  EnqueueResult,
  Job,
  JobModel,
  PresetList,
  PresetSelection,
  PresetValues,
  ServerUserPreset,
  SlicerApi,
  UserPresetDraft,
  UserPresetList,
} from '../../api';
import type { PlateShelf } from '../../plate/plate-shelf';
import type { Values } from '../../plate/presets';
import type { QueueBlock } from '../../plate/printers';
import type { SendGuard } from '../../plate/sendable';
import { maxBytesOf, ModelLimitError } from './import-limits';

/** The folder of a storage the sliced plates go to. */
export const SLICED_FOLDER = 'Sliced';

/**
 * A fresh name for a file the plate is saved as, from the name of the file
 * it came from: `bracket-placed-<hex>.stl` for an STL a person saves, and
 * `Sliced/bracket-<hex>.3mf` for the project it is sliced as. The G-code is
 * written beside the project, so both stay out of the folder of the models.
 */
export const placedName = (
  fileName: string,
  kind: 'stl' | '3mf' = 'stl',
): string => {
  const clean = fileName
    .replace(/\.[^.]+$/u, '')
    .replace(/[^\p{L}\p{N}._-]/gu, '-');
  const stem = Array.from(clean).slice(0, 40).join('') || 'model';
  const suffix = Array.from(crypto.getRandomValues(new Uint8Array(6)), (byte) =>
    byte.toString(16).padStart(2, '0'),
  ).join('');
  return kind === 'stl'
    ? `${stem}-placed-${suffix}.stl`
    : `${SLICED_FOLDER}/${stem}-${suffix}.3mf`;
};

/** A storage whose files the person may open. */
export interface StorageSource {
  readonly name: string;
  readonly label: string;
}

/** A folder of a storage, or a model the plate can open. */
export interface StoredModel {
  readonly path: string;
  readonly name: string;
  readonly folder: boolean;
  readonly size: number;
  /** When it last changed, as an RFC 3339 string. */
  readonly modified: string;
  /** The picture the file carries, for a kind of file that may carry one. */
  readonly thumbnailUrl: string | undefined;
}

/** The file types the readers in mesh-import.ts take. */
const MODEL = /\.(?:stl|3mf|step|stp)$/iu;

export interface Destination {
  name: string;
  label: string;
  /**
   * What the storage takes: the project a plate is sliced as with the G-code
   * beside it, and the STL that Save STL writes.
   */
  takes: { project: boolean; stl: boolean };
}

/** One sliced plate to print, from the storage the job wrote it to. */
export interface PrintRequest {
  deviceId: string;
  storage: string;
  /** The G-code's path in that storage. */
  source: string;
  /** The file's name on the printer. */
  name: string;
}

/** The code a printer that refused the start is answered with. */
export const COMMAND_REFUSED = 'core.printer/COMMAND_REFUSED';

export interface PrepareApi {
  readonly destinations: (signal: AbortSignal) => Promise<Destination[]>;
  /** The storages a model can be opened from. */
  readonly sources: (signal: AbortSignal) => Promise<StorageSource[]>;
  /** The folders and the models of one folder, folders first, newest next. */
  readonly browse: (
    storage: string,
    path: string,
    signal: AbortSignal,
  ) => Promise<StoredModel[]>;
  readonly read: (ref: string, signal: AbortSignal) => Promise<File>;
  readonly save: (
    storage: string,
    name: string,
    body: Blob,
    signal: AbortSignal,
  ) => Promise<string>;
  readonly submit: (
    request: {
      storage: string;
      path: string;
      /** The files the project was put together from. */
      models: readonly JobModel[];
      presets: PresetSelection;
      overrides: Values;
    },
    signal: AbortSignal,
  ) => Promise<Job>;
  /** The printer presets of the installed slicer and the saved profiles. */
  readonly presets: (signal: AbortSignal) => Promise<PresetList>;
  /** The print and filament presets that fit one printer preset. */
  readonly compatible: (
    printer: string,
    signal: AbortSignal,
  ) => Promise<CompatiblePresets>;
  /** The settings of a print and a filament preset. */
  readonly values: (
    selection: PresetSelection,
    signal: AbortSignal,
  ) => Promise<PresetValues>;
  /**
   * The person's own presets, which only that person reads or changes. The
   * page names each one: a put of an id the person has no preset under makes
   * it, and of one the person has writes over it, so the same put sent again
   * is the same write.
   */
  readonly ownPresets: {
    readonly list: (signal: AbortSignal) => Promise<UserPresetList>;
    /**
     * With `createOnly`, a preset the person has under the id is answered as
     * it is and nothing is written.
     */
    readonly put: (
      id: string,
      draft: UserPresetDraft,
      signal: AbortSignal,
      createOnly?: boolean,
    ) => Promise<ServerUserPreset>;
    readonly remove: (
      id: string,
      signal: AbortSignal,
      legacy?: boolean,
    ) => Promise<void>;
  };
  /**
   * One job as it is now. With `follow` the answer waits, at most `wait`
   * seconds, until the job has moved past the revision `since`.
   */
  readonly job: (
    id: string,
    signal: AbortSignal,
    follow?: { readonly since: number; readonly wait: number },
  ) => Promise<Job>;
  /** Stops a job that waits or runs, and answers it as it is then. */
  readonly cancel: (id: string, signal: AbortSignal) => Promise<Job>;
  /** A file from a storage, such as the G-code a job wrote. */
  readonly download: (
    storage: string,
    path: string,
    signal: AbortSignal,
  ) => Promise<Blob>;
  /**
   * The same file as a stream, for the Preview to read while it arrives.
   * Without it the Preview reads the file through `download`.
   */
  readonly open?: (
    storage: string,
    path: string,
    signal: AbortSignal,
  ) => Promise<ReadableStream<Uint8Array>>;
  /**
   * Sends the G-code to an idle printer and starts it. A refusal throws.
   * `guard` runs after every wait, right before the next request, and throws
   * when the page closed or the plate may no longer be sent.
   */
  readonly print: (
    request: PrintRequest,
    signal: AbortSignal,
    guard: SendGuard,
  ) => Promise<void>;
  /** Why the caller cannot add to a printer's queue, if any. */
  readonly checkQueue: (
    device: string,
    signal: AbortSignal,
  ) => Promise<QueueBlock | undefined>;
  /** Checks access to a printer's queue again, then adds the job if the guard passes. */
  readonly enqueue: (
    job: string,
    device: string,
    signal: AbortSignal,
    guard: SendGuard,
  ) => Promise<EnqueueResult>;
  /**
   * Where the browser keeps the plate between visits, so a reload puts it
   * back. Without one the plate lasts as long as the page.
   */
  readonly plates?: PlateShelf;
  /**
   * Aborted once the person has signed out. A print goes on when its page is
   * left, and it must not go out as whoever signs in next.
   */
  readonly signedIn?: AbortSignal;
}

const PRINT_QUEUE = 'com.github.aux.prusa3d.simple-queue';

export const queueBlockOf = (
  code: string | undefined,
): QueueBlock | undefined => {
  switch (code) {
    case 'server-slicing/PRINT_QUEUE_NOT_APPROVED':
      return 'queueApproval';
    case 'server-slicing/PRINT_QUEUE_DENIED':
      return 'queueDenied';
    case 'server-slicing/PRINT_QUEUE_PRINTER_NOT_FOUND':
      return 'queuePrinterMissing';
    case 'server-slicing/PRINT_QUEUE_PRINTER_UNKNOWN':
      return 'queuePrinterUnknown';
    case 'server-slicing/PRINT_QUEUE_UNAVAILABLE':
      return 'queueUnavailable';
  }
  return undefined;
};

const readFile = async (response: Response, name: string): Promise<File> => {
  const reader = response.body?.getReader();
  if (!reader) throw new Error('The storage gave no file');

  let size = 0;
  const chunks: Uint8Array<ArrayBuffer>[] = [];
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) return new File(chunks, name);
      size += value.byteLength;
      if (size > maxBytesOf(name))
        throw new ModelLimitError('Model is over its size limit', 'fileSize');
      chunks.push(Uint8Array.from(value));
    }
  } finally {
    void reader.cancel().catch(() => undefined);
    reader.releaseLock();
  }
};

export const prepareOn = (
  client: ModuleHost['client'],
  api: Pick<
    SlicerApi,
    | 'submitJob'
    | 'readJob'
    | 'cancelJob'
    | 'checkPrintQueue'
    | 'enqueueJob'
    | 'listPresets'
    | 'listCompatiblePresets'
    | 'readPresetValues'
    | 'listUserPresets'
    | 'putUserPreset'
    | 'deleteUserPreset'
  >,
): PrepareApi => ({
  async destinations(signal) {
    const page = await client.listStorages({}, signal);
    // A storage with no list of extensions takes any file.
    const takes = (extensions: readonly string[], extension: string) =>
      extensions.length === 0 || extensions.includes(extension);
    return (page.items ?? []).flatMap((item) => {
      const extensions = item.allowed_extensions;
      // Slicing saves the project and writes the G-code beside it; Save STL
      // writes the STL alone.
      const project = takes(extensions, '.3mf') && takes(extensions, '.gcode');
      const stl = takes(extensions, '.stl');
      return item.browse && item.write && (project || stl)
        ? [
            {
              name: item.name,
              label: item.display_name,
              takes: { project, stl },
            },
          ]
        : [];
    });
  },
  async sources(signal) {
    const page = await client.listStorages({}, signal);
    return (page.items ?? []).flatMap((item) =>
      item.browse ? [{ name: item.name, label: item.display_name }] : [],
    );
  },
  async browse(storage, path, signal) {
    const page = await client.listStorageFiles(
      { path: { storage }, query: path === '' ? {} : { path } },
      signal,
    );
    return (page.items ?? [])
      .filter((item) => item.folder || MODEL.test(item.name))
      .map((item) => ({
        path: item.path,
        name: item.name,
        folder: item.folder,
        size: item.size,
        modified: item.modified,
        thumbnailUrl: /\.3mf$/iu.test(item.name)
          ? thumbnailUrlOf(client, storage, item.path)
          : undefined,
      }))
      .sort((a, b) =>
        a.folder || b.folder
          ? Number(b.folder) - Number(a.folder) || a.name.localeCompare(b.name)
          : b.modified.localeCompare(a.modified),
      );
  },
  async read(ref, signal) {
    const file = parseFileRef(ref);
    if (!file) throw new Error('Invalid storage file');
    const response = await client.downloadStorageObject(
      { path: { storage: file.storage }, query: { path: file.path } },
      signal,
    );
    return readFile(response, file.path.split('/').at(-1) ?? 'model.stl');
  },
  async save(storage, name, body, signal) {
    const result = await client.uploadStorageObject(
      { path: { storage }, query: { path: name }, body },
      signal,
    );
    return result.path;
  },
  submit({ storage, path, models, presets, overrides }, signal) {
    return api.submitJob(
      {
        body: {
          source: { storage, path },
          models: [...models],
          presets,
          overrides: { ...overrides },
          keep_placement: true,
          format: 'gcode',
          // The project has a fresh name each time the plate changes, so its
          // G-code is only ever this plate's.
          overwrite: true,
        },
      },
      signal,
    );
  },
  presets(signal) {
    return api.listPresets({}, signal);
  },
  compatible(printer, signal) {
    return api.listCompatiblePresets({ query: { printer } }, signal);
  },
  values(selection, signal) {
    return api.readPresetValues({ query: { ...selection } }, signal);
  },
  ownPresets: {
    list: (signal) => api.listUserPresets({}, signal),
    put: (id, draft, signal, createOnly = false) =>
      api.putUserPreset(
        {
          path: { id },
          ...(createOnly ? { query: { create: 'only' as const } } : {}),
          body: draft,
        },
        signal,
      ),
    remove: (id, signal, legacy = false) =>
      api.deleteUserPreset(
        {
          path: { id },
          ...(legacy ? { query: { discard: 'legacy' as const } } : {}),
        },
        signal,
      ),
  },
  job(id, signal, follow) {
    return api.readJob(
      { path: { id }, ...(follow ? { query: { ...follow } } : {}) },
      signal,
    );
  },
  cancel(id, signal) {
    return api.cancelJob({ path: { id } }, signal);
  },
  async download(storage, path, signal) {
    const response = await client.downloadStorageObject(
      { path: { storage }, query: { path } },
      signal,
    );
    return response.blob();
  },
  async open(storage, path, signal) {
    const response = await client.downloadStorageObject(
      { path: { storage }, query: { path } },
      signal,
    );
    if (!response.body) throw new Error('The storage gave no file');
    return response.body;
  },
  // The library's printStoredFile takes no guard, so its two steps are written
  // out here: the guard runs after the lookup, right before the print starts.
  async print({ deviceId, storage, source, name }, signal, guard) {
    guard();
    const page = await readDeviceStorages(client, deviceId, {
      refresh: true,
      signal,
    });
    const path = page.reported
      ? landingPathOf(page.items ?? [], name)
      : undefined;
    if (path === undefined) {
      guard();
      throw new NoPrinterStorage(deviceId, page.reported);
    }
    guard('final');
    const outcome = await printFile(client, {
      deviceId,
      path,
      source,
      storage,
    });
    if (!outcome.ok) {
      // describeFault reads a code and a message from a thrown value.
      throw Object.assign(new Error(outcome.machineReason ?? ''), {
        code: outcome.faultCode ?? COMMAND_REFUSED,
      });
    }
  },
  async checkQueue(device, signal) {
    try {
      await api.checkPrintQueue({ path: { device } }, signal);
      return undefined;
    } catch (error) {
      const block = queueBlockOf(describeFault(error).code);
      if (block !== 'queueUnavailable' || signal.aborted)
        return block ?? 'queueUnavailable';

      // The relay sees absence, a stopped process and a process that did not
      // answer alike. The caller's resource listing can identify a stopped queue.
      try {
        const { items } = await client.listResources(
          { query: { kind: 'sink' } },
          signal,
        );
        const installed = items?.find((item) => item.namespace === PRINT_QUEUE);
        if (!installed) return 'queueInstall';
        return installed.status.serving ? 'queueUnavailable' : 'queueOffline';
      } catch {
        return 'queueUnavailable';
      }
    }
  },
  async enqueue(id, device, signal, guard) {
    guard();
    await api.checkPrintQueue({ path: { device } }, signal);
    guard('final');
    // The entry is added whatever happens on the page from here, so the
    // request has no signal: a cut-short answer could hide an entry made.
    return api.enqueueJob({ path: { id }, body: { device_id: device } });
  },
});
