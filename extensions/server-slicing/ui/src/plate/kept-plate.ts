// The plate as the browser keeps it between visits, so a reload, or a visit
// to another tab of the page, puts back the parts the person left.
//
// A record holds the parts with their places, turns, scales, settings,
// modifiers and painting, and names each mesh by an id. The meshes are kept
// apart from it: a part's mesh never changes once it is on the plate, so a
// move writes the small record and not the mesh again. A record is read back
// only when every field has the shape this file writes, so a damaged or older
// record is left out and never draws a broken plate.
import {
  BufferAttribute,
  BufferGeometry,
  Matrix4,
  type TypedArray,
} from 'three';

import type { PartPaint } from './paint';
import {
  MODIFIER_SHAPES,
  MODIFIER_TYPES,
  type Modifier,
  type ModifierShape,
  type ModifierType,
  type Part,
  type PartSize,
  type Settings,
  type Solid,
  type VolumeKey,
} from './part';

/** The shape of the record this file writes. A record of another is left out. */
export const KEPT_PLATE_VERSION = 1;

/** One attribute of a mesh, such as its positions, as three.js holds it. */
export interface KeptAttribute {
  readonly array: TypedArray;
  readonly itemSize: number;
  readonly normalized: boolean;
}

/** A mesh by its attributes and its index. */
export interface KeptMesh {
  readonly attributes: Readonly<Record<string, KeptAttribute>>;
  readonly index?: TypedArray;
}

export interface KeptModifier {
  readonly id: string;
  readonly name: string;
  readonly type: ModifierType;
  readonly shape: ModifierShape;
  readonly mesh: string;
  readonly matrix: readonly number[];
  readonly settings: Settings;
}

export interface KeptPart {
  readonly id: string;
  readonly name: string;
  readonly origin?: string;
  readonly mesh: string;
  readonly rotation: readonly number[];
  readonly local: readonly number[];
  readonly size: PartSize;
  readonly x: number;
  readonly y: number;
  readonly z: number;
  readonly scales: readonly [number, number, number];
  readonly settings: Settings;
  readonly modifiers: readonly KeptModifier[];
  readonly solids?: readonly Solid[];
  readonly order?: readonly VolumeKey[];
  readonly paint?: PartPaint;
}

export interface KeptPlate {
  readonly version: typeof KEPT_PLATE_VERSION;
  /**
   * The model in Storage the page was opened on, as `<storage>:<path>`. A page
   * opened on another model starts from that model and not from this plate.
   */
  readonly source?: string;
  readonly parts: readonly KeptPart[];
}

/** The mesh of a geometry, sharing its arrays. */
export const keptMeshOf = (geometry: BufferGeometry): KeptMesh => {
  const attributes: Record<string, KeptAttribute> = {};
  for (const [name, attribute] of Object.entries(geometry.attributes)) {
    if (!(attribute instanceof BufferAttribute)) continue;
    attributes[name] = {
      array: attribute.array,
      itemSize: attribute.itemSize,
      normalized: attribute.normalized,
    };
  }
  return {
    attributes,
    ...(geometry.index ? { index: geometry.index.array } : {}),
  };
};

/**
 * The record of a plate. `meshId` names each mesh, the same id for the same
 * mesh every time, so two parts that share a mesh share its id.
 */
export const keptPlateOf = (
  parts: readonly Part[],
  meshId: (geometry: BufferGeometry) => string,
  source?: string,
): KeptPlate => ({
  version: KEPT_PLATE_VERSION,
  ...(source === undefined ? {} : { source }),
  parts: parts.map((part) => ({
    id: part.id,
    name: part.name,
    ...(part.origin === undefined ? {} : { origin: part.origin }),
    mesh: meshId(part.geometry),
    rotation: [...part.rotation.elements],
    local: [...part.local.elements],
    size: part.size,
    x: part.x,
    y: part.y,
    z: part.z,
    scales: part.scales,
    settings: part.settings,
    modifiers: part.modifiers.map((modifier) => ({
      id: modifier.id,
      name: modifier.name,
      type: modifier.type,
      shape: modifier.shape,
      mesh: meshId(modifier.geometry),
      matrix: [...modifier.matrix.elements],
      settings: modifier.settings,
    })),
    ...(part.solids ? { solids: part.solids } : {}),
    ...(part.order ? { order: part.order } : {}),
    ...(part.paint ? { paint: part.paint } : {}),
  })),
});

