// The presets the server offers: the printer presets, what fits each one,
// and the settings of a print and a filament preset. Each is read once and
// kept for the workspace, and a second request for the same one while it is
// in flight waits for that flight.
import { describeFault, type FaultText } from '@prusa/connect-ui/i18n';

import type {
  CompatiblePresets,
  PresetList,
  PresetSelection,
  PresetValues,
} from '../api';
import type { PrepareApi } from '../views/prepare-panel/prepare-api';

type Api = Pick<PrepareApi, 'presets' | 'compatible' | 'values'>;

/** A record without one key. */
const without = <T>(
  record: Readonly<Record<string, T>>,
  key: string,
): Record<string, T> =>
  Object.fromEntries(Object.entries(record).filter(([one]) => one !== key));

const valuesKey = (selection: PresetSelection): string =>
  JSON.stringify([selection.print, selection.filament]);

/**
 * One workspace's presets. The collections the server owns are replaced
 * whole when a request answers, so they are read-only by design.
 */
export class PresetStore {
  readonly #api: Api;
  #list = $state.raw<PresetList>();
  #compatible = $state.raw<Readonly<Record<string, CompatiblePresets>>>({});
  #values = $state.raw<Readonly<Record<string, PresetValues>>>({});
  #faults = $state.raw<Readonly<Record<string, FaultText>>>({});
  #loading = $state.raw<readonly string[]>([]);
  /** The requests in flight, by key. Nothing draws from them. */
  #flights: Readonly<Record<string, Promise<void>>> = {};

  constructor(api: Api) {
    this.#api = api;
  }

  /** The printer presets, undefined until they are read. */
  get list(): PresetList | undefined {
    return this.#list;
  }

  /** True while the printer presets are being read. */
  get listing(): boolean {
    return this.#loading.includes('list');
  }

  get listFault(): FaultText | undefined {
    return this.#faults.list;
  }

  compatibleFor(printer: string | undefined): CompatiblePresets | undefined {
    return printer === undefined ? undefined : this.#compatible[printer];
  }

  valuesFor(selection: PresetSelection | undefined): PresetValues | undefined {
    return selection === undefined
      ? undefined
      : this.#values[valuesKey(selection)];
  }

  /** True while what fits the printer, or the values, are being read. */
  loadingFor(printer: string | undefined): boolean {
    return printer !== undefined && this.#loading.includes(`fits ${printer}`);
  }

  /** Why what fits the printer or the values could not be read. */
  faultFor(
    printer: string | undefined,
    selection?: PresetSelection,
  ): FaultText | undefined {
    if (printer !== undefined) {
      const fault = this.#faults[`fits ${printer}`];
      if (fault) return fault;
    }
    return selection === undefined
      ? undefined
      : this.#faults[`values ${valuesKey(selection)}`];
  }

  /** Reads the printer presets, once. */
  load(signal: AbortSignal): Promise<void> {
    return this.#fly('list', signal, async () => {
      this.#list = await this.#api.presets(signal);
    });
  }

  /** Reads what fits a printer preset, once. */
  fits(printer: string, signal: AbortSignal): Promise<void> {
    if (this.#compatible[printer]) return Promise.resolve();
    return this.#fly(`fits ${printer}`, signal, async () => {
      const answer = await this.#api.compatible(printer, signal);
      this.#compatible = { ...this.#compatible, [printer]: answer };
    });
  }

  /** Reads the settings of a print and a filament preset, once. */
  values(selection: PresetSelection, signal: AbortSignal): Promise<void> {
    const key = valuesKey(selection);
    if (this.#values[key]) return Promise.resolve();
    return this.#fly(`values ${key}`, signal, async () => {
      const answer = await this.#api.values(selection, signal);
      this.#values = { ...this.#values, [key]: answer };
    });
  }

  #fly(
    key: string,
    signal: AbortSignal,
    request: () => Promise<void>,
  ): Promise<void> {
    const flying = this.#flights[key];
    if (flying) return flying;
    this.#loading = [...this.#loading, key];
    this.#faults = without(this.#faults, key);
    const flight = request()
      .catch((error: unknown) => {
        if (!signal.aborted)
          this.#faults = { ...this.#faults, [key]: describeFault(error) };
      })
      .finally(() => {
        this.#flights = without(this.#flights, key);
        this.#loading = this.#loading.filter((one) => one !== key);
      });
    this.#flights = { ...this.#flights, [key]: flight };
    return flight;
  }
}
