import { BufferAttribute, BufferGeometry, Matrix4 } from 'three';

import { decodePaint } from '../../plate/paint-codec';
import { painted, type PartPaint } from '../../plate/paint';

import {
  MAX_COORDINATE_MM,
  MAX_TRIANGLES,
  ModelLimitError,
  ModelReadError,
} from './import-limits';
import type {
  ImportedModifier,
  ImportedVolume,
  MeshPart,
  MeshReader,
} from './mesh-import';
import { LOCAL_FILE, ThreeMFArchive } from './three-mf-archive';
import {
  readProjectRoles,
  selectPrusaTriangles,
  ThreeMFRoleError,
  type ProjectRoles,
  type TriangleRange,
} from './three-mf-roles';
import { child, children, idOf, invalid } from './three-mf-xml';

const CORE = 'http://schemas.microsoft.com/3dmanufacturing/core/2015/02';
const PRODUCTION =
  'http://schemas.microsoft.com/3dmanufacturing/production/2015/06';
const MATERIAL =
  'http://schemas.microsoft.com/3dmanufacturing/material/2015/02';
const RELS = 'http://schemas.openxmlformats.org/package/2006/relationships';
const MODEL_REL =
  'http://schemas.microsoft.com/3dmanufacturing/2013/01/3dmodel';
const DEFAULT_MODEL = '3D/3dmodel.model';
const MAX_XML_TAGS = 1_400_000;
const MAX_VISITS = 50_000;
const MAX_DEPTH = 64;

const units = new Map([
  ['micron', 0.001],
  ['millimeter', 1],
  ['centimeter', 10],
  ['inch', 25.4],
  ['foot', 304.8],
  ['meter', 1000],
]);

const decimal = (text: string): number => {
  const value = Number(text);
  if (
    !/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/iu.test(text) ||
    !Number.isFinite(value)
  )
    throw invalid('invalid coordinate or transform');
  return value;
};

const transformOf = (element: Element, unit: number): Matrix4 => {
  const value = element.getAttribute('transform');
  if (value === null) return new Matrix4();
  const fields = value.trim().split(/\s+/u);
  if (fields.length !== 12) throw invalid('wrong transform length');
  const [
    a = 0,
    b = 0,
    c = 0,
    d = 0,
    e = 0,
    f = 0,
    g = 0,
    h = 0,
    i = 0,
    x = 0,
    y = 0,
    z = 0,
  ] = fields.map(decimal);

  // 3MF uses row vectors. Three.js uses column vectors.
  const matrix = new Matrix4().set(
    a,
    d,
    g,
    x * unit,
    b,
    e,
    h,
    y * unit,
    c,
    f,
    i,
    z * unit,
    0,
    0,
    0,
    1,
  );
  const determinant = matrix.determinant();
  if (!Number.isFinite(determinant) || determinant === 0)
    throw invalid('singular or non-finite transform');
  return matrix;
};

