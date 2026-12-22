// The parts on the build plate, which of them are selected, and the steps
// Undo walks back and Redo walks forward again. A class, because the workspace and each of its controls
// read one plate (svelte-5.md). Parts are replaced whole on every change and
// never edited in place, so a snapshot for Undo or Redo is the array itself. Each
// part is one object of the project the plate is sliced as, with its own
// settings and modifiers.
import { Matrix3, Matrix4, Vector3, type BufferGeometry } from 'three';

import type { STLBed } from '../api';
import { MAX_PLATE_TRIANGLES } from '../views/prepare-panel/import-limits';
import {
  combineParts,
  type ImportedMesh,
  type ImportedSolid,
  type ImportedVolume,
  type MeshPart,
} from '../views/prepare-panel/mesh-import';
import { arrange, ARRANGE_GAP_MM, ARRANGE_GROW, findFree } from './arrange';
import { grown, outlineOf, outlinesMeet, shadowsMeet } from './outline';
import {
  NO_PAINT,
  painted,
  type PartPaint,
  type PaintTool,
  withPaint,
} from './paint';
import { faceNormal, layFlatRotation } from './lay-flat';
import {
  cornersOf,
  cutMesh,
  type CutRefusal,
  geometryOf,
  shellsOf,
} from './mesh-cut';
import {
  paintFrom,
  solidIndex,
  solidsFrom,
  standingLike,
  volumesOfPiece,
} from './pieces';
import {
  centred,
  firstMatrix,
  matrixFor,
  type ModifierBox,
  shapeGeometry,
  validBox,
} from './modifiers';
import {
  settingOf,
  type SettingId,
  validValue,
  without,
} from './object-settings';
import {
  bedCentre,
  footprintOf,
  insideBed,
  type Modifier,
  type ModifierShape,
  MODIFIER_SHAPES,
  type ModifierType,
  MODIFIER_TYPES,
  orient,
  type Rect,
  rotated,
  type Settings,
  type Solid,
  triangleCount,
  type VolumeKey,
  type Part,
  worldMatrix,
} from './part';
import {
  axisTurn,
  type Axis,
  AXES,
  mirroredOn,
  stretchedTo,
  stretchScales,
  type Triple,
  turnedBy,
  validScales,
} from './transforms';

export { SCALE_PERCENT } from './transforms';

export type PlateMode =
  'move' | 'rotate' | 'scale' | 'layflat' | 'cut' | 'measure' | 'paint';

export const PLATE_MODES: readonly PlateMode[] = [
  'move',
  'rotate',
  'scale',
  'layflat',
  'cut',
  'measure',
  'paint',
];

/** The step Arrange turns parts by when it may turn them, in degrees. */
export const ARRANGE_TURN_DEGREES = 45;

/** How many steps Undo keeps. */
export const UNDO_STEPS = 50;

const QUARTER_TURN = new Matrix4().makeRotationZ(Math.PI / 2);

/**
 * One step of a drag of the transform handles, from where the drag began: a
 * move on the bed in mm, a turn about the middle of the part, or a scale of
 * each axis of its mesh.
 */
export type PartChange =
  | { readonly kind: 'move'; readonly by: Triple }
  | { readonly kind: 'turn'; readonly by: Matrix4 }
  | { readonly kind: 'stretch'; readonly by: Triple };

/** Where a part is typed to stand: the middle of its footprint, and its lift. */
export interface PartPlace {
  readonly x?: number;
  readonly y?: number;
  readonly z?: number;
}

/** The farthest a typed place may be from the bed, in mm on every axis. */
export const PLACE_LIMIT_MM = 10_000;

/** The sides of a cut that stay on the plate. */
export type CutKeep = 'above' | 'below' | 'both';
export const CUT_KEEPS: readonly CutKeep[] = ['above', 'below', 'both'];

/** A plane on the bed: a point of it, and the way its upper side faces. */
export interface BedPlane {
  readonly point: Triple;
  readonly normal: Triple;
}

/** What a cut did, or why it did nothing. */
export type CutOutcome =
  | {
      readonly kind: 'cut';
      readonly parts: readonly string[];
      /** The painted triangles the plane split, which lost their painting. */
      readonly unpainted: number;
    }
  | {
      readonly kind: 'refused';
      readonly reason: CutRefusal | AddRefusal | 'noPart';
    };

/** How a part is split: into objects of its own, or into parts of one object. */
export type SplitInto = 'objects' | 'parts';

const sameScales = (a: Triple, b: Triple): boolean =>
  a[0] === b[0] && a[1] === b[1] && a[2] === b[2];

/** Why parts were not added. */
export type AddRefusal = 'tooManyTriangles';

/** The longest name an object or a modifier takes, in characters. */
export const MAX_NAME = 120;

/** One modifier of one part, as the selection and the editors name it. */
export interface ModifierRef {
  readonly part: string;
  readonly modifier: string;
}

/** What a setting is changed on: an object, or one modifier of it. */
export interface SettingTarget {
  readonly part: string;
  readonly modifier?: string;
}

/**
 * The runs of triangles of a part's printed volumes. Runs that do not add up
 * to the mesh, which no reader writes, are dropped and the mesh is one volume.
 */
const solidsOf = (
  solids: readonly ImportedSolid[] | undefined,
  triangles: number,
): { solids?: readonly Solid[] } => {
  if (!solids || solids.length === 0) return {};
  let first = 0;
  const out: Solid[] = [];
  for (const solid of solids) {
    out.push({
      name: solid.name,
      settings: solid.settings,
      first,
      last: first + solid.triangles - 1,
    });
    first += solid.triangles;
  }
  return first === triangles ? { solids: out } : {};
};

/**
 * The order of a part's volumes from the kinds a reader gives, in the
 * project's order. Kinds that do not count up to the volumes, which no
 * reader writes, are dropped and the part takes the plain order.
 */
const orderOf = (
  read: readonly ImportedVolume[] | undefined,
  solids: number,
  modifiers: readonly Modifier[],
): { order?: readonly VolumeKey[] } => {
  if (!read) return {};
  const order: VolumeKey[] = [];
  for (const volume of read) {
    if (volume.kind === 'solid') {
      if (volume.index >= solids) return {};
      order.push({ kind: 'solid', index: volume.index });
      continue;
    }
    const id = modifiers[volume.index]?.id;
    if (id === undefined) return {};
    order.push({ kind: 'modifier', id });
  }
  return order.length === solids + modifiers.length ? { order } : {};
};

/** The name a project gives an object, or the file's when it gives none. */
/**
 * The painting a read volume brings, and whether it was left out. A
 * transform that mirrors writes each triangle's corners in another order,
 * which the painting does not follow, so a mirrored volume's painting is left
 * out, both tools. Each volume is read with its own transform, so one
 * mirrored volume costs no other volume its painting.
 */
const paintOf = (
  source: MeshPart | undefined,
): { paint: Part['paint']; dropped: boolean } => {
  const paint = source?.paint;
  if (!painted(paint) || !paint) return { paint: undefined, dropped: false };
  if ((source.transform?.determinant() ?? 1) < 0)
    return { paint: undefined, dropped: true };
  return { paint, dropped: false };
};

