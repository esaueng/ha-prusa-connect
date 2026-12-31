// One answer of the server, as the stores of this module keep it: the newest
// one, whether any came, and what the last read and the last change threw.
export class Latest<T> {
  readonly #ask: (signal: AbortSignal) => Promise<T>;
  readonly #signal: AbortSignal;
  #value = $state.raw<T | undefined>(undefined);
  #fault = $state.raw<unknown>(undefined);
  #refused = $state.raw<unknown>(undefined);
  #changing = $state(false);
  #readAt = $state(0);
  #flight: Promise<void> | undefined;
  /** Bumped by every change, so a read that left before it is dropped. */
  #changes = 0;

  constructor(ask: (signal: AbortSignal) => Promise<T>, signal: AbortSignal) {
    this.#ask = ask;
    this.#signal = signal;
  }

  /** The newest answer, and undefined until one came. */
  get value(): T | undefined {
    return this.#value;
  }

  /** What the last read threw. The next read that answers clears it. */
  get fault(): unknown {
    return this.#fault;
  }

  /** What the last change threw. The next change clears it. */
  get refused(): unknown {
    return this.#refused;
  }

  /** A change is on its way, so the controls wait. */
  get changing(): boolean {
    return this.#changing;
  }

  /** When the newest answer came, in milliseconds, and 0 until one did. */
  get readAt(): number {
    return this.#readAt;
  }

  /** Reads the answer again. Two calls at once make one request. */
  read(): Promise<void> {
    this.#flight ??= this.#read().finally(() => {
      this.#flight = undefined;
    });

    return this.#flight;
  }

  /**
   * Runs a change and keeps what it answers. A change that answers nothing is
   * followed by a read. It says whether the change went through.
   */
  async change(call: () => Promise<T | undefined>): Promise<boolean> {
    if (this.#changing) return false;
    this.#changing = true;
    this.#refused = undefined;
    this.#changes += 1;

    try {
      const answer = await call();
      // A read that left before the change ended may answer the old state.
      this.#changes += 1;
      if (answer === undefined) await this.#read();
      else this.#keep(answer);

      return true;
    } catch (thrown) {
      if (!this.#signal.aborted) this.#refused = thrown;

      return false;
    } finally {
      this.#changing = false;
    }
  }

  async #read(): Promise<void> {
    const before = this.#changes;

    try {
      const answer = await this.#ask(this.#signal);
      if (before !== this.#changes) return;
      this.#keep(answer);
      this.#fault = undefined;
    } catch (thrown) {
      if (!this.#signal.aborted) this.#fault = thrown;
    }
  }

  /** An answer that says the same keeps the old object, so nothing is drawn again. */
  #keep(answer: T): void {
    this.#readAt = Date.now();
    if (JSON.stringify(answer) !== JSON.stringify(this.#value)) {
      this.#value = answer;
    }
  }
}
