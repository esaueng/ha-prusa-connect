// The standing alerts of the fleet. Every printer card draws a line of this
// module, and all of them read this one store.
import type { SpaghettiService, StandingAlert } from '../api';
import { keepReading } from './keep-reading';
import { Latest } from './latest.svelte';

/** How often the alerts are read again while a card is on the page. */
const READ_MS = 15_000;

export class FleetAlerts {
  readonly #latest: Latest<readonly StandingAlert[]>;
  readonly #ended: AbortSignal;
  /** How many cards are drawn. */
  #cards = 0;
  #reading: AbortController | undefined;

  constructor(service: SpaghettiService, ended: AbortSignal) {
    this.#ended = ended;
    this.#latest = new Latest((signal) => service.standing(signal), ended);
  }

  /** The standing alert of one printer. */
  of(printer: string): StandingAlert | undefined {
    return this.#latest.value?.find((alert) => alert.printer === printer);
  }

  /** Reads the alerts until the returned function is called. */
  watch(): () => void {
    this.#cards += 1;
    if (this.#cards === 1) {
      this.#reading = new AbortController();
      keepReading(
        () => void this.#latest.read(),
        READ_MS,
        AbortSignal.any([this.#reading.signal, this.#ended]),
      );
    }

    return () => {
      this.#cards -= 1;
      if (this.#cards === 0) this.#reading?.abort();
    };
  }
}

let held: FleetAlerts | undefined;

/** Called once by the module's setup function, with the host's signal. */
export const holdAlerts = (alerts: FleetAlerts, signal: AbortSignal): void => {
  if (signal.aborted) return;
  held = alerts;
  signal.addEventListener(
    'abort',
    () => {
      if (held === alerts) held = undefined;
    },
    { once: true },
  );
};

/** The alerts the cards read. */
export const heldAlerts = (): FleetAlerts => {
  if (!held) {
    throw new Error(
      'the spaghetti detection module drew a card before its setup ran',
    );
  }

  return held;
};
