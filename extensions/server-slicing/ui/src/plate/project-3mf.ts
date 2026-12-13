// Writes the plate as a PrusaSlicer 2 project: one object of
// `3D/3dmodel.model` for each part on the plate, placed by its build item,
// with its modifiers as further volumes of the same object. Each object's and
// each volume's name, type and settings go into
// `Metadata/Slic3r_PE_model.config`, the file PrusaSlicer reads them from. No
// `Slic3r_PE.config` is written: the server slices the project with a saved
// profile, which wins over one (ADR-20261129-rt6).
import { Matrix4, Vector3, type BufferGeometry } from 'three';

import { painted, type PartPaint } from './paint';
import { type Part, type Settings, worldMatrix } from './part';
import { writeZip, type ZipEntry } from './zip-writer';

export type VolumeType =
  | 'ModelPart'
  | 'ParameterModifier'
  | 'NegativeVolume'
  | 'SupportBlocker'
  | 'SupportEnforcer';

/** One volume of an object: its mesh in the object's coordinates. */
export interface ProjectVolume {
  readonly name: string;
  readonly type: VolumeType;
  readonly geometry: BufferGeometry;
  /** Places the mesh in the object's coordinates. None leaves it as it is. */
  readonly matrix?: Matrix4;
  /** The first and the last triangle of the mesh the volume takes; all when unset. */
  readonly triangles?: readonly [number, number];
  readonly settings: Settings;
  /** The painting of the mesh's triangles, by their place in the mesh. */
  readonly paint?: PartPaint;
}

/** One object: its volumes, the model part first, and where it stands. */
export interface ProjectObject {
  readonly name: string;
  /** From the object's coordinates to the bed's. */
  readonly transform: Matrix4;
  readonly settings: Settings;
  readonly volumes: readonly ProjectVolume[];
}

/** The program the model names as its writer. */
export const APPLICATION = 'Prusa Connect Server Slicing';

const CONTENT_TYPES =
  '<?xml version="1.0" encoding="UTF-8"?>\n' +
  '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">' +
  '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
  '<Default Extension="model" ContentType="application/vnd.ms-package.3dmanufacturing-3dmodel+xml"/>' +
  '<Default Extension="config" ContentType="text/xml"/>' +
  '</Types>\n';

const RELATIONSHIPS =
  '<?xml version="1.0" encoding="UTF-8"?>\n' +
  '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
  '<Relationship Target="/3D/3dmodel.model" Id="rel-1" ' +
  'Type="http://schemas.microsoft.com/3dmanufacturing/2013/01/3dmodel"/>' +
  '</Relationships>\n';