/** Every mesh id a record names, each once. */
export const meshIdsOf = (plate: KeptPlate): string[] => [
  ...new Set(
    plate.parts.flatMap((part) => [
      part.mesh,
      ...part.modifiers.map((modifier) => modifier.mesh),
    ]),
  ),
];

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const isNumber = (value: unknown): value is number =>
  typeof value === 'number' && Number.isFinite(value);

const isMatrix = (value: unknown): value is number[] =>
  Array.isArray(value) && value.length === 16 && value.every(isNumber);

const isSettings = (value: unknown): value is Settings =>
  isObject(value) &&
  Object.values(value).every((one) => typeof one === 'string');

const isTyped = (value: unknown): value is TypedArray =>
  ArrayBuffer.isView(value) && !(value instanceof DataView);

const isPaintMap = (value: unknown): value is ReadonlyMap<number, string> =>
  value instanceof Map &&
  [...value].every(
    ([triangle, code]) =>
      Number.isInteger(triangle) && typeof code === 'string',
  );

const isSolid = (value: unknown): value is Solid =>
  isObject(value) &&
  typeof value.name === 'string' &&
  isSettings(value.settings) &&
  Number.isInteger(value.first) &&
  Number.isInteger(value.last);

const isVolumeKey = (value: unknown): value is VolumeKey =>
  isObject(value) &&
  ((value.kind === 'solid' && Number.isInteger(value.index)) ||
    (value.kind === 'modifier' && typeof value.id === 'string'));

const PART_ID = /^part-\d+$/u;
const MODIFIER_ID = /^modifier-\d+$/u;

const isModifier = (value: unknown): value is KeptModifier =>
  isObject(value) &&
  typeof value.id === 'string' &&
  MODIFIER_ID.test(value.id) &&
  typeof value.name === 'string' &&
  MODIFIER_TYPES.includes(value.type as ModifierType) &&
  (value.shape === 'mesh' ||
    MODIFIER_SHAPES.includes(
      value.shape as (typeof MODIFIER_SHAPES)[number],
    )) &&
  typeof value.mesh === 'string' &&
  isMatrix(value.matrix) &&
  isSettings(value.settings);

const isPart = (value: unknown): value is KeptPart =>
  isObject(value) &&
  typeof value.id === 'string' &&
  PART_ID.test(value.id) &&
  typeof value.name === 'string' &&
  (value.origin === undefined || typeof value.origin === 'string') &&
  typeof value.mesh === 'string' &&
  isMatrix(value.rotation) &&
  isMatrix(value.local) &&
  isObject(value.size) &&
  isNumber(value.size.halfX) &&
  isNumber(value.size.halfY) &&
  isNumber(value.size.height) &&
  isNumber(value.x) &&
  isNumber(value.y) &&
  isNumber(value.z) &&
  Array.isArray(value.scales) &&
  value.scales.length === 3 &&
  value.scales.every(isNumber) &&
  isSettings(value.settings) &&
  Array.isArray(value.modifiers) &&
  value.modifiers.every(isModifier) &&
  (value.solids === undefined ||
    (Array.isArray(value.solids) && value.solids.every(isSolid))) &&
  (value.order === undefined ||
    (Array.isArray(value.order) && value.order.every(isVolumeKey))) &&
  (value.paint === undefined ||
    (isObject(value.paint) &&
      isPaintMap(value.paint.supports) &&
      isPaintMap(value.paint.seam)));

/** The record, when it has the shape this file writes, with unique ids. */
export const readKeptPlate = (value: unknown): KeptPlate | undefined => {
  if (
    !isObject(value) ||
    value.version !== KEPT_PLATE_VERSION ||
    (value.source !== undefined && typeof value.source !== 'string') ||
    !Array.isArray(value.parts) ||
    !value.parts.every(isPart)
  )
    return undefined;
  // A part's id is its own on the plate. A modifier's is its own within its
  // part, because a copy of a part keeps the ids of its modifiers.
  const unique = (ids: readonly string[]): boolean =>
    new Set(ids).size === ids.length;
  if (
    !unique(value.parts.map((part) => part.id)) ||
    !value.parts.every((part) =>
      unique(part.modifiers.map((modifier) => modifier.id)),
    )
  )
    return undefined;
  return value as unknown as KeptPlate;
};

