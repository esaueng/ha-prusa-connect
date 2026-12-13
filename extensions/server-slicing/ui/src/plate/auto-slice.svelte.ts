// Slices the plate on its own once it has stopped changing, while the person
// has asked for that. A small helper the workspace owns, so a class beside
// the flow it drives (svelte-5.md).
import type { PlateFlow } from './plate-flow.svelte';

/** How long the plate stays as it is before it is sliced on its own, in ms. */
export const AUTO_SLICE_MS = 1500;

/** The plate as auto-slicing reads it. */
export interface AutoSliceInput {
  readonly enabled: boolean;
  /** Names the plate, its presets and its storage, as `signatureOf` does. */
  readonly signature: string;
  /** Parts on the bed, presets, a slicer and a storage that takes a project. */
  readonly canSlice: boolean;
}

export class AutoSlice {
  #timer: ReturnType<typeof setTimeout> | undefined;
  /** The last plate sliced on its own, so a failed or canceled one is not tried again. */
  #tried: string | undefined;
  readonly #flow: PlateFlow;
  readonly #slice: () => void;
  readonly #delay: number;

  /** `slice` starts a slice of the plate as it is when it is called. */
  constructor(flow: PlateFlow, slice: () => void, delay = AUTO_SLICE_MS) {
    this.#flow = flow;
    this.#slice = slice;
    this.#delay = delay;
  }

  /**
   * Takes the plate as it is now. A plain slice of a plate that has changed
   * since is canceled. A slice for a print or the queue is left to its own
   * guard, which already stops it on a change. A plate that waited the delay
   * unchanged, is not sliced yet and was not tried is sliced.
   */
  update(input: AutoSliceInput): void {
    this.#stop();
    if (!input.enabled) return;
    const running = this.#flow.slicingFor;
    if (running !== undefined && running !== input.signature)
      void this.#flow.cancel();
    if (
      !input.canSlice ||
      this.#flow.busy ||
      this.#tried === input.signature ||
      this.#flow.slicedFor(input.signature) !== undefined
    )
      return;
    this.#timer = setTimeout(() => {
      this.#timer = undefined;
      this.#tried = input.signature;
      this.#slice();
    }, this.#delay);
  }

  dispose(): void {
    this.#stop();
  }

  #stop(): void {
    if (this.#timer !== undefined) clearTimeout(this.#timer);
    this.#timer = undefined;
  }
}
