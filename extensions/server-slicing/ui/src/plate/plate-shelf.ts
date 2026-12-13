// Where the browser keeps the plate between visits: IndexedDB, one record a
// person and the meshes it names. The record is small and is written on every
// change. A mesh is written once, when it first joins the plate, and dropped
// when no record names it any more.
//
// IndexedDB and not the module's store on the server: a mesh is megabytes,
// and a module's store takes small values.
import type { KeptMesh, KeptPlate } from './kept-plate';
import { meshIdsOf } from './kept-plate';

/** What a shelf answers: the stored values, not yet checked. */
export interface ShelfContents {
  readonly plate: unknown;
  readonly meshes: ReadonlyMap<string, unknown>;
}

export interface PlateShelf {
  /** The plate kept for the person and its meshes, or undefined for none. */
  read(): Promise<ShelfContents | undefined>;
  /**
   * Writes the record, writes each mesh of `meshes` the shelf does not hold,
   * and drops each mesh the record does not name, in one transaction.
   * `meshes` holds every mesh the record names. Another tab may have dropped
   * one since this tab wrote it, so the shelf, not the tab, decides which
   * meshes are written.
   */
  write(plate: KeptPlate, meshes: ReadonlyMap<string, KeptMesh>): Promise<void>;
}

const PLATES = 'plates';
const MESHES = 'meshes';

const done = <T>(request: IDBRequest<T>): Promise<T> =>
  new Promise((resolve, reject) => {
    request.onsuccess = () => {
      resolve(request.result);
    };
    request.onerror = () => {
      reject(request.error ?? new Error('IndexedDB request failed'));
    };
  });

const finished = (transaction: IDBTransaction): Promise<void> =>
  new Promise((resolve, reject) => {
    transaction.oncomplete = () => {
      resolve();
    };
    const fail = (): void => {
      reject(transaction.error ?? new Error('IndexedDB transaction failed'));
    };
    transaction.onerror = fail;
    transaction.onabort = fail;
  });

const openDatabase = (name: string): Promise<IDBDatabase> => {
  if (typeof indexedDB === 'undefined')
    return Promise.reject(new Error('This browser has no IndexedDB'));
  const request = indexedDB.open(name, 1);
  request.onupgradeneeded = () => {
    const database = request.result;
    if (!database.objectStoreNames.contains(PLATES))
      database.createObjectStore(PLATES);
    if (!database.objectStoreNames.contains(MESHES))
      database.createObjectStore(MESHES);
  };
  return done(request);
};

/**
 * The shelf in the database `database`, for the person `owner`. A mesh is
 * stored under `[owner, id]`, so one range holds every mesh of a person.
 */
export const plateShelfIn = (database: string, owner: string): PlateShelf => {
  let opened: Promise<IDBDatabase> | undefined;
  const open = (): Promise<IDBDatabase> => {
    opened ??= openDatabase(database).then((db) => {
      // Another tab that opens a newer version closes this connection.
      db.onversionchange = () => {
        db.close();
        opened = undefined;
      };
      return db;
    });
    opened.catch(() => {
      opened = undefined;
    });
    return opened;
  };
  // Arrays sort after strings, so [owner, []] is above every [owner, id].
  const range = IDBKeyRange.bound([owner], [owner, []]);

  return {
    async read() {
      const db = await open();
      const transaction = db.transaction([PLATES, MESHES], 'readonly');
      const plate = done<unknown>(transaction.objectStore(PLATES).get(owner));
      const keys = done(transaction.objectStore(MESHES).getAllKeys(range));
      const values = done<unknown[]>(
        transaction.objectStore(MESHES).getAll(range),
      );
      const [record, meshKeys, meshValues] = await Promise.all([
        plate,
        keys,
        values,
      ]);
      await finished(transaction);
      if (record === undefined) return undefined;
      const meshes = new Map<string, unknown>();
      for (const [at, key] of meshKeys.entries())
        if (Array.isArray(key) && typeof key[1] === 'string')
          meshes.set(key[1], meshValues[at]);
      return { plate: record, meshes };
    },

    async write(plate, meshes) {
      const db = await open();
      const transaction = db.transaction([PLATES, MESHES], 'readwrite');
      const ended = finished(transaction);
      const store = transaction.objectStore(MESHES);
      const named = new Set(meshIdsOf(plate));
      const held = new Set<string>();
      for (const key of await done(store.getAllKeys(range))) {
        if (!Array.isArray(key) || typeof key[1] !== 'string') continue;
        if (named.has(key[1])) held.add(key[1]);
        else store.delete(key);
      }
      for (const [id, mesh] of meshes)
        if (named.has(id) && !held.has(id)) store.put(mesh, [owner, id]);
      transaction.objectStore(PLATES).put(plate, owner);
      await ended;
    },
  };
};
