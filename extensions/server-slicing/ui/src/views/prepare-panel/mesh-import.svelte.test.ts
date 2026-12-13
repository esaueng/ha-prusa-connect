import { BufferGeometry, Vector3 } from 'three';
import { expect, it } from 'vitest';

import {
  MAX_MODEL_BYTES,
  MAX_PLATE_TRIANGLES,
  MAX_STL_BYTES,
  MAX_TRIANGLES,
  ModelLimitError,
  ModelReadError,
} from './import-limits';
import { combineParts, readMeshFile } from './mesh-import';
import { triangleCount } from '../../plate/part';
import { Plate } from '../../plate/plate.svelte';

import { bed, failingFiles, loadFixture } from './prepare-fixtures';

it('keeps repeated instances and composes build and nested component transforms in millimetres', async () => {
  const model = await readMeshFile(
    await loadFixture('assembled.3mf', 'PLATE.3MF'),
  );
  expect(model.preservePlacement).toBe(true);
  expect(model.parts).toHaveLength(2);
  const [rotated, mirrored] = model.parts;
  if (!rotated?.transform || !mirrored?.transform)
    throw new Error('Missing instance transforms');

  expect(rotated.geometry).toBe(mirrored.geometry);
  const position = rotated.geometry.getAttribute('position');
  expect(new Vector3().fromBufferAttribute(position, 1).toArray()).toEqual([
    10, 0, 0,
  ]);
  const point = new Vector3(10, 0, 0).applyMatrix4(rotated.transform);
  expect(point.x).toBeCloseTo(76.2);
  expect(point.y).toBeCloseTo(86.2);
  expect(point.z).toBe(0);
  const reflected = new Vector3(10, 0, 0).applyMatrix4(mirrored.transform);
  expect(reflected.x).toBeCloseTo(117);
  expect(reflected.y).toBeCloseTo(25.4);
  expect(reflected.z).toBeCloseTo(12.7);

  const geometry = combineParts(model.parts);
  const result = geometry.getAttribute('position');
  expect(result.count).toBe(24);
  // The bottom face of the mirror still points down.
  const a = new Vector3().fromBufferAttribute(result, 12);
  const b = new Vector3().fromBufferAttribute(result, 13);
  const c = new Vector3().fromBufferAttribute(result, 14);
  expect(b.sub(a).cross(c.sub(a)).z).toBeLessThan(0);
  geometry.dispose();
  rotated.geometry.dispose();
});

it.each([
  ['bad-index.3mf', 'missing triangle vertex'],
  ['cycle.3mf', 'circular object reference'],
  ['malformed-xml.3mf', 'malformed XML'],
  ['doctype.3mf', 'XML document type declaration'],
])('rejects malformed 3MF %s', async (name, message) => {
  await expect(readMeshFile(await loadFixture(name))).rejects.toThrow(message);
});

it.each([
  ['large-archive.3mf', 'exceeds 64 MiB'],
  ['lying-archive.3mf', 'beyond its declared size'],
  ['too-many-triangles.3mf', 'more than 300,000 triangles'],
])('enforces the import limit for %s', async (name, message) => {
  const result = readMeshFile(await loadFixture(name));
  await expect(result).rejects.toBeInstanceOf(ModelLimitError);
  await expect(result).rejects.toThrow(message);
});

/** A binary STL of `count` triangles, every one a small flat triangle. */
const binarySTL = (count: number, name: string): File => {
  const bytes = new ArrayBuffer(84 + count * 50);
  const view = new DataView(bytes);
  view.setUint32(80, count, true);
  for (let face = 0; face < count; face += 1) {
    const at = 84 + face * 50 + 12;
    const x = (face % 1000) * 0.1;
    const y = Math.floor(face / 1000) * 0.1;
    [x, y, 0, x + 0.05, y, 0, x, y + 0.05, 0].forEach((value, k) => {
      view.setFloat32(at + k * 4, value, true);
    });
  }
  return new File([bytes], name);
};