/** The part with other painting, or with none. */
const repainted = (part: Part, paint: PartPaint | undefined): Part => {
  const next: Part = { ...part };
  if (paint) return { ...next, paint };
  Reflect.deleteProperty(next, 'paint');
  return next;
};

const nameOf = (named: string | undefined, file: string): string => {
  const clean = named?.trim().slice(0, MAX_NAME) ?? '';
  return clean === '' ? file : clean;
};

/** Every triangle a part draws and the project carries, modifiers included. */
const partTriangles = (part: Part): number =>
  part.modifiers.reduce(
    (total, modifier) => total + triangleCount(modifier.geometry),
    triangleCount(part.geometry),
  );

const trianglesOf = (parts: readonly Part[]): number =>
  parts.reduce((total, part) => total + partTriangles(part), 0);

/** True when two lists hold the same parts, standing in the same way. */
const samePlate = (a: readonly Part[], b: readonly Part[]): boolean =>
  a.length === b.length &&
  a.every((part, at) => {
    const other = b[at];
    return (
      other !== undefined &&
      (part === other ||
        (part.id === other.id &&
          part.geometry === other.geometry &&
          part.x === other.x &&
          part.y === other.y &&
          part.z === other.z &&
          sameScales(part.scales, other.scales) &&
          part.name === other.name &&
          part.settings === other.settings &&
          part.modifiers === other.modifiers &&
          part.solids === other.solids &&
          part.order === other.order &&
          part.paint === other.paint &&
          part.rotation.equals(other.rotation)))
    );
  });

/**
 * Two parts whose boxes overlap in all three directions and whose shadows on
 * the bed share some area, read from their triangles, so an L-shaped part
 * with another in its corner does not count. The outlines rule most pairs
 * out first.
 */
const collide = (a: Part, b: Part): boolean => {
  const ra = footprintOf(a);
  const rb = footprintOf(b);
  return (
    ra.minX < rb.maxX &&
    rb.minX < ra.maxX &&
    ra.minY < rb.maxY &&
    rb.minY < ra.maxY &&
    a.z < b.z + b.size.height &&
    b.z < a.z + a.size.height &&
    outlinesMeet(outlineOf(a), [a.x, a.y], outlineOf(b), [b.x, b.y]) &&
    shadowsMeet(a, [a.x, a.y], b, [b.x, b.y])
  );
};

const movedBy = (
  part: Part,
  by: readonly [number, number] | undefined,
): Part => (by ? { ...part, x: part.x + by[0], y: part.y + by[1] } : part);

/**
 * How far a plate moves to go from the middle of one bed to the middle of
 * another: only when a part stands outside the new bed and every part fits
 * once moved. Parts that fit as they are stay where they were put.
 */
const shiftOnto = (
  parts: readonly Part[],
  before: STLBed | undefined,
  bed: STLBed,
): readonly [number, number] | undefined => {
  if (!before || parts.every((part) => insideBed(part, bed))) return undefined;
  const [fromX, fromY] = bedCentre(before);
  const [toX, toY] = bedCentre(bed);
  const by = [toX - fromX, toY - fromY] as const;
  return parts.every((part) => insideBed(movedBy(part, by), bed))
    ? by
    : undefined;
};

/**
 * Where a part goes that the bed has no room for: the nearest free spot
 * beside the bed, so it is seen apart from the others and marked as outside.
 */
const besideBed = (
  size: Part['size'],
  taken: readonly Rect[],
  bed: STLBed,
): [number, number] => {
  const start = bed.max_x + size.halfX + ARRANGE_GAP_MM;
  const right = Math.max(
    start,
    ...taken
      .filter((rect) => rect.maxX > bed.max_x)
      .map((rect) => rect.maxX + size.halfX + ARRANGE_GAP_MM),
  );
  return [right, bedCentre(bed)[1]];
};

