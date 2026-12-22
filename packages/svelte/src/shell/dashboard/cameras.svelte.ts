// The cameras a card shows, read once for the page.
//
// The library's camera store reads every camera the person may see. A player
// asks for a camera's pictures while it is on screen, so nothing here keeps a
// clock. A class, because every such card shares it (svelte-5.md).
//
// A card reads the list with `load` from `onMount`, so no effect fetches
// (svelte-data.md).
import type { Camera, Cameras } from '../../data';
import { t } from '../../i18n';
import type { CameraFeed } from '../camera-player';
import type { FleetViews, Option } from './fleet-views.svelte';

/** What the hub needs of the library's store. A test hands in a fake. */
export type CameraStore = Pick<
  Cameras,
  'items' | 'loaded' | 'loading' | 'error' | 'load' | 'of'
>;

export class CameraFrames {
  readonly #store: CameraStore;

  constructor(store: CameraStore) {
    this.#store = store;
  }

  /** Every camera the person may see. Read-only by design. */
  get items(): readonly Camera[] {
    return this.#store.items;
  }

  get loaded(): boolean {
    return this.#store.loaded;
  }

  get error(): unknown {
    return this.#store.error;
  }

  /** The camera of one printer, when it has one. */
  of(deviceId: string): Camera | undefined {
    return this.#store.items.find((camera) => camera.device_id === deviceId);
  }

  /** One camera by its name. */
  named(name: string): Camera | undefined {
    return this.#store.items.find((camera) => camera.name === name);
  }

  /** One camera as a player draws it. */
  feed(camera: Camera): CameraFeed {
    return this.#store.of(camera);
  }

  /** Reads the cameras, unless they were read or are being read. */
  load(): void {
    if (!this.#store.loaded && !this.#store.loading) void this.#store.load();
  }

  /** Every camera, named by the printer it watches when it watches one, for a form. */
  options(printers: FleetViews): Option[] {
    return this.#store.items
      .map((camera) => {
        const printer = printers.view(camera.device_id);

        return {
          value: camera.name,
          label:
            printer === undefined
              ? camera.name
              : t('dashboard.camera.option', {
                  printer: printer.name,
                  camera: camera.name,
                }),
        };
      })
      .sort((a, b) => a.label.localeCompare(b.label));
  }
}