it('reads an STL of more triangles than a 3MF or a STEP file may bring', async () => {
  const read = await readMeshFile(binarySTL(MAX_TRIANGLES + 1000, 'dense.stl'));
  expect(triangleCount(read.parts[0]?.geometry ?? new BufferGeometry())).toBe(
    MAX_TRIANGLES + 1000,
  );
  // One triangle over the plate's bound is refused from the count in its
  // header, before a triangle is read.
  const over = new Uint8Array(84 + (MAX_PLATE_TRIANGLES + 1) * 50);
  new DataView(over.buffer).setUint32(80, MAX_PLATE_TRIANGLES + 1, true);
  await expect(
    readMeshFile(new File([over], 'over.stl')),
  ).rejects.toBeInstanceOf(ModelLimitError);
});

it('checks the file size and matches the extension to the file signature', async () => {
  const large = new File([new Uint8Array(MAX_MODEL_BYTES + 1)], 'large.3mf');
  await expect(readMeshFile(large)).rejects.toBeInstanceOf(ModelLimitError);
  // An STL takes more bytes than a 3MF, up to its own bound.
  const stl = new File([new Uint8Array(MAX_MODEL_BYTES + 1)], 'large.stl');
  await expect(readMeshFile(stl)).rejects.not.toBeInstanceOf(ModelLimitError);
  const largeStl = new File([new Uint8Array(MAX_STL_BYTES + 1)], 'large.stl');
  await expect(readMeshFile(largeStl)).rejects.toBeInstanceOf(ModelLimitError);
  await expect(
    readMeshFile(await loadFixture('plain.stl', 'renamed.3mf')),
  ).rejects.toThrow('signature');
  await expect(
    readMeshFile(await loadFixture('assembled.3mf', 'renamed.stl')),
  ).rejects.toThrow('signature');
});

it('places a plain ASCII STL in free space, without saved placement', async () => {
  const model = await readMeshFile(await loadFixture('plain.stl', 'PLAIN.STL'));
  expect(model.preservePlacement).toBe(false);
  const plate = new Plate(() => bed);
  plate.add(model, 'PLAIN.STL');
  const [part] = plate.parts;
  if (!part) throw new Error('The STL is not on the plate');
  expect([part.x, part.y, part.z]).toEqual([125, 110, 0]);
  expect(part.size).toEqual({ halfX: 2, halfY: 3, height: 4 });
  plate.dispose();
});

it.each(['prusa-volumes.3mf', 'bambu-parts.3mf'])(
  'imports only the solid geometry from %s',
  async (name) => {
    const { parts } = await readMeshFile(await loadFixture(name));
    expect(parts).toHaveLength(1);
    const [part] = parts;
    if (!part) throw new Error('The project has no solid part');
    part.geometry.computeBoundingBox();
    expect(part.geometry.boundingBox?.max.toArray()).toEqual([4, 4, 4]);
    const placed = combineParts(parts);
    expect(placed.getAttribute('position').count).toBe(12);
    placed.computeBoundingBox();
    expect(placed.boundingBox?.min.toArray()).toEqual([20, 30, 0]);
    expect(placed.boundingBox?.max.toArray()).toEqual([24, 34, 4]);
    placed.dispose();
    part.geometry.dispose();
  },
);

it('brings a PrusaSlicer project’s modifiers in as modifiers of their object', async () => {
  const { parts } = await readMeshFile(await loadFixture('prusa-volumes.3mf'));
  const [part] = parts;
  expect(
    part?.modifiers?.map(({ type, geometry }) => [
      type,
      geometry.getAttribute('position').count,
    ]),
  ).toEqual([
    ['ParameterModifier', 12],
    ['NegativeVolume', 12],
    ['SupportBlocker', 12],
    ['SupportEnforcer', 12],
  ]);

  // On the plate each one is a modifier of the one part, where the file put it.
  const plate = new Plate(() => undefined);
  plate.add({ parts, preservePlacement: true }, 'prusa-volumes.3mf');
  expect(plate.parts).toHaveLength(1);
  expect(plate.parts[0]?.modifiers.map((one) => one.type)).toEqual([
    'ParameterModifier',
    'NegativeVolume',
    'SupportBlocker',
    'SupportEnforcer',
  ]);
  plate.dispose();
});

