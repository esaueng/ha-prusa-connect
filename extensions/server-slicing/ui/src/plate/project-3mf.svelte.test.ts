import {
  BoxGeometry,
  BufferGeometry,
  Float32BufferAttribute,
  Matrix4,
} from 'three';
import { commands } from 'vitest/browser';
import { describe, expect, it } from 'vitest';

import type { STLBed } from '../api';
import { zip, type ZipEntry } from '../test/zip';
import { readMeshFile } from '../views/prepare-panel/mesh-import';
import { ThreeMFArchive } from '../views/prepare-panel/three-mf-archive';
import { boxOf } from './modifiers';
import { worldMatrix } from './part';
import { Plate } from './plate.svelte';
import { makeProject, transformText, writeProject } from './project-3mf';

const bed: STLBed = { min_x: 0, min_y: 0, max_x: 250, max_y: 210, height: 220 };

/** A box whose footprint starts at `x`, `y` on the bed, as a file places it. */
const boxAt = (
  x: number,
  y: number,
  size: [number, number, number],
): BufferGeometry =>
  new BoxGeometry(...size)
    .toNonIndexed()
    .translate(x + size[0] / 2, y + size[1] / 2, size[2] / 2);

/**
 * The plate the extension's Go tests slice with a real PrusaSlicer: two
 * cubes with their own infill, a modifier with five walls over the top half
 * of the second, and a tee with supports on and a blocker under one arm.
 */
const fixturePlate = (): Plate => {
  const plate = new Plate(() => bed);
  const add = (geometry: BufferGeometry, name: string): string => {
    expect(
      plate.add({ parts: [{ geometry }], preservePlacement: true }, name),
    ).toBeUndefined();
    const id = plate.parts.at(-1)?.id;
    if (!id) throw new Error('no part was added');
    return id;
  };

  const sparse = add(boxAt(60, 100, [20, 20, 10]), 'Sparse');
  plate.setSetting({ part: sparse }, 'infill', 10);

  const dense = add(boxAt(120, 100, [20, 20, 10]), 'Dense');
  plate.setSetting({ part: dense }, 'infill', 60);
  plate.setSetting({ part: dense }, 'pattern', 'gyroid');
  const walls = plate.addModifier(dense, 'ParameterModifier', 'box');
  if (!walls) throw new Error('no modifier was added');
  plate.renameModifier({ part: dense, modifier: walls }, 'Walls');
  plate.placeModifier(
    { part: dense, modifier: walls },
    { x: 0, y: 0, z: 8, width: 22, depth: 22, height: 6 },
  );
  plate.setSetting({ part: dense, modifier: walls }, 'walls', 5);

  const stem = boxAt(25, 150, [10, 10, 20]);
  const arms = boxAt(10, 150, [40, 10, 5]).translate(0, 0, 20);
  const tee = add(mergeBoxes(stem, arms), 'Tee');
  plate.setSetting({ part: tee }, 'supports', 'everywhere');
  const blocker = plate.addModifier(tee, 'SupportBlocker', 'box');
  if (!blocker) throw new Error('no blocker was added');
  plate.placeModifier(
    { part: tee, modifier: blocker },
    { x: -14.5, y: 0, z: 10.5, width: 21, depth: 12, height: 23 },
  );
  return plate;
};

/** Non-indexed meshes as one. */
const mergeBoxes = (...meshes: BufferGeometry[]): BufferGeometry => {
  const arrays = meshes.map((mesh) => mesh.getAttribute('position').array);
  const merged = new Float32Array(
    arrays.reduce((total, array) => total + array.length, 0),
  );
  let at = 0;
  for (const array of arrays) {
    merged.set(array, at);
    at += array.length;
  }
  for (const mesh of meshes) mesh.dispose();
  return new BufferGeometry().setAttribute(
    'position',
    new Float32BufferAttribute(merged, 3),
  );
};

