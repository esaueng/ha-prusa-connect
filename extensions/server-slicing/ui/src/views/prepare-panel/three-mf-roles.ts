import {
  MODIFIER_TYPES,
  type ModifierType,
  type Settings,
} from '../../plate/part';
import { ModelLimitError } from './import-limits';
import { children, idOf } from './three-mf-xml';

const PRUSA = 'Metadata/Slic3r_PE_model.config';
const BAMBU = 'Metadata/model_settings.config';
const PRUSA_3 = 'Metadata/PrusaSlicer3_project.json';

const prusaTypes = new Map([
  ['ModelPart', true],
  ['NegativeVolume', false],
  ['ParameterModifier', false],
  ['SupportBlocker', false],
  ['SupportEnforcer', false],
]);
const bambuTypes = new Map([
  ['normal_part', true],
  ['negative_part', false],
  ['modifier_part', false],
  ['support_blocker', false],
  ['support_enforcer', false],
]);

export interface TriangleRange {
  first: number;
  last: number;
  printable: boolean;
  /** What a volume that is not printed does. */
  modifier?: ModifierType | undefined;
  name: string;
  settings: Settings;
  /** The volume's place among the object's <volume> elements, from 0. */
  config: number;
}

/** One object of a PrusaSlicer project: its name, settings and volumes. */
export interface PrusaObject {
  name: string;
  settings: Settings;
  ranges: TriangleRange[];
}

export type ProjectRoles =
  | { kind: 'prusa'; objects: Map<number, PrusaObject> }
  | { kind: 'bambu'; objects: Map<number, Map<number, boolean>> };

export class ThreeMFRoleError extends Error {
  constructor() {
    super('Could not determine the 3MF part roles');
  }
}

/**
 * The entries of a volume that PrusaSlicer reads as facts about the volume,
 * never as a setting (`3mf.cpp`, `_generate_volumes`).
 */
const VOLUME_FACTS = new Set([
  'name',
  'modifier',
  'volume_type',
  'matrix',
  'source_file',
  'source_object_id',
  'source_volume_id',
  'source_offset_x',
  'source_offset_y',
  'source_offset_z',
  'source_in_inches',
  'source_in_meters',
  'source_is_builtin_volume',
]);

/** The settings of an object or a volume: every entry that is not a fact. */
const settingsOf = (element: Element, facts: ReadonlySet<string>): Settings => {
  const settings: Record<string, string> = {};
  for (const meta of children(element, 'metadata')) {
    const key = meta.getAttribute('key');
    if (key === null || facts.has(key)) continue;
    settings[key] = meta.getAttribute('value') ?? '';
  }
  return settings;
};

const nameOf = (element: Element): string => {
  for (const meta of children(element, 'metadata'))
    if (meta.getAttribute('key') === 'name')
      return meta.getAttribute('value') ?? '';
  return '';
};

const prusaRole = (volume: Element): ModifierType | undefined => {
  let kind: string | undefined;
  let modifier: string | undefined;
  for (const meta of children(volume, 'metadata')) {
    const key = meta.getAttribute('key');
    const value = meta.getAttribute('value')?.trim() ?? '';
    if (key === 'volume_type') {
      if (kind !== undefined) throw new ThreeMFRoleError();
      kind = value;
    }
    if (key === 'modifier') {
      if (modifier !== undefined) throw new ThreeMFRoleError();
      modifier = value;
    }
  }

  // Older PrusaSlicer versions mark modifier volumes with a boolean key.
  if (modifier !== undefined && modifier !== '0' && modifier !== '1')
    throw new ThreeMFRoleError();
  const type = kind ?? (modifier === '1' ? 'ParameterModifier' : 'ModelPart');
  const printable = prusaTypes.get(type);
  if (printable === undefined) throw new ThreeMFRoleError();
  if (printable && modifier !== '1') return undefined;
  return type === 'ModelPart'
    ? 'ParameterModifier'
    : MODIFIER_TYPES.find((one) => one === type);
};

const prusaObject = (object: Element): PrusaObject => ({
  name: nameOf(object),
  settings: settingsOf(object, new Set(['name'])),
  ranges: Array.from(children(object, 'volume'), (volume, config) => {
    const modifier = prusaRole(volume);
    return {
      config,
      first: idOf(volume, 'firstid'),
      last: idOf(volume, 'lastid'),
      printable: modifier === undefined,
      modifier,
      name: nameOf(volume),
      settings: settingsOf(volume, VOLUME_FACTS),
    };
  }).sort((one, other) => one.first - other.first),
});

const bambuParts = (object: Element): Map<number, boolean> => {
  const parts = new Map<number, boolean>();
  for (const part of children(object, 'part')) {
    const id = idOf(part, 'id');
    const printable = bambuTypes.get(part.getAttribute('subtype') ?? '');
    if (printable === undefined || parts.has(id)) throw new ThreeMFRoleError();
    parts.set(id, printable);
  }
  return parts;
};

const objectsOf = <T>(
  root: Element,
  rolesOf: (object: Element) => T,
): Map<number, T> => {
  const objects = new Map<number, T>();
  for (const object of children(root, 'object')) {
    const id = idOf(object, 'id');
    if (objects.has(id)) throw new ThreeMFRoleError();
    objects.set(id, rolesOf(object));
  }
  return objects;
};

export const readProjectRoles = async (
  readXML: (name: string) => Promise<Element | undefined>,
  has: (name: string) => boolean,
): Promise<ProjectRoles | undefined> => {
  const prusa = has(PRUSA);
  const bambu = has(BAMBU);
  if (has(PRUSA_3) || (prusa && bambu)) throw new ThreeMFRoleError();
  if (!prusa && !bambu) return undefined;

  try {
    const root = await readXML(prusa ? PRUSA : BAMBU);
    if (root?.localName !== 'config' || root.namespaceURI !== null)
      throw new ThreeMFRoleError();
    return prusa
      ? { kind: 'prusa', objects: objectsOf(root, prusaObject) }
      : { kind: 'bambu', objects: objectsOf(root, bambuParts) };
  } catch (error) {
    if (error instanceof ModelLimitError) throw error;
    throw new ThreeMFRoleError();
  }
};

export const selectPrusaTriangles = (
  object: PrusaObject | undefined,
  triangles: number,
): { mask: Uint8Array; count: number; ranges: readonly TriangleRange[] } => {
  if (!object) throw new ThreeMFRoleError();
  const { ranges } = object;
  const mask = new Uint8Array(triangles);
  let next = 0;
  let count = 0;
  for (const { first, last, printable } of ranges) {
    if (first !== next || last < first || last >= triangles)
      throw new ThreeMFRoleError();
    next = last + 1;
    if (printable) {
      mask.fill(1, first, next);
      count += next - first;
    }
  }
  if (next !== triangles) throw new ThreeMFRoleError();
  return { mask, count, ranges };
};
