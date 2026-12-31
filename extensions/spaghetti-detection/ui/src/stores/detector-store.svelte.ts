// The model as the settings pane shows it.
import type { Detector, SpaghettiService } from '../api';
import { keepReading } from './keep-reading';
import { Latest } from './latest.svelte';

/** How often the pane reads the model again. A download is watched closely. */
const READ_MS = 2000;

export class DetectorStore {
  readonly #service: SpaghettiService;
  readonly #latest: Latest<Detector>;
  #mayConfigure = $state(false);

  /** It reads until `signal` aborts. */
  constructor(service: SpaghettiService, signal: AbortSignal) {
    this.#service = service;
    this.#latest = new Latest((until) => service.detector(until), signal);
    keepReading(() => void this.#latest.read(), READ_MS, signal);
    // A server that cannot answer leaves the buttons away. It still decides
    // every change.
    service.mayConfigure().then(
      (allowed) => {
        this.#mayConfigure = allowed;
      },
      () => undefined,
    );
  }

  get detector(): Detector | undefined {
    return this.#latest.value;
  }

  get fault(): unknown {
    return this.#latest.fault;
  }

  get refused(): unknown {
    return this.#latest.refused;
  }

  get changing(): boolean {
    return this.#latest.changing;
  }

  get mayConfigure(): boolean {
    return this.#mayConfigure;
  }

  async download(): Promise<void> {
    await this.#latest.change(() => this.#service.download());
  }

  async remove(): Promise<void> {
    await this.#latest.change(() => this.#service.remove());
  }
}