/** Every entry of a 3MF as text, by name. */
const entriesOf = async (blob: Blob): Promise<Record<string, string>> => {
  const archive = new ThreeMFArchive(new Uint8Array(await blob.arrayBuffer()));
  const out: Record<string, string> = {};
  for (const name of [
    '[Content_Types].xml',
    '_rels/.rels',
    '3D/3dmodel.model',
    'Metadata/Slic3r_PE_model.config',
    'Metadata/Slic3r_PE.config',
  ]) {
    const bytes = archive.has(name) ? await archive.read(name) : undefined;
    if (bytes) out[name] = new TextDecoder().decode(bytes);
  }
  return out;
};

const FIXTURE = './testdata/plate-objects.3mf';
/** The same file as the browser's file commands name it, from the package. */
const FIXTURE_FILE = 'src/plate/testdata/plate-objects.3mf';

describe('the project a plate is sliced as', () => {
  it('writes one object per part with its settings and its modifiers', async () => {
    const plate = fixturePlate();
    const entries = await entriesOf(await makeProject(plate.parts));

    expect(Object.keys(entries)).toEqual([
      '[Content_Types].xml',
      '_rels/.rels',
      '3D/3dmodel.model',
      'Metadata/Slic3r_PE_model.config',
    ]);
    const config = entries['Metadata/Slic3r_PE_model.config'] ?? '';
    expect(config).toContain(
      '<metadata type="object" key="fill_density" value="10%"/>',
    );
    expect(config).toContain(
      '<metadata type="object" key="fill_pattern" value="gyroid"/>',
    );
    expect(config).toContain(
      '<metadata type="volume" key="volume_type" value="ParameterModifier"/>',
    );
    expect(config).toContain(
      '<metadata type="volume" key="perimeters" value="5"/>',
    );
    expect(config).toContain(
      '<metadata type="volume" key="volume_type" value="SupportBlocker"/>',
    );
    expect(config).toContain(
      '<metadata type="object" key="support_material_auto" value="1"/>',
    );

    // Each object's build item is the part's place on the bed.
    const model = entries['3D/3dmodel.model'] ?? '';
    for (const part of plate.parts)
      expect(model).toContain(
        `transform="${transformText(worldMatrix(part))}"`,
      );
    expect(model).toContain(
      '<metadata name="slic3rpe:Version3mf">1</metadata>',
    );
  });

  it('reads back with the page’s own reader, modifiers and settings too', async () => {
    const plate = fixturePlate();
    const blob = await makeProject(plate.parts);
    const read = await readMeshFile(new File([blob], 'plate.3mf'));

    expect(read.parts.map((part) => part.name)).toEqual([
      'Sparse',
      'Dense',
      'Tee',
    ]);
    expect(read.parts.map((part) => part.settings)).toEqual([
      { fill_density: '10%' },
      { fill_density: '60%', fill_pattern: 'gyroid' },
      { support_material: '1', support_material_auto: '1' },
    ]);
    expect(
      read.parts.map((part) =>
        (part.modifiers ?? []).map(({ name, type, settings }) => ({
          name,
          type,
          settings,
        })),
      ),
    ).toEqual([
      [],
      [
        {
          name: 'Walls',
          type: 'ParameterModifier',
          settings: { perimeters: '5' },
        },
      ],
      [{ name: 'box-1', type: 'SupportBlocker', settings: {} }],
    ]);

    // The parts stand where the plate put them.
    for (const [at, part] of read.parts.entries()) {
      const placed = part.geometry.clone();
      if (part.transform) placed.applyMatrix4(part.transform);
      placed.computeBoundingBox();
      const own = plate.parts[at];
      if (!own) throw new Error('a part is missing');
      const expected = own.geometry.clone().applyMatrix4(worldMatrix(own));
      expected.computeBoundingBox();
      expect(placed.boundingBox?.min.toArray()).toEqual(
        expected.boundingBox?.min
          .toArray()
          .map((value) => Math.round(value * 1e6) / 1e6),
      );
    }

    // A plate made again from what was read has the same modifiers in the
    // same places.
    const again = new Plate(() => bed);
    again.add(read, 'plate.3mf');
    const dense = again.parts[1];
    const walls = dense?.modifiers[0];
    if (!dense || !walls) throw new Error('the modifier did not come back');
    expect(boxOf(dense, walls.matrix, walls.geometry)).toEqual({
      x: 0,
      y: 0,
      z: 8,
      width: 22,
      depth: 22,
      height: 6,
    });
  });

  it('escapes a name that XML would read as markup', async () => {
    const plate = new Plate(() => bed);
    plate.add(
      {
        parts: [{ geometry: boxAt(10, 10, [5, 5, 5]) }],
        preservePlacement: true,
      },
      'a < b & "c".stl',
    );
    const blob = await makeProject(plate.parts);
    const read = await readMeshFile(new File([blob], 'plate.3mf'));
    expect(read.parts[0]?.name).toBe('a < b & "c".stl');
  });

  it('is the project the Go tests slice', async () => {
    const written = await entriesOf(await makeProject(fixturePlate().parts));
    const url = new URL('./testdata/plate-objects.3mf', import.meta.url);
    // eslint-disable-next-line no-restricted-globals -- The fixture is a bundled asset and calls no core API.
    const response = await fetch(url);
    if (!response.ok) {
      // A missing fixture is written, so a run with the writer changed on
      // purpose makes the file to commit. The test fails until it is there.
      const blob = await makeProject(fixturePlate().parts);
      const bytes = new Uint8Array(await blob.arrayBuffer());
      await commands.writeFile(
        FIXTURE_FILE,
        btoa(String.fromCharCode(...bytes)),
        'base64',
      );
      throw new Error(`${FIXTURE} was missing and is written now; commit it`);
    }
    const committed = await entriesOf(await response.blob());
    expect(committed).toEqual(written);
  });

  it('keeps each solid volume of an imported object with its own settings', async () => {
    // An object of two solid volumes, at 3 and at 7 walls, over the object's 2.
    const half = (x: number): BufferGeometry =>
      new BoxGeometry(10, 10, 10).toNonIndexed().translate(x, 0, 5);
    const imported = await writeProject([
      {
        name: 'Pair',
        transform: new Matrix4().makeTranslation(100, 100, 0),
        settings: { perimeters: '2' },
        volumes: [
          {
            name: 'Left',
            type: 'ModelPart',
            geometry: half(-5),
            settings: { perimeters: '3' },
          },
          {
            name: 'Right',
            type: 'ModelPart',
            geometry: half(5),
            settings: { perimeters: '7' },
          },
        ],
      },
    ]);
    const plate = new Plate(() => bed);
    plate.add(await readMeshFile(new File([imported], 'pair.3mf')), 'pair.3mf');
    expect(plate.parts).toHaveLength(1);

    const config =
      (await entriesOf(await makeProject(plate.parts)))[
        'Metadata/Slic3r_PE_model.config'
      ] ?? '';
    const volumes = config.split('<volume ').slice(1);
    expect(volumes).toHaveLength(2);
    expect(volumes[0]).toContain('key="name" value="Left"');
    expect(volumes[0]).toContain('key="perimeters" value="3"');
    expect(volumes[1]).toContain('key="name" value="Right"');
    expect(volumes[1]).toContain('key="perimeters" value="7"');
    expect(volumes.join('')).not.toContain('ParameterModifier');
    expect(config).toContain(
      '<metadata type="object" key="perimeters" value="2"/>',
    );

    // Each volume keeps its own triangles: twelve each.
    const firstIds = [
      ...config.matchAll(/firstid="(\d+)" lastid="(\d+)"/gu),
    ].map((match) => [Number(match[1]), Number(match[2])]);
    expect(firstIds).toEqual([
      [0, 11],
      [12, 23],
    ]);
  });

  it('keeps the volumes of an object in their order and their types', async () => {
    // PrusaSlicer cuts a negative volume out of the volumes before it only:
    // here the base, and not the insert after it.
    const box = (minX: number, maxX: number): BufferGeometry =>
      new BoxGeometry(maxX - minX, 10, 10)
        .toNonIndexed()
        .translate((minX + maxX) / 2, 5, 5);
    const imported = await writeProject(orderedObjects(box));
    const plate = new Plate(() => bed);
    plate.add(
      await readMeshFile(new File([imported], 'ordered.3mf')),
      'ordered.3mf',
    );
    const written = await makeProject(plate.parts);
    const config =
      (await entriesOf(written))['Metadata/Slic3r_PE_model.config'] ?? '';
    const volumes = config
      .split('<volume ')
      .slice(1)
      .map((volume) => [
        /key="name" value="([^"]*)"/u.exec(volume)?.[1],
        /key="volume_type" value="([^"]*)"/u.exec(volume)?.[1],
      ]);
    expect(volumes).toEqual([
      ['Base', 'ModelPart'],
      ['Cut', 'NegativeVolume'],
      ['Insert', 'ModelPart'],
    ]);

    // The Go tests slice this project with a real PrusaSlicer.
    await expectFixture('./testdata/plate-order.3mf', ORDER_FILE, written, () =>
      // eslint-disable-next-line no-restricted-globals -- The fixture is a bundled asset and calls no core API.
      fetch(new URL('./testdata/plate-order.3mf', import.meta.url)),
    );
  });
});

