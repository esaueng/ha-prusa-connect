import { BufferAttribute, BufferGeometry, Vector3, type Matrix4 } from 'three';

import type { PartPaint } from '../../plate/paint';
import type { ModifierType, Settings } from '../../plate/part';

import { threeMFReader } from './import-3mf';
import {
  MAX_COORDINATE_MM,
  maxBytesOf,
  MAX_PLATE_TRIANGLES,
  ModelLimitError,
  ModelReadError,
  type ModelReadReason,
} from './import-limits';
import { stepReader } from './import-step';
import { stlReader } from './import-stl';

/** A volume of a project object that changes how the object prints. */
export interface ImportedModifier {
  name: string;
  type: ModifierType;
  /** In the same coordinates as the part's own mesh, before `transform`. */
  geometry: BufferGeometry;
  settings: Settings;
}

/** A triangle mesh in millimetres, optionally placed by an affine matrix. */
export interface MeshPart {
  geometry: BufferGeometry;
  transform?: Matrix4;
  /** The object's name in a project, when the file names it. */
  name?: string;
  /** The settings a project gives the object. */
  settings?: Settings;
  modifiers?: readonly ImportedModifier[];
  /**
   * The printed volumes the mesh is made of, when a project names more than
   * one or gives one settings of its own: their triangles follow each other
   * in the mesh, in this order.
   */
  solids?: readonly ImportedSolid[];
  /**
   * The object's volumes in the project's order, each one of `solids` or of
   * `modifiers` by its place in that list.
   */
  order?: readonly ImportedVolume[];
  /**
   * The support and seam painting a project put on the mesh's triangles, by
   * their place in `geometry`, before `transform`.
   */
  paint?: PartPaint;
}

/** One volume of an imported object, as its place in `solids` or `modifiers`. */
export interface ImportedVolume {
  kind: 'solid' | 'modifier';
  index: number;
}

/** One printed volume of a project object, as a run of its mesh's triangles. */
export interface ImportedSolid {
  name: string;
  settings: Settings;
  triangles: number;
}

export interface ImportedMesh {
  parts: readonly MeshPart[];
  /** Use the file's position as the initial position on the plate. */
  preservePlacement: boolean;
  /** How many separate bodies the file held, when the format says. */
  bodies?: number;
}

export interface ImportOptions {
  /**
   * The largest distance between the mesh and the exact surface, in mm, for a
   * format that stores exact surfaces. A mesh format ignores it.
   */
  tolerance?: number;
  /** Stops a read that runs off the page, such as a STEP read in a worker. */
  signal?: AbortSignal;
}

/** Register by extension. Check the byte signature before decoding the file. */
export interface MeshReader {
  matches(bytes: Uint8Array): boolean;
  /** Why bytes that `matches` refused are not this format, when it can tell. */
  mismatch?(bytes: Uint8Array): ModelReadReason;
  /** Transfers ownership of the returned geometries to Prepare. */
  read(
    bytes: Uint8Array,
    options?: ImportOptions,
  ): ImportedMesh | Promise<ImportedMesh>;
}

const readers = new Map<string, MeshReader>([
  ['stl', stlReader],
  ['3mf', threeMFReader],
  ['step', stepReader],
  ['stp', stepReader],
]);

export const readMeshFile = async (
  file: File,
  options: ImportOptions = {},
): Promise<ImportedMesh> => {
  if (file.size > maxBytesOf(file.name))
    throw new ModelLimitError('Model is over its size limit', 'fileSize');
  const extension = /\.([^.]+)$/u.exec(file.name)?.[1]?.toLowerCase();
  const reader = extension && readers.get(extension);
  if (!reader)
    throw new ModelReadError('unsupported', 'Unsupported model extension');

  const bytes = new Uint8Array(await file.arrayBuffer());
  if (!reader.matches(bytes))
    throw new ModelReadError(
      reader.mismatch?.(bytes) ?? 'signature',
      'Model signature does not match',
      extension === 'stp' ? 'STEP' : extension.toUpperCase(),
    );
  return reader.read(bytes, options);
};

const validCoordinate = (value: number): boolean =>
  Math.abs(value) <= MAX_COORDINATE_MM;

const triangleCorners = ({ geometry }: MeshPart): number =>
  geometry.index?.count ?? geometry.getAttribute('position').count;

/** Prepare edits one mesh. Apply the instance transforms and keep every triangle. */
export const combineParts = (parts: readonly MeshPart[]): BufferGeometry => {
  const corners = parts.reduce(
    (total, part) => total + triangleCorners(part),
    0,
  );
  // Each reader holds its own format to its bound; this is the plate's.
  if (corners / 3 > MAX_PLATE_TRIANGLES)
    throw new ModelLimitError(
      'Model has more triangles than the plate holds',
      'triangles',
    );
  if (!corners || parts.some((part) => triangleCorners(part) % 3 !== 0))
    throw new Error('Invalid triangle count');

  const [single] = parts;
  if (parts.length === 1 && single && !single.transform) {
    const position = single.geometry.getAttribute('position');
    if (!position.array.every(validCoordinate))
      throw new Error('Invalid model coordinate');
    if (
      single.geometry.index &&
      !single.geometry.index.array.every(
        (index) =>
          Number.isInteger(index) && index >= 0 && index < position.count,
      )
    )
      throw new Error('Invalid triangle index');
    if (!single.geometry.hasAttribute('normal'))
      single.geometry.computeVertexNormals();
    return single.geometry;
  }

  const positions = new Float32Array(corners * 3);
  const point = new Vector3();
  let offset = 0;
  for (const { geometry, transform } of parts) {
    const source = geometry.getAttribute('position');
    const count = geometry.index?.count ?? source.count;
    const determinant = transform?.determinant() ?? 1;
    if (!Number.isFinite(determinant) || determinant === 0)
      throw new Error('Invalid model transform');
    for (let triangle = 0; triangle < count; triangle += 3) {
      for (let corner = 0; corner < 3; corner += 1) {
        // A reflected instance keeps the orientation of its faces.
        const at =
          triangle + (determinant < 0 && corner > 0 ? 3 - corner : corner);
        point.fromBufferAttribute(source, geometry.index?.getX(at) ?? at);
        if (transform) point.applyMatrix4(transform);
        if (
          !validCoordinate(
            Math.max(Math.abs(point.x), Math.abs(point.y), Math.abs(point.z)),
          )
        )
          throw new Error('Invalid model coordinate');
        point.toArray(positions, offset);
        offset += 3;
      }
    }
  }

  const geometry = new BufferGeometry().setAttribute(
    'position',
    new BufferAttribute(positions, 3),
  );
  geometry.computeVertexNormals();
  return geometry;
};