it.each(['prusa-incomplete-roles.3mf', 'bambu-unknown-role.3mf'])(
  'rejects %s when its role metadata cannot classify the entire model',
  async (name) => {
    await expect(readMeshFile(await loadFixture(name))).rejects.toThrow(
      'Could not determine the 3MF part roles',
    );
  },
);

it('lifts a 3MF from below the plate and keeps its stored XY position', async () => {
  const plate = new Plate(() => bed);
  plate.add(await readMeshFile(await loadFixture('below-bed.3mf')), 'below');
  const [part] = plate.parts;
  if (!part) throw new Error('The 3MF is not on the plate');
  expect([part.x, part.y, part.z]).toEqual([22, 32, 0]);
  expect(plate.outside).toEqual([]);
  plate.dispose();
});

/** `head` followed by enough bytes to look like a whole STL header. */
const padded = (head: readonly number[] | string, name: string): File => {
  const start =
    typeof head === 'string' ? new TextEncoder().encode(head) : head;
  const bytes = new Uint8Array(200).fill(0xff);
  bytes.set(start);
  return new File([bytes], name);
};

it.each<[string, () => File | Promise<File>, string]>([
  [
    'a PNG saved as .stl',
    () => padded([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], 'photo.stl'),
    'signature',
  ],
  [
    'a PDF saved as .stl',
    () => padded('%PDF-1.7\n', 'manual.stl'),
    'signature',
  ],
  [
    'a 3MF saved as .stl',
    () => loadFixture('assembled.3mf', 'renamed.stl'),
    'signature',
  ],
  [
    'an ASCII STL with no facet',
    () => new File(['solid empty\nendsolid empty\n'], 'empty.stl'),
    'stlEmpty',
  ],
  [
    'a binary STL that counts no triangles',
    failingFiles.zeroTriangles,
    'stlEmpty',
  ],
  [
    'a binary STL shorter than its count',
    failingFiles.truncated,
    'stlTruncated',
  ],
])('names %s for what it is', async (_name, make, reason) => {
  const result = readMeshFile(await make());
  await expect(result).rejects.toBeInstanceOf(ModelReadError);
  await expect(result).rejects.toMatchObject({ reason });
});

/** A binary STL of one triangle whose 80-byte header starts with `header`. */
const oneTriangle = (header: string, declared = 1): File => {
  const bytes = new Uint8Array(84 + 50);
  bytes.set(new TextEncoder().encode(header));
  const view = new DataView(bytes.buffer);
  view.setUint32(80, declared, true);
  // The normal, then three corners of a 10 mm triangle on the plate.
  [0, 0, 1, 0, 0, 0, 10, 0, 0, 0, 10, 0].forEach((value, index) => {
    view.setFloat32(84 + index * 4, value, true);
  });
  return new File([bytes], 'part.stl');
};

it.each([
  'PK\u0003\u0004 zip',
  '%PDF report',
  'GIF89a',
  'ISO-10303-21;',
  'solid part',
])(
  'reads a binary STL whose free-text header starts with %j',
  async (header) => {
    const { parts } = await readMeshFile(oneTriangle(header));
    const [part] = parts;
    if (!part) throw new Error('The STL has no part');
    expect(part.geometry.getAttribute('position').count).toBe(3);
    part.geometry.dispose();
  },
);

it('says a binary STL with a `solid` header is cut short when its count overruns the file', async () => {
  const result = readMeshFile(oneTriangle('solid part', 2));
  await expect(result).rejects.toMatchObject({ reason: 'stlTruncated' });
});