describe('the order of an object’s volumes', () => {
  const box = (minX: number, maxX: number): BufferGeometry =>
    new BoxGeometry(maxX - minX, 10, 10)
      .toNonIndexed()
      .translate((minX + maxX) / 2, 5, 5);

  const namesOf = async (written: Blob): Promise<(string | undefined)[][]> =>
    ((await entriesOf(written))['Metadata/Slic3r_PE_model.config'] ?? '')
      .split('<volume ')
      .slice(1)
      .map((volume) => [
        /key="name" value="([^"]*)"/u.exec(volume)?.[1],
        /key="volume_type" value="([^"]*)"/u.exec(volume)?.[1],
      ]);

  it('puts a modifier added after a delete at the end, under a name of its own', async () => {
    const plate = new Plate(() => bed);
    plate.add(
      await readMeshFile(
        new File([await writeProject(orderedObjects(box))], 'ordered.3mf'),
      ),
      'ordered.3mf',
    );
    const part = plate.parts[0];
    const cut = part?.modifiers.find((one) => one.name === 'Cut');
    if (!part || !cut) throw new Error('the cut did not come in');

    plate.removeModifier({ part: part.id, modifier: cut.id });
    plate.undo();
    expect(await namesOf(await makeProject(plate.parts))).toEqual([
      ['Base', 'ModelPart'],
      ['Cut', 'NegativeVolume'],
      ['Insert', 'ModelPart'],
    ]);

    plate.removeModifier({ part: part.id, modifier: cut.id });
    const added = plate.addModifier(part.id, 'NegativeVolume', 'box');
    expect(added).not.toBe(cut.id);
    const volumes = await namesOf(await makeProject(plate.parts));
    expect(volumes.map((volume) => volume[1])).toEqual([
      'ModelPart',
      'ModelPart',
      'NegativeVolume',
    ]);
    expect(volumes.slice(0, 2).map((volume) => volume[0])).toEqual([
      'Base',
      'Insert',
    ]);
  });

  it('reads the volumes in the order of the model config, as PrusaSlicer does', async () => {
    // The triangles run Base, Cut, Insert; the config lists Base, Insert,
    // Cut. PrusaSlicer takes the config's order, so the cut, last, removes
    // the insert too.
    const source = await withConfigOrder(
      await writeProject(orderedObjects(box)),
      [0, 2, 1],
    );
    const plate = new Plate(() => bed);
    plate.add(
      await readMeshFile(new File([source], 'config-order.3mf')),
      'config-order.3mf',
    );
    const written = await makeProject(plate.parts);
    expect(await namesOf(written)).toEqual([
      ['Base', 'ModelPart'],
      ['Insert', 'ModelPart'],
      ['Cut', 'NegativeVolume'],
    ]);

    // The Go tests slice both files with a real PrusaSlicer and compare.
    await expectFixture(
      './testdata/plate-config-order-source.3mf',
      'src/plate/testdata/plate-config-order-source.3mf',
      source,
      () =>
        // eslint-disable-next-line no-restricted-globals -- The fixture is a bundled asset and calls no core API.
        fetch(
          new URL('./testdata/plate-config-order-source.3mf', import.meta.url),
        ),
    );
    await expectFixture(
      './testdata/plate-config-order.3mf',
      'src/plate/testdata/plate-config-order.3mf',
      written,
      () =>
        // eslint-disable-next-line no-restricted-globals -- The fixture is a bundled asset and calls no core API.
        fetch(new URL('./testdata/plate-config-order.3mf', import.meta.url)),
    );
  });

  it('preserves reversed config order for an object made entirely of solids', async () => {
    const source = await withConfigOrder(
      await writeProject([
        {
          name: 'Pair',
          transform: new Matrix4().makeTranslation(100, 100, 0),
          settings: {},
          volumes: [
            {
              name: 'Left',
              type: 'ModelPart',
              geometry: box(0, 10),
              settings: {},
            },
            {
              name: 'Right',
              type: 'ModelPart',
              geometry: box(10, 20),
              settings: {},
            },
          ],
        },
      ]),
      [1, 0],
    );
    const plate = new Plate(() => bed);
    plate.add(
      await readMeshFile(new File([source], 'solids.3mf')),
      'solids.3mf',
    );

    expect(await namesOf(await makeProject(plate.parts))).toEqual([
      ['Right', 'ModelPart'],
      ['Left', 'ModelPart'],
    ]);
  });
});