const escapeXml = (text: string): string =>
  text.replace(
    /[&<>"']/gu,
    (character) =>
      ({
        '&': '&amp;',
        '<': '&lt;',
        '>': '&gt;',
        '"': '&quot;',
        "'": '&apos;',
      })[character] ?? character,
  );

/**
 * A number as the model writes it: to a millionth of a millimetre, with no
 * exponent and no negative zero.
 */
const decimal = (value: number): string => {
  const rounded = Math.round(value * 1e6) / 1e6;
  return rounded === 0 ? '0' : String(rounded);
};

/** A matrix as a 3MF transform, which multiplies row vectors. */
export const transformText = (matrix: Matrix4): string => {
  const m = matrix.elements;
  // three.js keeps column-major elements; 3MF lists m00 m01 m02 m10 ... of
  // the transposed 3x3 block, then the translation.
  return [
    m[0],
    m[1],
    m[2],
    m[4],
    m[5],
    m[6],
    m[8],
    m[9],
    m[10],
    m[12],
    m[13],
    m[14],
  ]
    .map(decimal)
    .join(' ');
};

/** PrusaSlicer's volume matrix: 4x4, row by row. */
const volumeMatrixText = (matrix: Matrix4): string => {
  const m = matrix.elements;
  return [0, 1, 2, 3]
    .flatMap((row) => [0, 1, 2, 3].map((column) => m[column * 4 + row] ?? 0))
    .map(decimal)
    .join(' ');
};

/** Writes text in pieces, so a model of many triangles is never one string. */
class TextChunks {
  readonly chunks: Uint8Array<ArrayBuffer>[] = [];
  #pending: string[] = [];
  #length = 0;
  readonly #encoder = new TextEncoder();

  add(text: string): void {
    this.#pending.push(text);
    this.#length += text.length;
    if (this.#length > 1 << 20) this.flush();
  }

  /** Puts another text's pieces after everything added so far. */
  append(other: TextChunks): void {
    this.flush();
    this.chunks.push(...other.flush());
  }

  flush(): Uint8Array<ArrayBuffer>[] {
    if (this.#pending.length > 0)
      this.chunks.push(this.#encoder.encode(this.#pending.join('')));
    this.#pending = [];
    this.#length = 0;
    return this.chunks;
  }
}

/**
 * How many triangles are written between two pauses. A plate of two million
 * triangles takes seconds to write, and the page keeps drawing in the pauses.
 */
const TRIANGLES_PER_TASK = 20_000;

/** Lets the page draw and answer the pointer before the writing goes on. */
const nextTask = (): Promise<void> =>
  new Promise((resolve) => {
    setTimeout(resolve, 0);
  });

/**
 * Writes the vertices and triangles of one volume into an object's mesh, and
 * answers how many triangles it added. Equal corners are written once.
 */
const writeVolume = async (
  volume: ProjectVolume,
  vertices: TextChunks,
  triangles: TextChunks,
  firstVertex: number,
): Promise<{ vertices: number; triangles: number }> => {
  const position = volume.geometry.getAttribute('position');
  const index = volume.geometry.index;
  const corners = index?.count ?? position.count;
  const [firstTriangle, lastTriangle] = volume.triangles ?? [
    0,
    corners / 3 - 1,
  ];
  const matrix = volume.matrix;
  // A matrix that mirrors turns each face inside out unless its corners swap.
  const mirrored = (matrix?.determinant() ?? 1) < 0;
  const seen = new Map<string, number>();
  const point = new Vector3();
  const corner = (at: number): number => {
    point.fromBufferAttribute(position, index?.getX(at) ?? at);
    if (matrix) point.applyMatrix4(matrix);
    const text = `${decimal(point.x)} ${decimal(point.y)} ${decimal(point.z)}`;
    let id = seen.get(text);
    if (id === undefined) {
      id = firstVertex + seen.size;
      seen.set(text, id);
      const [x, y, z] = text.split(' ');
      vertices.add(`<vertex x="${x ?? '0'}" y="${y ?? '0'}" z="${z ?? '0'}"/>`);
    }
    return id;
  };
  let written = 0;
  for (
    let at = firstTriangle * 3;
    at + 2 < Math.min(corners, (lastTriangle + 1) * 3);
    at += 3
  ) {
    if (at > 0 && (at / 3) % TRIANGLES_PER_TASK === 0) await nextTask();
    const a = corner(at);
    const b = corner(mirrored ? at + 2 : at + 1);
    const c = corner(mirrored ? at + 1 : at + 2);
    // A triangle whose corners meet has no area, and PrusaSlicer drops it.
    if (a === b || b === c || a === c) continue;
    const supports = volume.paint?.supports.get(at / 3);
    const seam = volume.paint?.seam.get(at / 3);
    triangles.add(
      `<triangle v1="${String(a)}" v2="${String(b)}" v3="${String(c)}"` +
        (supports ? ` slic3rpe:custom_supports="${supports}"` : '') +
        (seam ? ` slic3rpe:custom_seam="${seam}"` : '') +
        '/>',
    );
    written += 1;
  }
  return { vertices: seen.size, triangles: written };
};

const metadata = (
  indent: string,
  type: 'object' | 'volume',
  key: string,
  value: string,
): string =>
  `${indent}<metadata type="${type}" key="${escapeXml(key)}" value="${escapeXml(value)}"/>\n`;

/** The project file of the objects, as one 3MF archive. */
export const writeProject = async (
  objects: readonly ProjectObject[],
  extra: readonly ZipEntry[] = [],
): Promise<Blob> => {
  const model = new TextChunks();
  const config: string[] = [
    '<?xml version="1.0" encoding="UTF-8"?>\n<config>\n',
  ];
  const build: string[] = [];
  const paint = objects.flatMap((object) =>
    object.volumes.map((volume) => volume.paint),
  );

  model.add(
    '<?xml version="1.0" encoding="UTF-8"?>\n' +
      '<model unit="millimeter" xml:lang="en-US" ' +
      'xmlns="http://schemas.microsoft.com/3dmanufacturing/core/2015/02" ' +
      'xmlns:slic3rpe="http://schemas.slic3r.org/3mf/2017/06">\n' +
      // A version tells PrusaSlicer the file is its own kind of project, so
      // it keeps each object whole and its build transform as it is.
      ' <metadata name="slic3rpe:Version3mf">1</metadata>\n' +
      ` <metadata name="Application">${APPLICATION}</metadata>\n` +
      // PrusaSlicer refuses a painting of a version newer than it reads, and
      // writes these for any painting it saves.
      (paint.some((one) => (one?.supports.size ?? 0) > 0)
        ? ' <metadata name="slic3rpe:FdmSupportsPaintingVersion">1</metadata>\n'
        : '') +
      (paint.some((one) => (one?.seam.size ?? 0) > 0)
        ? ' <metadata name="slic3rpe:SeamPaintingVersion">1</metadata>\n'
        : '') +
      ' <resources>\n',
  );

  for (const [at, object] of objects.entries()) {
    const id = at + 1;
    const vertices = new TextChunks();
    const triangles = new TextChunks();
    const ranges: [number, number][] = [];
    let vertexCount = 0;
    let triangleCount = 0;
    for (const volume of object.volumes) {
      const added = await writeVolume(volume, vertices, triangles, vertexCount);
      ranges.push([triangleCount, triangleCount + added.triangles - 1]);
      vertexCount += added.vertices;
      triangleCount += added.triangles;
    }

    model.add(
      `  <object id="${String(id)}" type="model">\n   <mesh>\n    <vertices>`,
    );
    model.append(vertices);
    model.add('</vertices>\n    <triangles>');
    model.append(triangles);
    model.add('</triangles>\n   </mesh>\n  </object>\n');

    build.push(
      `  <item objectid="${String(id)}" transform="${transformText(object.transform)}" printable="1"/>\n`,
    );

    config.push(
      ` <object id="${String(id)}" instances_count="1">\n`,
      metadata('  ', 'object', 'name', object.name),
      ...Object.entries(object.settings).map(([key, value]) =>
        metadata('  ', 'object', key, value),
      ),
    );
    for (const [index, volume] of object.volumes.entries()) {
      const [first, last] = ranges[index] ?? [0, -1];
      // PrusaSlicer refuses a volume with no triangles, so an empty one is
      // left out of the list as it is out of the mesh.
      if (last < first) continue;
      config.push(
        `  <volume firstid="${String(first)}" lastid="${String(last)}">\n`,
        metadata('   ', 'volume', 'name', volume.name),
        metadata('   ', 'volume', 'volume_type', volume.type),
        metadata(
          '   ',
          'volume',
          'matrix',
          volumeMatrixText(volume.matrix ?? new Matrix4()),
        ),
        ...Object.entries(volume.settings).map(([key, value]) =>
          metadata('   ', 'volume', key, value),
        ),
        '  </volume>\n',
      );
    }
    config.push(' </object>\n');
  }

  model.add(` </resources>\n <build>\n${build.join('')} </build>\n</model>\n`);
  config.push('</config>\n');

  const encoder = new TextEncoder();
  const entries: ZipEntry[] = [
    { name: '[Content_Types].xml', data: [encoder.encode(CONTENT_TYPES)] },
    { name: '_rels/.rels', data: [encoder.encode(RELATIONSHIPS)] },
    { name: '3D/3dmodel.model', data: model.flush() },
    {
      name: 'Metadata/Slic3r_PE_model.config',
      data: [encoder.encode(config.join(''))],
    },
    ...extra,
  ];
  return writeZip(entries);
};

/**
 * The plate as project objects: each part is an object, placed where it
 * stands, and each modifier a volume in the part's own coordinates.
 */
export const plateObjects = (parts: readonly Part[]): ProjectObject[] =>
  parts.map((part) => ({
    name: part.name,
    transform: worldMatrix(part),
    settings: part.settings,
    volumes: volumesOf(part),
  }));

/**
 * A part's volumes in the order its project gave them, and any added since
 * after them. PrusaSlicer cuts a negative volume out of the volumes before
 * it only, so the order is kept as it was read.
 */
const volumesOf = (part: Part): ProjectVolume[] => {
  const solids = (
    part.solids ?? [
      { name: part.name, settings: {}, first: 0, last: undefined },
    ]
  ).map((solid): ProjectVolume => ({
    name: solid.name || part.name,
    type: 'ModelPart',
    geometry: part.geometry,
    settings: solid.settings,
    ...(painted(part.paint) ? { paint: part.paint } : {}),
    ...(solid.last === undefined
      ? {}
      : { triangles: [solid.first, solid.last] as const }),
  }));
  const modifiers = new Map(
    part.modifiers.map((modifier): [string, ProjectVolume] => [
      modifier.id,
      {
        name: modifier.name,
        type: modifier.type,
        geometry: modifier.geometry,
        matrix: modifier.matrix,
        settings: modifier.settings,
      },
    ]),
  );
  const ordered: ProjectVolume[] = [];
  for (const key of part.order ?? []) {
    const volume =
      key.kind === 'solid' ? solids[key.index] : modifiers.get(key.id);
    if (!volume || ordered.includes(volume)) continue;
    ordered.push(volume);
  }
  return [
    ...ordered,
    ...solids.filter((one) => !ordered.includes(one)),
    ...[...modifiers.values()].filter((one) => !ordered.includes(one)),
  ];
};

/** Writes the parts on the plate as one project. */
/** The project of the plate, with the pictures of it as more entries. */
export const makeProject = (
  parts: readonly Part[],
  pictures: readonly ZipEntry[] = [],
): Promise<Blob> => writeProject(plateObjects(parts), pictures);
