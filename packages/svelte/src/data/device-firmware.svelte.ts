// Which official firmware build a printer would be updated to, and the update
// itself, as one action the person confirms.
import type { PrusaConnect } from '@prusa/connect';

import { type DataFault, faultOf } from './fault';

/** This is what the store needs of the SDK, and no more. */
export type DeviceFirmwareClient = Pick<
  PrusaConnect,
  'getDeviceFirmware' | 'updateDeviceFirmware'
>;

/** The offer, as the server answers it. */
export type FirmwareOffer = Awaited<
  ReturnType<DeviceFirmwareClient['getDeviceFirmware']>
>;

/** An update the printer has been sent, as the server answers it. */
export type FirmwareUpdateResult = Awaited<
  ReturnType<DeviceFirmwareClient['updateDeviceFirmware']>
>;

/**
 * One printer's firmware offer, a class because the page shares it
 * (svelte-5.md).
 *
 * The offer is read once when the card mounts, and again after an update or
 * when the person asks. An update sends back the version and the SHA-256 the
 * card showed, so the server installs exactly what the person confirmed.
 */
export class DeviceFirmware {
  readonly #client: DeviceFirmwareClient;
  readonly #deviceId: string;

  #offer = $state.raw<FirmwareOffer | undefined>(undefined);
  #result = $state.raw<FirmwareUpdateResult | undefined>(undefined);
  #error = $state.raw<DataFault | undefined>(undefined);
  #checking = $state(false);
  #updating = $state(false);
  // Moves on every read, so an answer that arrives after a newer one is dropped.
  #generation = 0;
  // Ends the update request when the card goes away (cancel).
  #abort: AbortController | undefined;

  constructor(client: DeviceFirmwareClient, deviceId: string) {
    this.#client = client;
    this.#deviceId = deviceId;
  }

  /** The printer this store is about. Read-only by design. */
  get deviceId(): string {
    return this.#deviceId;
  }

  /** The last offer the server answered. */
  get offer(): FirmwareOffer | undefined {
    return this.#offer;
  }

  /** The last update the printer was sent, until the offer is read again. */
  get result(): FirmwareUpdateResult | undefined {
    return this.#result;
  }

  /** The last error, kept by its code. */
  get error(): DataFault | undefined {
    return this.#error;
  }

  /** Whether the offer is being read. */
  get checking(): boolean {
    return this.#checking;
  }

  /** Whether an update is on its way: download, check, transfer and flash. */
  get updating(): boolean {
    return this.#updating;
  }

  /** Reads the offer. */
  async check(): Promise<void> {
    const generation = ++this.#generation;
    this.#checking = true;
    try {
      const offer = await this.#client.getDeviceFirmware({
        path: { device_id: this.#deviceId },
      });
      if (generation !== this.#generation) return;
      this.#offer = offer;
      this.#error = undefined;
    } catch (thrown) {
      if (generation !== this.#generation) return;
      this.#error = faultOf(thrown);
    } finally {
      if (generation === this.#generation) this.#checking = false;
    }
  }

  /**
   * Installs the build the offer names. It is refused unless the offer names
   * an available build, and a second press while one runs does nothing.
   */
  async update(): Promise<boolean> {
    const latest = this.#offer?.latest;
    if (
      this.#updating ||
      this.#offer?.status !== 'available' ||
      latest === undefined
    ) {
      return false;
    }

    const abort = new AbortController();
    this.#abort = abort;
    this.#updating = true;
    this.#result = undefined;
    try {
      this.#result = await this.#client.updateDeviceFirmware(
        {
          path: { device_id: this.#deviceId },
          body: { version: latest.version, sha256: latest.sha256 },
        },
        abort.signal,
      );
      this.#error = undefined;

      return this.#result.flash.ok;
    } catch (thrown) {
      if (!abort.signal.aborted) this.#error = faultOf(thrown);

      return false;
    } finally {
      if (this.#abort === abort) this.#abort = undefined;
      this.#updating = false;
    }
  }

  /**
   * Ends an update that is on its way, for a card that goes away. The server
   * finishes the transfer and does not flash, because the person is no longer
   * there to see the printer restart (ADR-20261213-tre rule 9).
   */
  cancel(): void {
    this.#abort?.abort();
  }
}