/**
 * Reorders the volumes of a single object in its model config. The triangle
 * order stays the same.
 */
const withConfigOrder = async (
  project: Blob,
  order: readonly number[],
): Promise<Blob> => {
  const archive = new ThreeMFArchive(
    new Uint8Array(await project.arrayBuffer()),
  );
  const entries: ZipEntry[] = [];
  for (const name of [
    '[Content_Types].xml',
    '_rels/.rels',
    '3D/3dmodel.model',
    'Metadata/Slic3r_PE_model.config',
  ]) {
    const bytes = await archive.read(name);
    if (!bytes) throw new Error(`the project has no ${name}`);
    let text = new TextDecoder().decode(bytes);
    if (name === 'Metadata/Slic3r_PE_model.config') {
      const volumes = text.match(/ {2}<volume [\s\S]*? {2}<\/volume>\n/gu);
      if (volumes?.length !== order.length)
        throw new Error('unexpected number of volumes');
      const reordered = order.map((index) => volumes[index] ?? '').join('');
      text = text.replace(volumes.join(''), reordered);
    }
    entries.push({ name, data: text });
  }
  return new Blob([Uint8Array.from(await zip(entries))]);
};

/** The same file as the browser's file commands name it, from the package. */
const ORDER_FILE = 'src/plate/testdata/plate-order.3mf';

