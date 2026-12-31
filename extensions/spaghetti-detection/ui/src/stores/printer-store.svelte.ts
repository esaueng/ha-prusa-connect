// One printer as its Spaghetti tab shows it.
import type { Choices, Printer, SpaghettiService } from '../api';
import { keepReading } from './keep-reading';
import { Latest } from './latest.svelte';

/** How often the tab reads the printer again while somebody looks at it. */
const READ_MS = 5000;

export class PrinterStore {
  readonly #service: SpaghettiService;
  readonly #printer: string;
  readonly #latest: Latest<Printer>;
  /** What the person asked the pause to be, for the time it did not follow. */
  #asked = $state<boolean | undefined>(undefined);

  /** It reads until `signal` aborts. */
  constructor(service: SpaghettiService, printer: string, signal: AbortSignal) {
    this.#service = service;
    this.#printer = printer;
    this.#latest = new Latest(
      (until) => service.printer(printer, until),
      signal,
    );
    keepReading(() => void this.#latest.read(), READ_MS, signal);
  }

  get view(): Printer | undefined {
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

  /** When the server answered last, which is what an age is counted from. */
  get readAt(): number {
    return this.#latest.readAt;
  }

  /**
   * The person took the pause back and the module may still operate the
   * printer, through a grant this page did not write.
   */
  get stillPauses(): boolean {
    return this.#asked === false && this.view?.pauses === true;
  }

  /** Changes some of the choices and leaves the others as they are. */
  async choose(changed: Partial<Choices>): Promise<void> {
    const { view } = this;
    if (view === undefined) return;
    const { enabled, sensitivity } = view;
    await this.#latest.change(() =>
      this.#service.choose(this.#printer, { enabled, sensitivity, ...changed }),
    );
  }

  async dismiss(alert: string): Promise<void> {
    await this.#latest.change(() =>
      this.#service.dismiss(this.#printer, alert),
    );
  }

  async letPause(on: boolean): Promise<void> {
    this.#asked = undefined;
    const done = await this.#latest.change(async () => {
      await this.#service.letPause(this.#printer, on);

      return undefined;
    });
    if (done) this.#asked = on;
  }
}
