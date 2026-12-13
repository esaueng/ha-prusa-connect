// The plate kept in the browser between visits: the record it is written as,
// the IndexedDB shelf it is written to, and the keeper that writes it as the
// plate changes and reads it back.
import { BoxGeometry, type BufferGeometry } from 'three';
import { describe, expect, it, vi } from 'vitest';

import { bed } from '../views/prepare-panel/prepare-fixtures';
import { objectsPlate, paintedPlate } from '../test/plates';
import {
  type KeptMesh,
  keptMeshOf,
  keptPlateOf,
  type KeptPlate,
  partsOfKept,
  readKeptMesh,
  readKeptPlate,
} from './kept-plate';
import type { Part } from './part';
import { PlateKeeper } from './plate-keeper';
import { type PlateShelf, plateShelfIn } from './plate-shelf';
import { Plate } from './plate.svelte';

/** A database of its own for each test, so no test reads another's plate. */
const database = (): string => `kept-plate-test-${crypto.randomUUID()}`;

/** The record and the meshes as IndexedDB would hand them back: cloned. */
const roundTrip = (parts: readonly Part[]): Part[] => {
  const ids = new Map<BufferGeometry, string>();
  const meshes = new Map<string, KeptMesh>();
  const plate = keptPlateOf(parts, (geometry) => {
    let id = ids.get(geometry);
    if (id === undefined) {
      id = `mesh-${String(ids.size)}`;
      ids.set(geometry, id);
      meshes.set(id, keptMeshOf(geometry));
    }
    return id;
  });
  const read = readKeptPlate(structuredClone(plate));
  if (!read) throw new Error('the record was refused');
  const cloned = new Map<string, KeptMesh>();
  for (const [id, mesh] of meshes) {
    const one = readKeptMesh(structuredClone(mesh));
    if (!one) throw new Error(`mesh ${id} was refused`);
    cloned.set(id, one);
  }
  const built = partsOfKept(read, cloned);
  if (!built) throw new Error('the parts were not built');
  return built.parts;
};

/** What a part is, apart from the objects that hold it. */
const shapeOf = (part: Part) => ({
  id: part.id,
  name: part.name,
  rotation: [...part.rotation.elements],
  local: [...part.local.elements],
  size: part.size,
  x: part.x,
  y: part.y,
  z: part.z,
  scales: part.scales,
  settings: part.settings,
  solids: part.solids,
  order: part.order,
  supports: [...(part.paint?.supports ?? [])],
  seam: [...(part.paint?.seam ?? [])],
  positions: [...part.geometry.getAttribute('position').array],
  modifiers: part.modifiers.map((modifier) => ({
    id: modifier.id,
    name: modifier.name,
    type: modifier.type,
    shape: modifier.shape,
    matrix: [...modifier.matrix.elements],
    settings: modifier.settings,
    positions: [...modifier.geometry.getAttribute('position').array],
  })),
});