export class Plate {
  #parts = $state.raw<readonly Part[]>([]);
  #selected = $state.raw<readonly string[]>([]);
  /** The part pressed last, whose settings are edited while it is selected. */
  #focus = $state<string>();
  #history = $state.raw<readonly (readonly Part[])[]>([]);
  /** The steps Undo took back, the last one first to come again. */
  #future = $state.raw<readonly (readonly Part[])[]>([]);
  #mode = $state<PlateMode>('move');
  #modifier = $state.raw<ModifierRef | undefined>(undefined);
  /** The parts the 3D view leaves out. It changes nothing the slicer reads. */
  #hidden = $state.raw<readonly string[]>([]);
  readonly #bedOf: () => STLBed | undefined;
  #outside = $derived.by(() => {
    const bed = this.#bedOf();
    return this.#parts
      .filter((part) => !bed || !insideBed(part, bed))
      .map((part) => part.id);
  });
  /**
   * The parts as they stand while no drag is open. The overlap warning reads
   * the triangles of the parts, too slow to run on every step of a drag, so
   * it waits for the drag to end.
   */
  #resting = $state.raw<readonly Part[]>([]);
  #overlapping = $derived.by(() => {
    const parts = this.#resting;
    const hit = parts.map(() => false);
    for (const [at, part] of parts.entries())
      for (const [other, them] of parts.slice(at + 1).entries())
        if (collide(part, them)) {
          hit[at] = true;
          hit[at + 1 + other] = true;
        }
    return parts.filter((_, at) => hit[at]).map((part) => part.id);
  });
  #gesture: { before: readonly Part[]; modifier?: ModifierRef } | undefined;
  #revision = $state(0);
  /** The highest number given to a plate so far. */
  #lastRevision = 0;
  /**
   * The number of each plate the store has held. Undo and Redo put back the
   * very list they recorded, so the plate gets its own number again and a
   * slice made of it is found again.
   */
  readonly #revisions = new WeakMap<readonly Part[], number>();
  #next = 1;
  /**
   * The number of the next modifier. Modifier ids are never used twice, so a
   * modifier added after another was deleted never takes the deleted one's
   * place in its part's order of volumes.
   */
  #nextModifier = 1;
  #mirrorDropped = 0;
  /** The parts added while no bed was known, which wait for a place on one. */
  #adrift: readonly string[] = [];
  /** The bed the parts were last placed for. */
  #settledOn: STLBed | undefined;
  /** Every mesh the plate took, so dispose frees one that only Undo held. */
  readonly #meshes: BufferGeometry[] = [];

  /**
   * `bedOf` answers the print volume the parts must stand in. It is read
   * where it is needed, so a plate follows the printer the page has chosen.
   */
  constructor(bedOf: () => STLBed | undefined) {
    this.#bedOf = bedOf;
  }

  /** Read-only by design: every change goes through a method that records Undo. */
  get parts(): readonly Part[] {
    return this.#parts;
  }

  /** The ids of the selected parts, in the order they were selected. */
  get selected(): readonly string[] {
    return this.#selected;
  }

  get selection(): readonly Part[] {
    return this.#parts.filter((part) => this.#selected.includes(part.id));
  }

  /**
   * The part whose settings are edited: the one pressed last while it is
   * selected, or the one part selected. A press on a part of a selection
   * keeps the selection, so it can be dragged whole, and still edits that
   * part.
   */
  get editing(): string | undefined {
    if (this.#focus !== undefined && this.#selected.includes(this.#focus))
      return this.#focus;
    return this.#selected.length === 1 ? this.#selected[0] : undefined;
  }

  /** The parts that stand outside the print volume, or every part without one. */
  get outside(): readonly string[] {
    return this.#outside;
  }

  /**
   * The parts whose boxes overlap another part's, at the same height. A box is
   * wider than an outline, so this is a warning and the plate still prints.
   */
  get overlapping(): readonly string[] {
    return this.#overlapping;
  }

  get bed(): STLBed | undefined {
    return this.#bedOf();
  }

  get mode(): PlateMode {
    return this.#mode;
  }

  set mode(value: PlateMode) {
    if (PLATE_MODES.includes(value)) this.#mode = value;
  }

  /**
   * Numbers every change to the parts, so two plates that differ in anything,
   * however little, never share a number. A slice is matched to the plate by
   * it. A plate Undo or Redo puts back has the number it had.
   */
  get revision(): number {
    return this.#revision;
  }

  get canUndo(): boolean {
    return this.#history.length > 0;
  }

  get canRedo(): boolean {
    return this.#future.length > 0;
  }

  get triangles(): number {
    return trianglesOf(this.#parts);
  }

  /** The modifier selected, whose part is the selection. */
  get modifier(): ModifierRef | undefined {
    return this.#modifier;
  }

  /** Read-only by design: the view changes it through `setHidden`. */
  get hidden(): readonly string[] {
    return this.#hidden;
  }

  /**
   * How many parts the last `add` left painting out of, because a mirror
   * wrote their corners in another order.
   */
  get mirrorDropped(): number {
    return this.#mirrorDropped;
  }

  /** True when there is something to print and every part fits. */
  get printable(): boolean {
    return this.#parts.length > 0 && this.#outside.length === 0;
  }

  /**
   * Puts every part of an imported file on the plate and selects them. A part
   * that keeps its placement stands where the file put it; any other goes to
   * the free spot nearest the centre. The plate takes the meshes. With `anew`
   * they take the place of every part there is, as one step of Undo. A plate
   * that refuses them stays as it is, its Undo and Redo steps too.
   */
  add(
    imported: ImportedMesh,
    name: string,
    anew = false,
    origin?: string,
  ): AddRefusal | undefined {
    this.#mirrorDropped = 0;
    const beside = anew ? [] : this.#parts;
    const incoming = imported.parts.reduce(
      (total, part) =>
        total +
        triangleCount(part.geometry) +
        (part.modifiers ?? []).reduce(
          (sum, modifier) => sum + triangleCount(modifier.geometry),
          0,
        ),
      0,
    );
    if (trianglesOf(beside) + incoming > MAX_PLATE_TRIANGLES) {
      for (const part of imported.parts) {
        part.geometry.dispose();
        for (const modifier of part.modifiers ?? [])
          modifier.geometry.dispose();
      }
      return 'tooManyTriangles';
    }

    // Each part becomes a mesh of its own, its transform applied. Two
    // instances of one object share a mesh in the file, so the file's meshes
    // are freed once every part has been read from them.
    const meshes: BufferGeometry[] = [];
    const modifiers: Modifier[][] = [];
    const read = imported.parts
      .flatMap((part) => [
        part.geometry,
        ...(part.modifiers ?? []).map((modifier) => modifier.geometry),
      ])
      .filter((mesh, at, all) => all.indexOf(mesh) === at);
    const made: BufferGeometry[] = [];
    try {
      for (const part of imported.parts) {
        meshes.push(combineParts([part]));
        made.push(meshes.at(-1) ?? part.geometry);
        // A modifier is read in the coordinates of its object's mesh, so the
        // object's transform puts it where the object's mesh goes.
        modifiers.push(
          (part.modifiers ?? []).map((modifier) => {
            const geometry = combineParts([
              {
                geometry: modifier.geometry,
                ...(part.transform ? { transform: part.transform } : {}),
              },
            ]);
            made.push(geometry);
            const { geometry: mesh, matrix } = centred(
              geometry === modifier.geometry ? geometry.clone() : geometry,
            );
            if (mesh !== geometry) made.push(mesh);
            return {
              id: `modifier-${String(this.#nextModifier++)}`,
              name: modifier.name,
              type: modifier.type,
              shape: 'mesh',
              geometry: mesh,
              matrix,
              settings: modifier.settings,
            };
          }),
        );
      }
    } catch (error) {
      for (const mesh of read) mesh.dispose();
      for (const mesh of made) if (!read.includes(mesh)) mesh.dispose();
      throw error;
    }
    const kept = [...meshes, ...modifiers.flat().map((one) => one.geometry)];
    for (const mesh of [...read, ...made])
      if (!kept.includes(mesh)) mesh.dispose();

    // Undo records the plate before the new meshes join it, so the record
    // cannot free them.
    this.#record();
    const bed = this.#bedOf();
    const placed: Part[] = [];
    const taken = beside.map(footprintOf);
    for (const [index, geometry] of meshes.entries()) {
      const source = imported.parts[index];
      const own = modifiers[index] ?? [];
      for (const mesh of [geometry, ...own.map((one) => one.geometry)])
        if (!this.#meshes.includes(mesh)) this.#meshes.push(mesh);
      const rotation = new Matrix4();
      const { local, size, centre, floor } = orient(geometry, rotation);
      let at: [number, number] = centre;
      if (!imported.preservePlacement && bed)
        at = findFree(size, taken, bed) ?? besideBed(size, taken, bed);
      const { paint, dropped } = paintOf(source);
      if (dropped) this.#mirrorDropped += 1;
      const part: Part = {
        id: `part-${String(this.#next++)}`,
        name: nameOf(source?.name, name),
        ...(origin === undefined ? {} : { origin }),
        geometry,
        rotation,
        local,
        size,
        x: at[0],
        y: at[1],
        // A part kept where the file put it keeps its height; one below the
        // bed is lifted onto it.
        z: imported.preservePlacement ? Math.max(0, floor) : 0,
        scales: [100, 100, 100],
        settings: source?.settings ?? {},
        modifiers: own,
        ...solidsOf(source?.solids, triangleCount(geometry)),
        ...orderOf(source?.order, source?.solids?.length ?? 1, own),
        ...(paint ? { paint } : {}),
      };
      taken.push(footprintOf(part));
      placed.push(part);
      if (!imported.preservePlacement && !bed)
        this.#adrift = [...this.#adrift, part.id];
    }

    this.#setParts([...beside, ...placed]);
    this.#selected = placed.map((part) => part.id);
    if (anew) this.#modifier = undefined;
    return undefined;
  }

  /**
   * Fits the plate to the bed as it is now, for the page to call once it
   * knows the bed for certain. A part added before any bed was known goes to
   * a free spot, as `add` would have put it. When the bed changed and holds
   * the parts only once they move with its centre, they move together, so
   * their places beside each other stay. It is no step of Undo: the steps
   * move too.
   */
  settle(): void {
    const bed = this.#bedOf();
    if (!bed) return;
    const before = this.#settledOn;
    this.#settledOn = bed;
    const adrift = this.#adrift;
    this.#adrift = [];
    const settled = this.#parts.filter((part) => !adrift.includes(part.id));
    const shift = shiftOnto(settled, before, bed);
    const taken = settled.map((part) => footprintOf(movedBy(part, shift)));
    const shifts: Record<string, readonly [number, number]> = {};
    if (shift) for (const part of settled) shifts[part.id] = shift;
    for (const part of this.#parts) {
      if (!adrift.includes(part.id)) continue;
      const [x, y] =
        findFree(part.size, taken, bed) ?? besideBed(part.size, taken, bed);
      const by = [x - part.x, y - part.y] as const;
      shifts[part.id] = by;
      taken.push(footprintOf(movedBy(part, by)));
    }
    if (Object.keys(shifts).length === 0) return;
    const moved = (parts: readonly Part[]): readonly Part[] =>
      parts.map((part) => movedBy(part, shifts[part.id]));
    this.#gesture = undefined;
    this.#history = this.#history.map(moved);
    this.#future = this.#future.map(moved);
    this.#setParts(moved(this.#parts));
  }

  /**
   * Puts back the parts of a plate the browser kept, as they were left. It
   * takes them only on an empty plate, so a file added while they were read
   * is not mixed with them, and only within the plate's triangle limit. It
   * records no Undo step and selects nothing. The plate takes the meshes, and
   * frees them when it refuses them.
   */
  reopen(parts: readonly Part[]): boolean {
    const meshes = parts
      .flatMap((part) => [
        part.geometry,
        ...part.modifiers.map((modifier) => modifier.geometry),
      ])
      .filter((mesh, at, all) => all.indexOf(mesh) === at);
    if (
      this.#parts.length > 0 ||
      this.#history.length > 0 ||
      parts.reduce((total, part) => total + partTriangles(part), 0) >
        MAX_PLATE_TRIANGLES
    ) {
      for (const mesh of meshes) mesh.dispose();
      return false;
    }
    for (const mesh of meshes)
      if (!this.#meshes.includes(mesh)) this.#meshes.push(mesh);
    // New parts and modifiers take numbers after the kept ones, so no id is
    // used twice.
    const numberOf = (id: string): number =>
      Number.parseInt(id.slice(id.lastIndexOf('-') + 1), 10) || 0;
    for (const part of parts) {
      this.#next = Math.max(this.#next, numberOf(part.id) + 1);
      for (const modifier of part.modifiers)
        this.#nextModifier = Math.max(
          this.#nextModifier,
          numberOf(modifier.id) + 1,
        );
    }
    this.#setParts(parts);
    return true;
  }

  /**
   * A press on a part. A plain press selects that part alone, unless it is
   * selected already, so a drag moves the whole selection. With Shift it is
   * added to the selection or taken out of it. A press on the empty bed
   * clears the selection, and with Shift keeps it.
   */
  press(id: string | undefined, additive: boolean): void {
    // A press on an object, its own included, selects the object and not
    // the modifier; a press on a modifier is pressModifier.
    if (this.#modifier) this.#modifier = undefined;
    if (id === undefined) {
      if (!additive && this.#selected.length > 0) this.#selected = [];
      return;
    }
    if (!this.#parts.some((part) => part.id === id)) return;
    this.#focus = id;
    if (additive) {
      this.#selected = this.#selected.includes(id)
        ? this.#selected.filter((one) => one !== id)
        : [...this.#selected, id];
      return;
    }
    if (!this.#selected.includes(id)) this.#selected = [id];
  }

  /** Selects one part alone, as a row of the object list does. */
  choose(id: string): void {
    if (!this.#parts.some((part) => part.id === id)) return;
    if (this.#modifier) this.#modifier = undefined;
    this.#focus = id;
    if (this.#selected.length !== 1 || this.#selected[0] !== id)
      this.#selected = [id];
  }

  selectAll(): void {
    this.#modifier = undefined;
    this.#selected = this.#parts.map((part) => part.id);
  }

  /** Selects one modifier, and its part alone. */
  pressModifier(part: string, modifier: string): void {
    if (!this.#modifierOf({ part, modifier })) return;
    this.#focus = part;
    if (this.#selected.length !== 1 || this.#selected[0] !== part)
      this.#selected = [part];
    if (this.#modifier?.part !== part || this.#modifier.modifier !== modifier)
      this.#modifier = { part, modifier };
  }

  /** Names an object. A name that is empty once trimmed is refused. */
  rename(id: string, name: string): void {
    const clean = name.trim().slice(0, MAX_NAME);
    if (!clean) return;
    this.#commit(
      this.#parts.map((part) =>
        part.id === id ? { ...part, name: clean } : part,
      ),
    );
  }

  /** Names a modifier. A name that is empty once trimmed is refused. */
  renameModifier(ref: ModifierRef, name: string): void {
    const clean = name.trim().slice(0, MAX_NAME);
    if (!clean) return;
    this.#changeModifier(ref, (modifier) => ({ ...modifier, name: clean }));
  }

  /** Shows or hides a part in the 3D view. The slicer still prints it. */
  setHidden(id: string, hidden: boolean): void {
    if (!this.#parts.some((part) => part.id === id)) return;
    if (hidden === this.#hidden.includes(id)) return;
    this.#hidden = hidden
      ? [...this.#hidden, id]
      : this.#hidden.filter((one) => one !== id);
  }

  /**
   * Sets one of the offered settings on an object or a modifier. A value the
   * setting does not take, or a setting a modifier may not change, is
   * refused and nothing changes.
   */
  setSetting(
    target: SettingTarget,
    id: SettingId,
    value: number | string,
  ): void {
    const definition = settingOf(id);
    if (!definition || !validValue(definition, value)) return;
    if (target.modifier !== undefined && !definition.modifier) return;
    this.#changeSettings(target, (settings) => ({
      ...without(settings, definition.keys),
      ...definition.write(value),
    }));
  }

  /** Takes settings back to the profile's: the keys named, on the target. */
  removeSettings(target: SettingTarget, keys: readonly string[]): void {
    this.#changeSettings(target, (settings) => without(settings, keys));
  }

  /**
   * Adds a modifier of a type and a shape inside a part, in the middle of
   * it, and selects it. It answers the new modifier's id.
   */
  addModifier(
    part: string,
    type: ModifierType,
    shape: Exclude<ModifierShape, 'mesh'>,
  ): string | undefined {
    const owner = this.#parts.find((one) => one.id === part);
    if (
      !owner ||
      !MODIFIER_TYPES.includes(type) ||
      !MODIFIER_SHAPES.includes(shape)
    )
      return undefined;
    const geometry = shapeGeometry(shape);
    if (this.triangles + triangleCount(geometry) > MAX_PLATE_TRIANGLES)
      return undefined;
    const modifier: Modifier = {
      id: `modifier-${String(this.#nextModifier++)}`,
      name: `${shape}-${String(owner.modifiers.length + 1)}`,
      type,
      shape,
      geometry,
      matrix: firstMatrix(owner),
      settings: {},
    };
    this.#commit(
      this.#parts.map((one) =>
        one.id === part
          ? { ...one, modifiers: [...one.modifiers, modifier] }
          : one,
      ),
    );
    this.#selected = [part];
    this.#modifier = { part, modifier: modifier.id };
    return modifier.id;
  }

  /** Puts a modifier at a box. A box out of bounds is refused. */
  placeModifier(ref: ModifierRef, box: ModifierBox): void {
    if (!validBox(box)) return;
    const part = this.#parts.find((one) => one.id === ref.part);
    if (!part) return;
    this.#changeModifier(ref, (modifier) => ({
      ...modifier,
      matrix: matrixFor(part, modifier.matrix, modifier.geometry, box),
    }));
  }

  /** Changes what a modifier does. Settings stay only on a ParameterModifier. */
  retypeModifier(ref: ModifierRef, type: ModifierType): void {
    if (!MODIFIER_TYPES.includes(type)) return;
    this.#changeModifier(ref, (modifier) =>
      modifier.type === type
        ? modifier
        : {
            ...modifier,
            type,
            settings: type === 'ParameterModifier' ? modifier.settings : {},
          },
    );
  }

  removeModifier(ref: ModifierRef): void {
    if (!this.#modifierOf(ref)) return;
    this.#commit(
      this.#parts.map((part) =>
        part.id === ref.part
          ? {
              ...part,
              modifiers: part.modifiers.filter(
                (one) => one.id !== ref.modifier,
              ),
            }
          : part,
      ),
    );
    if (
      this.#modifier?.part === ref.part &&
      this.#modifier.modifier === ref.modifier
    )
      this.#modifier = undefined;
  }

  clearSelection(): void {
    this.#modifier = undefined;
    if (this.#selected.length > 0) this.#selected = [];
  }

  /**
   * Starts a drag of the selection, or of the selected modifier when the
   * press was on it. Undo takes the whole drag back in one step.
   */
  beginMove(modifier?: ModifierRef): void {
    const moving =
      modifier &&
      this.#modifier?.part === modifier.part &&
      this.#modifier.modifier === modifier.modifier
        ? modifier
        : undefined;
    this.#gesture = moving
      ? { before: this.#parts, modifier: moving }
      : { before: this.#parts };
  }

  /** Moves the selection by an offset from where the drag began. */
  moveBy(dx: number, dy: number): void {
    const gesture = this.#gesture;
    if (!gesture || !Number.isFinite(dx) || !Number.isFinite(dy)) return;
    const ref = gesture.modifier;
    if (ref) {
      const part = gesture.before.find((one) => one.id === ref.part);
      const modifier = part?.modifiers.find((one) => one.id === ref.modifier);
      if (!part || !modifier) return;
      // The offset is on the bed, so it goes before the object's own place.
      const moved = worldMatrix(part)
        .invert()
        .multiply(new Matrix4().makeTranslation(dx, dy, 0))
        .multiply(worldMatrix(part))
        .multiply(modifier.matrix);
      this.#setParts(
        gesture.before.map((one) =>
          one === part
            ? {
                ...one,
                modifiers: one.modifiers.map((held) =>
                  held === modifier ? { ...held, matrix: moved } : held,
                ),
              }
            : one,
        ),
      );
      return;
    }
    this.#setParts(
      gesture.before.map((part) =>
        this.#selected.includes(part.id)
          ? { ...part, x: part.x + dx, y: part.y + dy }
          : part,
      ),
    );
  }

  endMove(): void {
    const gesture = this.#gesture;
    this.#gesture = undefined;
    // A drag that ends where it began changes nothing, whatever it passed.
    if (gesture && !samePlate(this.#parts, gesture.before))
      this.#push(gesture.before);
    if (this.#resting !== this.#parts) this.#resting = this.#parts;
  }

  /**
   * The scale every selected part shares on all three axes, or undefined when
   * they differ or a part is scaled more on one axis than another.
   */
  get selectionScale(): number | undefined {
    const [first] = this.selection;
    const shared = first?.scales[0];
    return this.selection.every((part) =>
      sameScales(part.scales, [shared ?? 0, shared ?? 0, shared ?? 0]),
    )
      ? shared
      : undefined;
  }

  /**
   * Scales each selected part to `percent` of its size in the file, the same
   * on every axis, around the centre of its footprint, its lowest point kept
   * where it was. A value outside SCALE_PERCENT is refused and nothing
   * changes.
   */
  scale(percent: number): void {
    const scales: Triple = [percent, percent, percent];
    if (!validScales(scales) || this.#selected.length === 0) return;
    this.#change((part) =>
      sameScales(part.scales, scales) ? part : stretchedTo(part, scales),
    );
  }

  /**
   * Scales one part to `scales` percent along the axes of its mesh. A scale
   * outside SCALE_PERCENT on any axis is refused and nothing changes.
   */
  stretch(id: string, scales: Triple): void {
    if (!validScales(scales)) return;
    this.#commit(
      this.#parts.map((part) =>
        part.id === id && !sameScales(part.scales, scales)
          ? stretchedTo(part, scales)
          : part,
      ),
    );
  }

  /** Turns each selected part 90° about Z, around the centre of its footprint. */
  rotate(): void {
    if (this.#selected.length === 0) return;
    this.#change((part) => turnedBy(part, QUARTER_TURN));
  }

  /**
   * Turns each selected part by `degrees` about an axis of the bed, around
   * the middle of its footprint. A turn about X or Y puts it on the bed.
   */
  turn(axis: Axis, degrees: number): void {
    if (
      !AXES.includes(axis) ||
      !Number.isFinite(degrees) ||
      degrees % 360 === 0 ||
      this.#selected.length === 0
    )
      return;
    const turn = axisTurn(axis, degrees);
    this.#change((part) => turnedBy(part, turn));
  }

  /**
   * Mirrors each selected part across an axis of the bed, through the middle
   * of its box. Its painting stays on the triangles it was painted on.
   */
  mirror(axis: Axis): void {
    if (!AXES.includes(axis) || this.#selected.length === 0) return;
    this.#change((part) => mirroredOn(part, axis));
  }

  /**
   * Cuts one part by a plane on the bed and keeps the side or sides asked
   * for, each closed with a flat cap where the plane cut it. The part above
   * is laid on its cut face when `layAbove` is set, and moved to free space
   * when both sides are kept. A triangle the plane splits loses its painting;
   * every other keeps its own. The pieces are selected, as one step of Undo.
   */
  cut(id: string, plane: BedPlane, keep: CutKeep, layAbove = true): CutOutcome {
    const part = this.#parts.find((one) => one.id === id);
    if (!part || !CUT_KEEPS.includes(keep))
      return { kind: 'refused', reason: 'noPart' };
    const normal = new Vector3(...plane.normal);
    if (
      ![...plane.point, ...plane.normal].every(Number.isFinite) ||
      normal.lengthSq() === 0
    )
      return { kind: 'refused', reason: 'missed' };
    normal.normalize();
    // The plane in the mesh's own coordinates: n · (A m + t) = n · p.
    const world = worldMatrix(part);
    const shift = new Vector3().setFromMatrixPosition(world);
    const local = normal
      .clone()
      .applyMatrix3(new Matrix3().setFromMatrix4(world).transpose());
    const length = local.length();
    const offset =
      (normal.dot(new Vector3(...plane.point)) - normal.dot(shift)) / length;
    local.divideScalar(length);
    const result = cutMesh(
      cornersOf(part.geometry),
      { normal: [local.x, local.y, local.z], offset },
      (part.solids ?? []).map((solid) => [solid.first, solid.last] as const),
    );
    if (typeof result === 'string') return { kind: 'refused', reason: result };

    const sides = (
      [
        ['above', result.above],
        ['below', result.below],
      ] as const
    ).filter(([side]) => keep === 'both' || keep === side);
    const incoming = sides.reduce(
      (total, [, piece]) => total + piece.sources.length,
      0,
    );
    const modifierTriangles = part.modifiers.reduce(
      (total, modifier) => total + triangleCount(modifier.geometry),
      0,
    );
    if (
      this.triangles - partTriangles(part) + incoming + modifierTriangles >
      MAX_PLATE_TRIANGLES
    )
      return { kind: 'refused', reason: 'tooManyTriangles' };

    const bed = this.#bedOf();
    const taken = this.#parts.filter((one) => one !== part).map(footprintOf);
    // The part below is placed first, so the part above moves clear of it.
    const placed: Part[] = [];
    for (const [side, piece] of [...sides].reverse()) {
      const geometry = geometryOf(piece.corners);
      this.#meshes.push(geometry);
      // A modifier goes with the side its middle is on.
      const modifiers = part.modifiers.filter((modifier) => {
        const middle = new Vector3().applyMatrix4(modifier.matrix);
        const above = local.dot(middle) - offset > 0;
        return above === (side === 'above');
      });
      let next: Part = {
        ...part,
        id: `part-${String(this.#next++)}`,
        geometry,
        modifiers,
        ...standingLike(part, geometry),
        ...volumesOfPiece(part, piece, modifiers),
      };
      Reflect.deleteProperty(next, 'paint');
      const paint = paintFrom(part.paint, piece.sources);
      if (paint) next = { ...next, paint };
      next =
        side === 'above' && layAbove
          ? rotated(
              next,
              layFlatRotation(part.rotation, local.clone().negate()),
            )
          : { ...next, z: 0 };
      if (side === 'above' && keep === 'both' && bed) {
        const at = findFree(next.size, taken, bed, [next.x, next.y]);
        if (at) next = { ...next, x: at[0], y: at[1] };
      }
      taken.push(footprintOf(next));
      placed.unshift(next);
    }
    const made = placed;
    const unpainted = [...result.split].filter(
      (triangle) =>
        part.paint?.supports.has(triangle) === true ||
        part.paint?.seam.has(triangle) === true,
    ).length;
    this.#commit(this.#parts.flatMap((one) => (one === part ? made : [one])));
    this.#selected = made.map((one) => one.id);
    this.#modifier = undefined;
    return { kind: 'cut', parts: this.#selected, unpainted };
  }

  /**
   * Splits one part into the shells of its mesh, the pieces that share no
   * edge with a sealed cavity kept in the solid round it: objects of their
   * own, each where it stood, or parts of the one object, each volume split
   * where it stands in the order of volumes. It answers how many pieces
   * there are, and changes nothing for one.
   */
  split(id: string, into: SplitInto): number {
    const part = this.#parts.find((one) => one.id === id);
    if (!part) return 0;
    const corners = cornersOf(part.geometry);
    const meshOf = (triangles: readonly number[]): BufferGeometry => {
      const out = new Float32Array(triangles.length * 9);
      triangles.forEach((triangle, at) => {
        out.set(corners.subarray(triangle * 9, triangle * 9 + 9), at * 9);
      });
      const geometry = geometryOf(out);
      this.#meshes.push(geometry);
      return geometry;
    };

    if (into === 'parts') {
      // Each volume is split on its own, and its pieces take its place in
      // the order of volumes, so a negative volume cuts what it cut before.
      const volumes =
        part.solids ??
        ([
          {
            name: part.name,
            settings: {},
            first: 0,
            last: corners.length / 9 - 1,
          },
        ] satisfies Solid[]);
      const shells = volumes.map((solid) =>
        shellsOf(corners, solid.first, solid.last),
      );
      const count = shells.reduce((total, one) => total + one.length, 0);
      if (count <= volumes.length) return 1;
      const order: number[] = [];
      const solids: Solid[] = [];
      const placeOf: number[][] = [];
      volumes.forEach((solid, at) => {
        const its = shells[at] ?? [];
        placeOf.push([]);
        its.forEach((shell, k) => {
          placeOf[at]?.push(solids.length);
          solids.push({
            name:
              its.length === 1
                ? solid.name
                : `${solid.name || part.name}-${String(k + 1)}`,
            settings: solid.settings,
            first: order.length,
            last: order.length + shell.length - 1,
          });
          order.push(...shell);
        });
      });
      const geometry = meshOf(order);
      let next: Part = {
        ...part,
        geometry,
        ...standingLike(part, geometry),
        solids,
      };
      if (part.order)
        next = {
          ...next,
          order: part.order.flatMap((key): VolumeKey[] =>
            key.kind === 'modifier'
              ? [key]
              : (placeOf[key.index] ?? []).map((index) => ({
                  kind: 'solid',
                  index,
                })),
          ),
        };
      Reflect.deleteProperty(next, 'paint');
      const paint = paintFrom(part.paint, order);
      if (paint) next = { ...next, paint };
      this.#commit(this.#parts.map((one) => (one === part ? next : one)));
      return count;
    }

    const pieces = shellsOf(corners);
    if (pieces.length < 2) return pieces.length;
    const solidOfTriangle = solidIndex(part);

    // Each modifier goes with the piece whose middle is nearest its own.
    const middles = pieces.map((piece) => {
      const sum = new Vector3();
      for (const triangle of piece)
        for (let corner = 0; corner < 3; corner += 1)
          sum.add(new Vector3().fromArray(corners, triangle * 9 + corner * 3));
      return sum.divideScalar(piece.length * 3);
    });
    const ownerOf = (modifier: Modifier): number => {
      const middle = new Vector3().applyMatrix4(modifier.matrix);
      let best = 0;
      middles.forEach((one, at) => {
        if (
          one.distanceToSquared(middle) <
          (middles[best]?.distanceToSquared(middle) ?? Infinity)
        )
          best = at;
      });
      return best;
    };
    const made = pieces.map((piece, at): Part => {
      const geometry = meshOf(piece);
      const modifiers = part.modifiers.filter(
        (modifier) => ownerOf(modifier) === at,
      );
      let next: Part = {
        ...part,
        id: `part-${String(this.#next++)}`,
        geometry,
        modifiers,
        ...standingLike(part, geometry),
        ...solidsFrom(part, piece.map(solidOfTriangle)),
      };
      for (const key of ['order', 'paint', 'solids'] as const)
        if (!(key === 'solids' && next.solids && part.solids))
          Reflect.deleteProperty(next, key);
      const paint = paintFrom(part.paint, piece);
      if (paint) next = { ...next, paint };
      return next;
    });
    this.#commit(this.#parts.flatMap((one) => (one === part ? made : [one])));
    this.#selected = made.map((one) => one.id);
    this.#modifier = undefined;
    return pieces.length;
  }

  /**
   * Puts one part where it is typed: the middle of its footprint at X and Y,
   * its lowest point Z above the bed. A value that is not a number, a Z below
   * the bed or a place past PLACE_LIMIT_MM is refused and nothing changes.
   */
  place(id: string, at: PartPlace): void {
    const values = [at.x, at.y, at.z].filter((one) => one !== undefined);
    if (
      values.some(
        (one) => !Number.isFinite(one) || Math.abs(one) > PLACE_LIMIT_MM,
      ) ||
      (at.z !== undefined && at.z < 0)
    )
      return;
    this.#commit(
      this.#parts.map((part) =>
        part.id === id
          ? {
              ...part,
              x: at.x ?? part.x,
              y: at.y ?? part.y,
              z: at.z ?? part.z,
            }
          : part,
      ),
    );
  }

  /**
   * One step of a drag of the transform handles, applied to the selection as
   * it was when the drag began, so the steps never add up their rounding. A
   * move never takes a part below the bed, and a scale stays inside
   * SCALE_PERCENT.
   */
  transformBy(change: PartChange): void {
    const gesture = this.#gesture;
    if (!gesture || gesture.modifier) return;
    const apply = (part: Part): Part => {
      if (change.kind === 'move') {
        const [dx, dy, dz] = change.by;
        if (![dx, dy, dz].every(Number.isFinite)) return part;
        return {
          ...part,
          x: part.x + dx,
          y: part.y + dy,
          z: Math.max(0, part.z + dz),
        };
      }
      if (change.kind === 'turn') return turnedBy(part, change.by);
      const scales = stretchScales(part.scales, change.by);
      return sameScales(scales, part.scales) ? part : stretchedTo(part, scales);
    };
    this.#setParts(
      gesture.before.map((part) =>
        this.#selected.includes(part.id) ? apply(part) : part,
      ),
    );
  }

  remove(): void {
    const modifier = this.#modifier;
    if (modifier) {
      this.removeModifier(modifier);
      return;
    }
    if (this.#selected.length === 0) return;
    this.#commit(
      this.#parts.filter((part) => !this.#selected.includes(part.id)),
    );
    this.#selected = [];
  }

  /** Removes one part, whatever is selected, and Undo brings it back. */
  removePart(id: string): void {
    if (!this.#parts.some((part) => part.id === id)) return;
    this.#commit(this.#parts.filter((part) => part.id !== id));
    if (this.#selected.includes(id))
      this.#selected = this.#selected.filter((one) => one !== id);
    if (this.#modifier?.part === id) this.#modifier = undefined;
  }

  /** Turns a part so the face of the triangle `face` lies on the bed. */
  layFlat(id: string, face: number): void {
    const part = this.#parts.find((one) => one.id === id);
    if (!part) return;
    const rotation = layFlatRotation(
      part.rotation,
      faceNormal(part.geometry, face),
    );
    this.#commit(
      this.#parts.map((one) => (one.id === id ? rotated(one, rotation) : one)),
    );
  }

  /**
   * Arranges every part, or only the selected ones around the others, by
   * their true outlines. With `turn`, each part may also be turned about Z
   * in steps of ARRANGE_TURN_DEGREES, to the turn that stands it nearest.
   * When a part finds no free spot nothing moves, and it answers how many
   * found none.
   */
  arrange(scope: 'all' | 'selection', turn = false): number {
    const bed = this.#bedOf();
    if (!bed || this.#parts.length === 0) return 0;
    const moving =
      scope === 'all'
        ? this.#parts
        : this.#parts.filter((part) => this.#selected.includes(part.id));
    if (moving.length === 0) return 0;
    const fixed = this.#parts
      .filter((part) => !moving.includes(part))
      .map((part) => ({
        at: [part.x, part.y] as const,
        outline: grown(outlineOf(part), ARRANGE_GROW),
      }));
    const turns = turn
      ? Array.from(
          { length: 360 / ARRANGE_TURN_DEGREES },
          (_, at) => at * ARRANGE_TURN_DEGREES,
        )
      : [0];
    // Each moving part as it would stand in each turn, the one it has first.
    const turned = moving.map((part) =>
      turns.map((degrees) => ({
        degrees,
        part: degrees === 0 ? part : turnedBy(part, axisTurn('z', degrees)),
      })),
    );
    const items = moving.map((part, at) => ({
      id: part.id,
      choices: (turned[at] ?? []).map((one) => ({
        turn: one.degrees,
        size: one.part.size,
        outline: grown(outlineOf(one.part), ARRANGE_GROW),
      })),
    }));
    const { placed, unplaced } = arrange(items, fixed, bed);
    // A part with no room would stay where it is, under the spot another
    // part was moved to, so nothing moves unless every part has room.
    if (unplaced.length > 0) return unplaced.length;
    this.#commit(
      this.#parts.map((part) => {
        const spot = placed.get(part.id);
        if (!spot) return part;
        const standing =
          turned[moving.indexOf(part)]?.find((one) => one.degrees === spot.turn)
            ?.part ?? part;
        return { ...standing, x: spot.at[0], y: spot.at[1], z: 0 };
      }),
    );
    return 0;
  }

  /**
   * Adds a copy of each selected part in free space and selects the copies.
   * When a copy has no free spot, or the copies would take the plate over its
   * triangles, nothing is added and it answers why.
   */
  copy(): number | AddRefusal | 'noRoom' {
    const sources = this.selection;
    if (sources.length === 0) return 0;
    const incoming = sources.reduce(
      (total, part) => total + partTriangles(part),
      0,
    );
    if (this.triangles + incoming > MAX_PLATE_TRIANGLES)
      return 'tooManyTriangles';

    const bed = this.#bedOf();
    if (!bed) return 'noRoom';
    const taken = this.#parts.map(footprintOf);
    const copies: Part[] = [];
    for (const part of sources) {
      const at = findFree(part.size, taken, bed, [part.x, part.y]);
      if (!at) return 'noRoom';
      const copy: Part = {
        ...part,
        id: `part-${String(this.#next + copies.length)}`,
        x: at[0],
        y: at[1],
        z: 0,
      };
      taken.push(footprintOf(copy));
      copies.push(copy);
    }
    this.#next += copies.length;
    this.#modifier = undefined;
    this.#record();
    this.#setParts([...this.#parts, ...copies]);
    this.#selected = copies.map((part) => part.id);
    return copies.length;
  }

  /**
   * Gives one part's painting of one tool after a stroke, as one step of
   * Undo. A painting that is what the part has already changes nothing.
   */
  paint(id: string, tool: PaintTool, map: ReadonlyMap<number, string>): void {
    const part = this.#parts.find((one) => one.id === id);
    if (!part) return;
    const before = part.paint?.[tool] ?? NO_PAINT[tool];
    if (
      before.size === map.size &&
      [...map].every(([facet, text]) => before.get(facet) === text)
    )
      return;
    const paint = withPaint(part.paint, tool, map);
    this.#commit(
      this.#parts.map((one) => (one === part ? repainted(one, paint) : one)),
    );
  }

  /** Takes one tool's painting off the selected parts, as one step of Undo. */
  clearPaint(tool: PaintTool): void {
    this.#change((part) => {
      if (!part.paint || part.paint[tool].size === 0) return part;
      return repainted(part, withPaint(part.paint, tool, NO_PAINT[tool]));
    });
  }

  /** The selected parts have painting of the tool. */
  hasPaint(tool: PaintTool): boolean {
    return this.selection.some((part) => (part.paint?.[tool].size ?? 0) > 0);
  }

  /** Takes the last change back. The selection keeps the parts that are still there. */
  undo(): void {
    const previous = this.#history.at(-1);
    if (!previous) return;
    // A drag still open would put its own snapshot back on the next move. It
    // was never a step, so Redo brings back the plate it started from.
    const gesture = this.#gesture;
    this.#gesture = undefined;
    this.#history = this.#history.slice(0, -1);
    this.#future = [...this.#future, gesture?.before ?? this.#parts];
    this.#restore(previous);
  }

  /** Makes the last change Undo took back again. */
  redo(): void {
    const next = this.#future.at(-1);
    if (!next) return;
    // A drag still open is a change of its own, and a change ends Redo.
    const gesture = this.#gesture;
    this.#gesture = undefined;
    if (gesture && !samePlate(this.#parts, gesture.before)) {
      this.#push(gesture.before);
      return;
    }
    this.#future = this.#future.slice(0, -1);
    this.#history = [...this.#history, gesture?.before ?? this.#parts].slice(
      -UNDO_STEPS,
    );
    this.#restore(next);
  }

  /** Frees every mesh the plate holds, for a workspace that closes. */
  dispose(): void {
    for (const mesh of this.#meshes) mesh.dispose();
    this.#meshes.length = 0;
    this.#parts = [];
    this.#resting = [];
    this.#history = [];
    this.#future = [];
    this.#selected = [];
    this.#modifier = undefined;
    this.#hidden = [];
  }

  /** Puts back a plate Undo or Redo kept, and the selection of what is on it. */
  #restore(parts: readonly Part[]): void {
    this.#setParts(parts);
    if (this.#resting !== this.#parts) this.#resting = this.#parts;
    const present = parts.map((part) => part.id);
    const kept = this.#selected.filter((id) => present.includes(id));
    if (kept.length !== this.#selected.length) this.#selected = kept;
    if (this.#modifier && !this.#modifierOf(this.#modifier))
      this.#modifier = undefined;
    this.#collect();
  }

  #modifierOf(ref: ModifierRef): Modifier | undefined {
    return this.#parts
      .find((part) => part.id === ref.part)
      ?.modifiers.find((one) => one.id === ref.modifier);
  }

  #changeModifier(ref: ModifierRef, change: (one: Modifier) => Modifier): void {
    const held = this.#modifierOf(ref);
    if (!held) return;
    const next = change(held);
    if (next === held) return;
    this.#commit(
      this.#parts.map((part) =>
        part.id === ref.part
          ? {
              ...part,
              modifiers: part.modifiers.map((one) =>
                one === held ? next : one,
              ),
            }
          : part,
      ),
    );
  }

  #changeSettings(
    target: SettingTarget,
    change: (settings: Settings) => Settings,
  ): void {
    const same = (a: Settings, b: Settings): boolean => {
      const keys = Object.keys(a);
      return (
        keys.length === Object.keys(b).length &&
        keys.every((key) => a[key] === b[key])
      );
    };
    const modifier = target.modifier;
    if (modifier !== undefined) {
      const held = this.#modifierOf({ part: target.part, modifier });
      if (held?.type !== 'ParameterModifier') return;
      const next = change(held.settings);
      if (same(next, held.settings)) return;
      this.#changeModifier({ part: target.part, modifier }, (one) => ({
        ...one,
        settings: next,
      }));
      return;
    }
    const part = this.#parts.find((one) => one.id === target.part);
    if (!part) return;
    const next = change(part.settings);
    if (same(next, part.settings)) return;
    this.#commit(
      this.#parts.map((one) =>
        one === part ? { ...one, settings: next } : one,
      ),
    );
  }

  #change(turn: (part: Part) => Part): void {
    this.#commit(
      this.#parts.map((part) =>
        this.#selected.includes(part.id) ? turn(part) : part,
      ),
    );
  }

  /**
   * Records the plate for Undo before a change. A change made while a drag is
   * open, such as R before the button is released, ends the drag: what the
   * drag moved gets its own step first, and the release then records nothing.
   */
  #record(): void {
    const gesture = this.#gesture;
    this.#gesture = undefined;
    if (gesture && !samePlate(this.#parts, gesture.before))
      this.#push(gesture.before);
    this.#push(this.#parts);
  }

  /** Records the plate for Undo and replaces its parts, when anything changed. */
  #commit(parts: readonly Part[]): void {
    if (samePlate(parts, this.#parts)) return;
    this.#record();
    this.#setParts(parts);
  }

  /** Replaces the parts and moves the revision on, unless nothing changed. */
  #setParts(parts: readonly Part[]): void {
    if (samePlate(parts, this.#parts)) return;
    this.#revisions.set(this.#parts, this.#revision);
    this.#parts = parts;
    this.#revision = this.#revisions.get(parts) ?? ++this.#lastRevision;
    if (!this.#gesture) this.#resting = parts;
  }

  /** Records a step for Undo. A new step ends what Redo could bring back. */
  #push(parts: readonly Part[]): void {
    this.#history = [...this.#history, parts].slice(-UNDO_STEPS);
    if (this.#future.length > 0) this.#future = [];
    this.#collect();
  }

  /**
   * Frees each mesh that no part and no Undo or Redo step holds any more: one
   * whose last part was removed and whose step has dropped off the end of
   * Undo, or one a step Redo held before a new change ended it.
   */
  #collect(): void {
    const held = [
      this.#parts,
      ...this.#history,
      ...this.#future,
      this.#gesture?.before ?? [],
    ].flatMap((parts) =>
      parts.flatMap((part) => [
        part.geometry,
        ...part.modifiers.map((modifier) => modifier.geometry),
      ]),
    );
    for (const mesh of [...this.#meshes]) {
      if (held.includes(mesh)) continue;
      mesh.dispose();
      this.#meshes.splice(this.#meshes.indexOf(mesh), 1);
    }
  }
}
