// The folder of a storage the picker shows, and the models chosen in it. A
// class, because the picker and its rows read the same folder (svelte-5.md).
import { describeFault, type FaultText } from '@prusa/connect-ui/i18n';

import type {
  PrepareApi,
  StorageSource,
  StoredModel,
} from '../prepare-panel/prepare-api';

export class StoredModels {
  #sources = $state.raw<readonly StorageSource[]>();
  #storage = $state<string>();
  #path = $state('');
  #items = $state.raw<readonly StoredModel[]>();
  #fault = $state.raw<FaultText>();
  #chosen = $state.raw<readonly string[]>([]);
  #reading = new AbortController();
  readonly #api: Pick<PrepareApi, 'sources' | 'browse'>;

  constructor(api: Pick<PrepareApi, 'sources' | 'browse'>) {
    this.#api = api;
  }

  /** The storages to choose from, or undefined while they are read. */
  get sources(): readonly StorageSource[] | undefined {
    return this.#sources;
  }

  get storage(): string | undefined {
    return this.#storage;
  }

  /** The folder on show, from the root of the storage. */
  get path(): string {
    return this.#path;
  }

  /** What the folder holds, or undefined while it is read. */
  get items(): readonly StoredModel[] | undefined {
    return this.#items;
  }

  get fault(): FaultText | undefined {
    return this.#fault;
  }

  /** The paths of the models chosen, in the order they were. */
  get chosen(): readonly string[] {
    return this.#chosen;
  }

  /** Reads the storages, and the first one's root. */
  async start(): Promise<void> {
    const { signal } = this.#reading;
    try {
      const sources = await this.#api.sources(signal);
      if (signal.aborted) return;
      this.#sources = sources;
      if (sources[0]) await this.open(sources[0].name, '');
    } catch (error) {
      if (!signal.aborted) this.#fault = describeFault(error);
    }
  }

  /** Shows one folder. The models chosen stay with the folder left. */
  async open(storage: string, path: string): Promise<void> {
    this.#reading.abort();
    this.#reading = new AbortController();
    const { signal } = this.#reading;
    this.#storage = storage;
    this.#path = path;
    this.#items = undefined;
    this.#fault = undefined;
    this.#chosen = [];
    try {
      const items = await this.#api.browse(storage, path, signal);
      if (!signal.aborted) this.#items = items;
    } catch (error) {
      if (!signal.aborted) this.#fault = describeFault(error);
    }
  }

  toggle(path: string): void {
    this.#chosen = this.#chosen.includes(path)
      ? this.#chosen.filter((one) => one !== path)
      : [...this.#chosen, path];
  }

  dispose(): void {
    this.#reading.abort();
  }
}