/**
 * One object of three volumes in a row along X, 10 mm each way: a base at 0
 * to 20, a negative volume at 10 to 30, and an insert at 20 to 30 inside the
 * negative volume. It stands at X 100 on the bed.
 */
const orderedObjects = (
  box: (minX: number, maxX: number) => BufferGeometry,
): Parameters<typeof writeProject>[0] => [
  {
    name: 'Ordered',
    transform: new Matrix4().makeTranslation(100, 100, 0),
    settings: {},
    volumes: [
      { name: 'Base', type: 'ModelPart', geometry: box(0, 20), settings: {} },
      {
        name: 'Cut',
        type: 'NegativeVolume',
        geometry: box(10, 30),
        settings: {},
      },
      {
        name: 'Insert',
        type: 'ModelPart',
        geometry: box(20, 30),
        settings: {},
      },
    ],
  },
];

/**
 * Holds a written project to the one committed for the Go tests. A missing
 * file is written, so a change to the writer made on purpose leaves the file
 * to commit, and the test fails until it is there.
 */
const expectFixture = async (
  shown: string,
  file: string,
  written: Blob,
  load: () => Promise<Response>,
): Promise<void> => {
  const response = await load();
  if (!response.ok) {
    const bytes = new Uint8Array(await written.arrayBuffer());
    await commands.writeFile(
      file,
      btoa(String.fromCharCode(...bytes)),
      'base64',
    );
    throw new Error(`${shown} was missing and is written now; commit it`);
  }
  expect(await entriesOf(await response.blob())).toEqual(
    await entriesOf(written),
  );
};