/** The mesh, when it has the shape this file writes: whole triangles, in range. */
export const readKeptMesh = (value: unknown): KeptMesh | undefined => {
  if (!isObject(value) || !isObject(value.attributes)) return undefined;
  const position = value.attributes.position;
  if (!isObject(position)) return undefined;
  for (const attribute of Object.values(value.attributes))
    if (
      !isObject(attribute) ||
      !isTyped(attribute.array) ||
      !Number.isInteger(attribute.itemSize) ||
      (attribute.itemSize as number) < 1 ||
      attribute.array.length % (attribute.itemSize as number) !== 0 ||
      typeof attribute.normalized !== 'boolean'
    )
      return undefined;
  if (position.itemSize !== 3) return undefined;
  const count = (position.array as TypedArray).length / 3;
  const index = value.index;
  if (index !== undefined) {
    if (!isTyped(index) || index.length % 3 !== 0 || index.length === 0)
      return undefined;
    for (const corner of index)
      if (!Number.isInteger(corner) || corner < 0 || corner >= count)
        return undefined;
  } else if (count === 0 || count % 3 !== 0) return undefined;
  return value as unknown as KeptMesh;
};

const geometryOf = (mesh: KeptMesh): BufferGeometry => {
  const geometry = new BufferGeometry();
  for (const [name, attribute] of Object.entries(mesh.attributes))
    geometry.setAttribute(
      name,
      new BufferAttribute(
        attribute.array,
        attribute.itemSize,
        attribute.normalized,
      ),
    );
  if (mesh.index) geometry.setIndex(new BufferAttribute(mesh.index, 1));
  return geometry;
};

/**
 * The parts of a record, built on the meshes read with it, and the id of
 * each mesh built. Undefined when the record names a mesh that was not read.
 */
export const partsOfKept = (
  plate: KeptPlate,
  meshes: ReadonlyMap<string, KeptMesh>,
): { parts: Part[]; ids: Map<BufferGeometry, string> } | undefined => {
  const built = new Map<string, BufferGeometry>();
  const ids = new Map<BufferGeometry, string>();
  const meshOf = (id: string): BufferGeometry | undefined => {
    const held = built.get(id);
    if (held) return held;
    const mesh = meshes.get(id);
    if (!mesh) return undefined;
    const geometry = geometryOf(mesh);
    built.set(id, geometry);
    ids.set(geometry, id);
    return geometry;
  };
  const parts: Part[] = [];
  for (const kept of plate.parts) {
    const geometry = meshOf(kept.mesh);
    const modifiers: Modifier[] = [];
    for (const modifier of kept.modifiers) {
      const mesh = meshOf(modifier.mesh);
      if (!mesh) break;
      modifiers.push({
        id: modifier.id,
        name: modifier.name,
        type: modifier.type,
        shape: modifier.shape,
        geometry: mesh,
        matrix: new Matrix4().fromArray(modifier.matrix),
        settings: modifier.settings,
      });
    }
    if (!geometry || modifiers.length !== kept.modifiers.length) {
      for (const one of built.values()) one.dispose();
      return undefined;
    }
    parts.push({
      id: kept.id,
      name: kept.name,
      ...(kept.origin === undefined ? {} : { origin: kept.origin }),
      geometry,
      rotation: new Matrix4().fromArray(kept.rotation),
      local: new Matrix4().fromArray(kept.local),
      size: kept.size,
      x: kept.x,
      y: kept.y,
      z: kept.z,
      scales: kept.scales,
      settings: kept.settings,
      modifiers,
      ...(kept.solids ? { solids: kept.solids } : {}),
      ...(kept.order ? { order: kept.order } : {}),
      ...(kept.paint ? { paint: kept.paint } : {}),
    });
  }
  return { parts, ids };
};

/** Frees the meshes of parts read back that the plate did not take. */
export const freeParts = (parts: readonly Part[]): void => {
  for (const part of parts) {
    part.geometry.dispose();
    for (const modifier of part.modifiers) modifier.geometry.dispose();
  }
};
