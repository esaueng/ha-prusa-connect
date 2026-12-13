// Keeps the plate on a shelf as it changes and reads it back when the page
// opens again.
//
// A change is written once the plate has been still for a moment, so a drag
// writes once at its end. Writes run one after another, in the order they
// were asked for. A mesh is written with the first record that names it.
import type { BufferGeometry } from 'three';

import {
  type KeptMesh,
  keptMeshOf,
  keptPlateOf,
  type KeptPlate,
  meshIdsOf,
  partsOfKept,
  readKeptMesh,
  readKeptPlate,
} from './kept-plate';
import type { Part } from './part';
import type { PlateShelf } from './plate-shelf';

/** How long the plate stays still before it is written, in milliseconds. */
export const KEEP_DELAY_MS = 300;

/** A plate read back: its parts and the model the page was opened on. */
export interface ReopenedPlate {
  readonly parts: Part[];
  readonly source?: string;
}

export class PlateKeeper {
  readonly #shelf: PlateShelf;
  readonly #fault: (error: unknown) => void;
  readonly #delay: number;
  /** The id of each mesh, the same for as long as the page holds the mesh. */
  readonly #ids = new WeakMap<BufferGeometry, string>();
  /** The ids of the meshes the shelf holds. */
  readonly #stored = new Set<string>();
  /** The meshes of the waiting record, by id. */
  #meshes = new Map<string, BufferGeometry>();
  #waiting: KeptPlate | undefined;
  #timer: ReturnType<typeof setTimeout> | undefined;
  #chain: Promise<void> = Promise.resolve();
  #failed = false;
  readonly #session = Math.random().toString(36).slice(2, 10);
  #next = 0;

  /** `fault` hears of the first write that fails, once. */
  constructor(
    shelf: PlateShelf,
    fault: (error: unknown) => void,
    delay = KEEP_DELAY_MS,
  ) {
    this.#shelf = shelf;
    this.#fault = fault;
    this.#delay = delay;
  }

  /** The plate the shelf holds, or undefined for none or one that cannot be read. */
  async reopen(): Promise<ReopenedPlate | undefined> {
    let contents;
    try {
      contents = await this.#shelf.read();
    } catch {
      return undefined;
    }
    const plate = readKeptPlate(contents?.plate);
    if (!plate || !contents) return undefined;
    const meshes = new Map<string, KeptMesh>();
    for (const id of meshIdsOf(plate)) {
      const mesh = readKeptMesh(contents.meshes.get(id));
      if (!mesh) return undefined;
      meshes.set(id, mesh);
    }
    const read = partsOfKept(plate, meshes);
    if (!read) return undefined;
    for (const [geometry, id] of read.ids) {
      this.#ids.set(geometry, id);
      this.#stored.add(id);
    }
    return {
      parts: read.parts,
      ...(plate.source === undefined ? {} : { source: plate.source }),
    };
  }

  /** Writes the plate once it has been still for the delay. */
  keep(parts: readonly Part[], source?: string): void {
    const meshes = new Map<string, BufferGeometry>();
    this.#waiting = keptPlateOf(
      parts,
      (geometry) => {
        let id = this.#ids.get(geometry);
        if (id === undefined) {
          id = `${this.#session}-${String(this.#next++)}`;
          this.#ids.set(geometry, id);
        }
        meshes.set(id, geometry);
        return id;
      },
      source,
    );
    this.#meshes = meshes;
    if (this.#timer !== undefined) clearTimeout(this.#timer);
    this.#timer = setTimeout(() => {
      void this.flush();
    }, this.#delay);
  }

  /** Writes the waiting record now. Resolves once every write asked for is done. */
  flush(): Promise<void> {
    if (this.#timer !== undefined) clearTimeout(this.#timer);
    this.#timer = undefined;
    const plate = this.#waiting;
    const meshes = this.#meshes;
    this.#waiting = undefined;
    this.#meshes = new Map();
    if (plate) this.#chain = this.#chain.then(() => this.#write(plate, meshes));
    return this.#chain;
  }

  async #write(
    plate: KeptPlate,
    meshes: ReadonlyMap<string, BufferGeometry>,
  ): Promise<void> {
    const added = new Map<string, KeptMesh>();
    for (const [id, geometry] of meshes)
      if (!this.#stored.has(id)) added.set(id, keptMeshOf(geometry));
    try {
      await this.#shelf.write(plate, added);
    } catch (error) {
      if (!this.#failed) this.#fault(error);
      this.#failed = true;
      return;
    }
    // The shelf dropped every mesh the record does not name.
    this.#stored.clear();
    for (const id of meshes.keys()) this.#stored.add(id);
  }
}