const packagePath = (base: string, target: string): string => {
  const path = decodeURIComponent(target);
  if (!path || path.startsWith('//') || /[:?#\\]/u.test(path))
    throw invalid('invalid model part path');
  const parts = path.startsWith('/') ? [] : base.split('/').slice(0, -1);
  for (const segment of path.split('/')) {
    if (!segment || segment === '.') continue;
    if (segment === '..') {
      if (!parts.pop()) throw invalid('invalid model part path');
    } else {
      parts.push(segment);
    }
  }
  return parts.join('/');
};

/** One object's mesh as read: what is printed, and its modifiers. */
interface ReadObject {
  geometry: BufferGeometry | null;
  modifiers: ImportedModifier[];
  /** The painting of the printed triangles, by their place in `geometry`. */
  paint?: PartPaint;
}

/**
 * The attributes PrusaSlicer writes support and seam painting in. Its reader
 * takes them by the name as written, prefix and all.
 */
const PAINT_ATTRIBUTES = [
  ['supports', 'slic3rpe:custom_supports'],
  ['seam', 'slic3rpe:custom_seam'],
] as const;

interface Model {
  unit: number;
  root: Element;
  objects: Map<number, Element>;
  meshes: Map<number, ReadObject>;
  roles?: ProjectRoles | undefined;
}

class ThreeMFReader {
  #archive: ThreeMFArchive;
  #models = new Map<string, Model>();
  #parts: MeshPart[] = [];
  #xmlTags = 0;
  #visits = 0;
  #triangles = 0;

  constructor(bytes: Uint8Array) {
    this.#archive = new ThreeMFArchive(bytes);
  }

  async #xml(path: string): Promise<Element | undefined> {
    const bytes = await this.#archive.read(path);
    if (!bytes) return undefined;
    const text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    if (text.includes('<!DOCTYPE'))
      throw invalid('XML document type declaration');
    // Bound the number of DOM nodes before creating the document.
    for (
      let at = text.indexOf('<');
      at !== -1;
      at = text.indexOf('<', at + 1)
    ) {
      this.#xmlTags += 1;
      if (this.#xmlTags > MAX_XML_TAGS)
        throw new ModelLimitError('3MF has too many XML elements');
    }
    const doc = new DOMParser().parseFromString(text, 'application/xml');
    // Chromium and Firefox put their XML errors in different namespaces.
    if (
      doc.getElementsByTagNameNS('http://www.w3.org/1999/xhtml', 'parsererror')
        .length ||
      doc.getElementsByTagNameNS(
        'http://www.mozilla.org/newlayout/xml/parsererror.xml',
        'parsererror',
      ).length
    )
      throw invalid('malformed XML');
    return doc.documentElement;
  }

  async #rootPath(): Promise<string> {
    const rels = await this.#xml('_rels/.rels');
    if (!rels) return DEFAULT_MODEL;
    if (rels.localName !== 'Relationships' || rels.namespaceURI !== RELS)
      throw invalid('missing package relationships');
    for (const rel of children(rels, 'Relationship')) {
      if (rel.getAttribute('Type') !== MODEL_REL) continue;
      if (rel.getAttribute('TargetMode') === 'External')
        throw invalid('external model part');
      return packagePath('', rel.getAttribute('Target') ?? '');
    }
    return DEFAULT_MODEL;
  }

  async #model(path: string): Promise<Model> {
    const key = path.toLowerCase();
    const cached = this.#models.get(key);
    if (cached) return cached;
    const root = await this.#xml(path);
    if (root?.localName !== 'model' || root.namespaceURI !== CORE)
      throw invalid('missing model part');
    const unit = units.get(root.getAttribute('unit') ?? 'millimeter');
    if (unit === undefined) throw invalid('unknown unit');
    const required = root.getAttribute('requiredextensions')?.trim();
    for (const prefix of required ? required.split(/\s+/u) : []) {
      const namespace = root.lookupNamespaceURI(prefix);
      if (namespace !== PRODUCTION && namespace !== MATERIAL)
        throw invalid('unsupported required extension');
    }
    const resources = child(root, 'resources');
    if (!resources) throw invalid('missing resources');
    const objects = new Map<number, Element>();
    for (const object of children(resources, 'object')) {
      const id = idOf(object, 'id');
      if (id === 0 || objects.has(id))
        throw invalid('duplicate or zero object ID');
      objects.set(id, object);
    }
    const model: Model = {
      unit,
      root,
      objects,
      meshes: new Map<number, ReadObject>(),
    };
    this.#models.set(key, model);
    return model;
  }

  #addMesh(model: Model, id: number, mesh: Element, transform: Matrix4): void {
    let read = model.meshes.get(id);
    if (read === undefined) {
      const triangles = child(mesh, 'triangles');
      const triangleCount = triangles?.childElementCount ?? 0;
      if (!triangles || !triangleCount) throw invalid('empty mesh');
      if (triangleCount > MAX_TRIANGLES)
        throw new ModelLimitError(
          '3MF has more than 300,000 triangles',
          'triangles',
        );
      const selection =
        model.roles?.kind === 'prusa'
          ? selectPrusaTriangles(model.roles.objects.get(id), triangleCount)
          : undefined;
      read = readMesh(mesh, triangles, model.unit, selection);
      model.meshes.set(id, read);
    }
    const { geometry, modifiers, paint } = read;
    if (!geometry) {
      // An object of modifiers alone prints nothing, so they go with it.
      for (const modifier of modifiers) modifier.geometry.dispose();
      read.modifiers = [];
      return;
    }

    this.#triangles +=
      (geometry.index?.count ?? geometry.getAttribute('position').count) / 3;
    if (this.#triangles > MAX_TRIANGLES)
      throw new ModelLimitError(
        '3MF has more than 300,000 triangles',
        'triangles',
      );
    const object =
      model.roles?.kind === 'prusa' ? model.roles.objects.get(id) : undefined;
    const settings = object?.settings ?? {};
    // The printed volumes, in the order their triangles follow each other in
    // the mesh read; each keeps its own name and settings.
    const solids = (object?.ranges ?? [])
      .filter((range) => range.printable)
      .map((range) => ({
        name: range.name,
        settings: range.settings,
        triangles: range.last - range.first + 1,
      }));
    const keepSolids =
      solids.length > 1 ||
      solids.some((solid) => Object.keys(solid.settings).length > 0);
    this.#parts.push({
      geometry,
      transform,
      ...(object?.name ? { name: object.name } : {}),
      ...(Object.keys(settings).length > 0 ? { settings } : {}),
      ...(modifiers.length > 0 ? { modifiers } : {}),
      ...(paint ? { paint } : {}),
      ...(keepSolids ? { solids } : {}),
      ...(object && (keepSolids || modifiers.length > 0)
        ? {
            order: volumeOrder(object.ranges),
          }
        : {}),
    });
  }

  async #visit(
    parentPath: string,
    parent: Model,
    ref: Element,
    parentTransform: Matrix4,
    ancestors: Set<Element>,
  ): Promise<void> {
    this.#visits += 1;
    if (this.#visits > MAX_VISITS || ancestors.size >= MAX_DEPTH)
      throw new ModelLimitError('3MF has too many component references');

    const target = ref.getAttributeNS(PRODUCTION, 'path');
    const path = target === null ? parentPath : packagePath(parentPath, target);
    const model = target === null ? parent : await this.#model(path);
    if (parent.roles?.kind === 'prusa' && model !== parent)
      throw new ThreeMFRoleError();
    const id = idOf(ref, 'objectid');
    const object = model.objects.get(id);
    if (!object || ancestors.has(object))
      throw invalid('missing or circular object reference');
    const type = object.getAttribute('type')?.trim() ?? 'model';
    if (['support', 'solidsupport', 'surface', 'other'].includes(type)) return;
    if (type !== 'model') throw new ThreeMFRoleError();

    let roles: Map<number, boolean> | undefined;
    if (ancestors.size === 0 && parent.roles?.kind === 'bambu') {
      roles = parent.roles.objects.get(id);
      if (!roles) throw new ThreeMFRoleError();
    }

    const transform = parentTransform
      .clone()
      .multiply(transformOf(ref, parent.unit));
    const mesh = child(object, 'mesh');
    const components = child(object, 'components');
    if (mesh && !components) {
      if (roles && roles.size !== 1) throw new ThreeMFRoleError();
      if (!roles || roles.values().next().value)
        this.#addMesh(model, id, mesh, transform);
    } else if (components && !mesh && child(components, 'component')) {
      ancestors.add(object);
      const seen = new Set<number>();
      for (const component of children(components, 'component')) {
        if (roles) {
          const id = idOf(component, 'objectid');
          const printable = roles.get(id);
          if (printable === undefined) throw new ThreeMFRoleError();
          seen.add(id);
          if (!printable) continue;
        }
        await this.#visit(path, model, component, transform, ancestors);
      }
      if (roles && seen.size !== roles.size) throw new ThreeMFRoleError();
      ancestors.delete(object);
    } else {
      throw invalid('object must contain a mesh or components');
    }
  }

  async read(): Promise<MeshPart[]> {
    try {
      const path = await this.#rootPath();
      if (!this.#archive.has(path))
        throw new ModelReadError('noModel', 'Invalid 3MF: missing model part');
      const model = await this.#model(path);
      model.roles = await readProjectRoles(
        (name) => this.#xml(name),
        (name) => this.#archive.has(name),
      );
      const build = child(model.root, 'build');
      if (!build) throw invalid('missing build');
      for (const item of children(build, 'item')) {
        const printable = item.getAttribute('printable')?.trim();
        if (printable === '0' || printable === 'false') continue;
        await this.#visit(path, model, item, new Matrix4(), new Set());
      }
      if (!this.#parts.length)
        throw new ModelReadError(
          'noPrintable',
          'Invalid 3MF: no printable build items',
        );
      return this.#parts;
    } catch (error) {
      for (const model of this.#models.values())
        for (const read of model.meshes.values()) {
          read.geometry?.dispose();
          for (const modifier of read.modifiers) modifier.geometry.dispose();
        }
      throw error;
    }
  }
}

/**
 * The volumes of an object in the order of its <volume> elements, the order
 * PrusaSlicer builds them in (3mf.cpp, _generate_volumes). Each is named by
 * its place among the printed volumes or among the modifiers, which are
 * read in the order of their triangles.
 */
const volumeOrder = (ranges: readonly TriangleRange[]): ImportedVolume[] => {
  let solids = 0;
  let modifiers = 0;
  return ranges
    .map((range) => ({
      config: range.config,
      volume: range.printable
        ? { kind: 'solid' as const, index: solids++ }
        : { kind: 'modifier' as const, index: modifiers++ },
    }))
    .sort((one, other) => one.config - other.config)
    .map((one) => one.volume);
};

/** The triangles from `first` to `last` of an indexed mesh, as a mesh of their own. */
const rangeGeometry = (
  position: Float32Array,
  index: Uint32Array,
  first: number,
  last: number,
): BufferGeometry => {
  const points = new Float32Array((last - first + 1) * 9);
  for (let corner = first * 3; corner < (last + 1) * 3; corner += 1) {
    const vertex = index[corner] ?? 0;
    points.set(
      position.subarray(vertex * 3, vertex * 3 + 3),
      (corner - first * 3) * 3,
    );
  }
  return new BufferGeometry().setAttribute(
    'position',
    new BufferAttribute(points, 3),
  );
};

const readMesh = (
  mesh: Element,
  triangles: Element,
  unit: number,
  selection: ReturnType<typeof selectPrusaTriangles> | undefined,
): ReadObject => {
  const triangleCount = triangles.childElementCount;
  const kept = selection?.count ?? triangleCount;
  const vertices = child(mesh, 'vertices');
  if (!vertices) throw invalid('missing vertices');
  const vertexCount = vertices.childElementCount;
  if (vertexCount > 3 * MAX_TRIANGLES)
    throw new ModelLimitError('3MF has too many vertices');
  const position = new Float32Array(vertexCount * 3);
  let at = 0;
  for (const vertex of children(vertices, 'vertex')) {
    for (const axis of ['x', 'y', 'z']) {
      const mm = decimal(vertex.getAttribute(axis)?.trim() ?? '') * unit;
      if (Math.abs(mm) > MAX_COORDINATE_MM)
        throw invalid('vertex outside coordinate range');
      position[at] = mm;
      at += 1;
    }
  }
  if (at !== position.length) throw invalid('invalid vertex element');

  // Every triangle is read, so a modifier's triangles are there to take.
  const all = new Uint32Array(triangleCount * 3);
  const index = new Uint32Array(kept * 3);
  at = 0;
  let next = 0;
  let triangleIndex = 0;
  // The painting PrusaSlicer reads, of the printed triangles alone; one that
  // does not read is left off, as the server would refuse it.
  const supports = new Map<number, string>();
  const seam = new Map<number, string>();
  const paintMaps = { supports, seam };
  for (const triangle of children(triangles, 'triangle')) {
    const printable = !selection || selection.mask[triangleIndex] === 1;
    if (printable && triangle.attributes.length > 3)
      for (const [tool, name] of PAINT_ATTRIBUTES) {
        const text = triangle.getAttribute(name);
        if (text && decodePaint(text)) paintMaps[tool].set(at / 3, text);
      }
    for (const corner of ['v1', 'v2', 'v3']) {
      const vertex = idOf(triangle, corner);
      if (vertex >= vertexCount) throw invalid('missing triangle vertex');
      all[next] = vertex;
      next += 1;
      if (!printable) continue;
      index[at] = vertex;
      at += 1;
    }
    triangleIndex += 1;
  }
  if (at !== index.length || triangleIndex !== triangleCount)
    throw invalid('invalid triangle element');

  const modifiers: ImportedModifier[] = (selection?.ranges ?? []).flatMap(
    (range) =>
      range.modifier
        ? [
            {
              name: range.name || range.modifier,
              type: range.modifier,
              geometry: rangeGeometry(position, all, range.first, range.last),
              settings:
                range.modifier === 'ParameterModifier' ? range.settings : {},
            },
          ]
        : [],
  );
  if (kept === 0) return { geometry: null, modifiers };
  const paint = painted(paintMaps) ? paintMaps : undefined;

  if (kept !== triangleCount) {
    // Use only the vertices of printable triangles so dropped volumes cannot
    // affect the bounds of an imported part.
    const compact = new Float32Array(index.length * 3);
    index.forEach((vertex, corner) => {
      compact.set(position.subarray(vertex * 3, vertex * 3 + 3), corner * 3);
    });
    return {
      geometry: new BufferGeometry().setAttribute(
        'position',
        new BufferAttribute(compact, 3),
      ),
      modifiers,
      ...(paint ? { paint } : {}),
    };
  }

  return {
    geometry: new BufferGeometry()
      .setAttribute('position', new BufferAttribute(position, 3))
      .setIndex(new BufferAttribute(index, 1)),
    modifiers,
    ...(paint ? { paint } : {}),
  };
};

export const threeMFReader: MeshReader = {
  matches: (bytes) =>
    bytes.length >= 4 &&
    new DataView(bytes.buffer, bytes.byteOffset, 4).getUint32(0, true) ===
      LOCAL_FILE,
  // Bytes that do not open as a ZIP archive are not a 3MF.
  mismatch: () => 'damaged',
  read: async (bytes) => ({
    parts: await new ThreeMFReader(bytes).read(),
    preservePlacement: true,
  }),
};