describe('the record a plate is kept as', () => {
  it('puts back every part as it was left: place, turn, scale, settings, modifiers and painting', () => {
    const plate = paintedPlate();
    const [bracket] = plate.parts;
    if (!bracket) throw new Error('no bracket');
    plate.press(bracket.id, false);
    plate.place(bracket.id, { x: 70, y: 50, z: 4 });
    plate.turn('z', 30);
    plate.stretch(bracket.id, [150, 100, 80]);
    const before = plate.parts.map(shapeOf);
    expect(before[0]?.supports.length).toBeGreaterThan(0);
    expect(before[0]?.modifiers).toHaveLength(1);

    const reopened = new Plate(() => bed);
    expect(reopened.reopen(roundTrip(plate.parts))).toBe(true);
    expect(reopened.parts.map(shapeOf)).toEqual(before);
    // Putting the plate back is not a step to undo.
    expect(reopened.canUndo).toBe(false);
  });

  it('gives a part or a modifier added afterwards an id no kept one has', () => {
    const plate = objectsPlate('none');
    const reopened = new Plate(() => bed);
    reopened.reopen(roundTrip(plate.parts));
    reopened.add(
      {
        parts: [{ geometry: new BoxGeometry(5, 5, 5).toNonIndexed() }],
        preservePlacement: false,
      },
      'nut.stl',
    );
    const [first] = reopened.parts;
    if (!first) throw new Error('no part');
    reopened.addModifier(first.id, 'ParameterModifier', 'box');
    const ids = reopened.parts.flatMap((part) => [
      part.id,
      ...part.modifiers.map((one) => one.id),
    ]);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it('puts nothing back on a plate that already has parts', () => {
    const plate = objectsPlate('none');
    const busy = objectsPlate('none');
    const count = busy.parts.length;
    expect(busy.reopen(roundTrip(plate.parts))).toBe(false);
    expect(busy.parts).toHaveLength(count);
  });

  it('refuses a record of another version, with an id twice, or with a mesh out of range', () => {
    const plate = objectsPlate('none');
    const record = keptPlateOf(plate.parts, () => 'mesh');
    expect(readKeptPlate(structuredClone(record))).toBeDefined();
    expect(readKeptPlate({ ...record, version: 2 })).toBeUndefined();
    const [first] = record.parts;
    if (!first) throw new Error('no part');
    expect(readKeptPlate({ ...record, parts: [first, first] })).toBeUndefined();
    expect(
      readKeptPlate({ ...record, parts: [{ ...first, x: Number.NaN }] }),
    ).toBeUndefined();

    const mesh = keptMeshOf(new BoxGeometry(1, 1, 1));
    expect(readKeptMesh(mesh)).toBeDefined();
    expect(
      readKeptMesh({ ...mesh, index: new Uint16Array([0, 1, 999]) }),
    ).toBeUndefined();
    expect(readKeptMesh({ attributes: {} })).toBeUndefined();
  });

  it('builds no parts when a mesh the record names is missing', () => {
    const plate = objectsPlate('none');
    const record = keptPlateOf(plate.parts, (geometry) => geometry.uuid);
    expect(partsOfKept(record, new Map())).toBeUndefined();
  });
});

describe('the shelf and the keeper', () => {
  it('reads back the plate it kept, and writes each mesh once', async () => {
    const shelf = plateShelfIn(database(), 'user:alice');
    // Every put of a mesh, which the meshes store keys by an array.
    const put = vi.spyOn(IDBObjectStore.prototype, 'put');
    const meshPuts = () =>
      put.mock.calls.filter(([, key]) => Array.isArray(key)).length;
    const fault = vi.fn();
    const keeper = new PlateKeeper(shelf, fault, 0);
    const plate = objectsPlate('none');
    keeper.keep(plate.parts, 'local:parts/bracket.stl');
    await keeper.flush();
    const meshes = meshPuts();
    expect(meshes).toBeGreaterThan(0);

    const [first] = plate.parts;
    if (!first) throw new Error('no part');
    plate.place(first.id, { x: 90, y: 60, z: 0 });
    keeper.keep(plate.parts, 'local:parts/bracket.stl');
    await keeper.flush();
    // A move writes the record and no mesh.
    expect(meshPuts()).toBe(meshes);
    put.mockRestore();

    const again = await new PlateKeeper(shelf, fault).reopen();
    expect(again?.source).toBe('local:parts/bracket.stl');
    expect(again?.parts.map(shapeOf)).toEqual(plate.parts.map(shapeOf));
    expect(fault).not.toHaveBeenCalled();
  });

  it('drops the meshes of the parts taken off the plate', async () => {
    const name = database();
    const shelf = plateShelfIn(name, 'user:alice');
    const keeper = new PlateKeeper(shelf, vi.fn(), 0);
    const plate = objectsPlate('none');
    keeper.keep(plate.parts);
    await keeper.flush();
    const held = (await shelf.read())?.meshes.size ?? 0;

    plate.selectAll();
    plate.remove();
    keeper.keep(plate.parts);
    await keeper.flush();
    const read = await shelf.read();
    expect(held).toBeGreaterThan(0);
    expect(read?.meshes.size).toBe(0);
    expect(readKeptPlate(read?.plate)?.parts).toEqual([]);
  });

  it('keeps one plate a person, so another person reads none', async () => {
    const name = database();
    const keeper = new PlateKeeper(
      plateShelfIn(name, 'user:alice'),
      vi.fn(),
      0,
    );
    keeper.keep(objectsPlate('none').parts);
    await keeper.flush();
    const bob = new PlateKeeper(plateShelfIn(name, 'user:bob'), vi.fn());
    expect(await bob.reopen()).toBeUndefined();
  });

  it('writes the last plate asked for once the plate is still', async () => {
    const shelf = plateShelfIn(database(), 'user:alice');
    const write = vi.spyOn(shelf, 'write');
    const keeper = new PlateKeeper(shelf, vi.fn(), 20);
    const plate = objectsPlate('none');
    const [first] = plate.parts;
    if (!first) throw new Error('no part');
    for (const x of [40, 50, 60]) {
      plate.place(first.id, { x, y: 60, z: 0 });
      keeper.keep(plate.parts);
    }
    await vi.waitFor(() => {
      expect(write).toHaveBeenCalledTimes(1);
    });
    await keeper.flush();
    const plateWritten: KeptPlate | undefined = write.mock.calls[0]?.[0];
    expect(plateWritten?.parts[0]?.x).toBe(60);
  });

  it('says once that the plate could not be kept, and rejects a read of a broken shelf', async () => {
    const broken: PlateShelf = {
      read: () => Promise.reject(new Error('no IndexedDB')),
      write: () => Promise.reject(new Error('no IndexedDB')),
    };
    const fault = vi.fn();
    const keeper = new PlateKeeper(broken, fault, 0);
    // A shelf that cannot be read is not taken for an empty one.
    await expect(keeper.reopen()).rejects.toThrow('no IndexedDB');
    const plate = objectsPlate('none');
    keeper.keep(plate.parts);
    await keeper.flush();
    keeper.keep(plate.parts);
    await keeper.flush();
    expect(fault).toHaveBeenCalledTimes(1);
  });

  it('puts back a copy of a part with a modifier, which keeps the modifier ids', async () => {
    const shelf = plateShelfIn(database(), 'user:alice');
    const keeper = new PlateKeeper(shelf, vi.fn(), 0);
    const plate = objectsPlate('object');
    expect(plate.copy()).toBe(1);
    const [bracket] = plate.parts;
    const copy = plate.parts.at(-1);
    expect(copy?.modifiers.map((one) => one.id)).toEqual(
      bracket?.modifiers.map((one) => one.id),
    );
    keeper.keep(plate.parts);
    await keeper.flush();
    const again = await new PlateKeeper(shelf, vi.fn()).reopen();
    expect(again?.parts.map(shapeOf)).toEqual(plate.parts.map(shapeOf));
  });

  it('writes a mesh again that another tab dropped from the shelf', async () => {
    const name = database();
    const plate = objectsPlate('none');
    const first = new PlateKeeper(plateShelfIn(name, 'user:alice'), vi.fn(), 0);
    first.keep(plate.parts);
    await first.flush();

    // A second tab opens the same plate.
    const second = new PlateKeeper(
      plateShelfIn(name, 'user:alice'),
      vi.fn(),
      0,
    );
    const opened = await second.reopen();
    if (!opened) throw new Error('the second tab read no plate');
    const there = new Plate(() => bed);
    there.reopen(opened.parts);

    // The first tab empties the plate, which drops every mesh.
    first.keep([]);
    await first.flush();

    // The second tab moves a part and writes its plate after it.
    const [part] = there.parts;
    if (!part) throw new Error('no part');
    there.place(part.id, { x: 80, y: 60, z: 0 });
    second.keep(there.parts);
    await second.flush();

    const last = await new PlateKeeper(
      plateShelfIn(name, 'user:alice'),
      vi.fn(),
    ).reopen();
    expect(last?.parts.map(shapeOf)).toEqual(there.parts.map(shapeOf));
  });
});
