// The parts on the build plate, which of them are selected, and the steps
// Undo walks back. A class, because the workspace and each of its controls
// read one plate (svelte-5.md). Parts are replaced whole on every change and
// never edited in place, so a snapshot for Undo is the array itself. Each
// part is one object of the project the plate is sliced as, with its own
// settings and modifiers.
import { Matrix4, type BufferGeometry } from 'three';

import type { STLBed } from '../api';
import { MAX_TRIANGLES } from '../views/prepare-panel/import-limits';
import {
  combineParts,
  type ImportedMesh,
  type ImportedSolid,
  type ImportedVolume,
  type MeshPart,
} from '../views/prepare-panel/mesh-import';
import { arrange, findFree } from './arrange';
import {
  NO_PAINT,
  painted,
  type PartPaint,
  type PaintTool,
  reorderMap,
  withPaint,
} from './paint';
import { faceNormal, layFlatRotation } from './lay-flat';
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
  rotated,
  type Settings,
  type Solid,
  triangleCount,
  type VolumeKey,
  type Part,
  worldMatrix,
} from './part';

export type PlateMode = 'move' | 'layflat' | 'paint';

export const PLATE_MODES: readonly PlateMode[] = ['move', 'layflat', 'paint'];

/** How many steps Undo keeps. */
export const UNDO_STEPS = 50;

const QUARTER_TURN = new Matrix4().makeRotationZ(Math.PI / 2);

/** The scale a part may take, in percent of its size in the file. */
export const SCALE_PERCENT = { min: 1, max: 1000 } as const;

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
 * The painting a read part brings, and whether some of it was left out. A
 * transform that mirrors writes each triangle's corners in another order, so
 * the painting is written again for that order. A tool's painting that no
 * subdivision in the new order covers exactly is left out whole.
 */
const paintOf = (
  source: MeshPart | undefined,
): { paint: Part['paint']; dropped: boolean } => {
  const paint = source?.paint;
  if (!painted(paint) || !paint) return { paint: undefined, dropped: false };
  if ((source.transform?.determinant() ?? 1) >= 0)
    return { paint, dropped: false };
  const supports = reorderMap(paint.supports, [0, 2, 1]);
  const seam = reorderMap(paint.seam, [0, 2, 1]);
  const kept = { supports: supports ?? new Map(), seam: seam ?? new Map() };
  return {
    paint: painted(kept) ? kept : undefined,
    dropped: !supports || !seam,
  };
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
          part.scale === other.scale &&
          part.name === other.name &&
          part.settings === other.settings &&
          part.modifiers === other.modifiers &&
          part.solids === other.solids &&
          part.order === other.order &&
          part.paint === other.paint &&
          part.rotation.equals(other.rotation)))
    );
  });

/** Two parts whose boxes overlap in all three directions. */
const collide = (a: Part, b: Part): boolean => {
  const ra = footprintOf(a);
  const rb = footprintOf(b);
  return (
    ra.minX < rb.maxX &&
    rb.minX < ra.maxX &&
    ra.minY < rb.maxY &&
    rb.minY < ra.maxY &&
    a.z < b.z + b.size.height &&
    b.z < a.z + a.size.height
  );
};

export class Plate {
  #parts = $state.raw<readonly Part[]>([]);
  #selected = $state.raw<readonly string[]>([]);
  /** The part pressed last, whose settings are edited while it is selected. */
  #focus = $state<string>();
  #history = $state.raw<readonly (readonly Part[])[]>([]);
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
  #overlapping = $derived.by(() => {
    const parts = this.#parts;
    return parts
      .filter((part) =>
        parts.some((other) => other !== part && collide(part, other)),
      )
      .map((part) => part.id);
  });
  #gesture: { before: readonly Part[]; modifier?: ModifierRef } | undefined;
  #revision = $state(0);
  #next = 1;
  /**
   * The number of the next modifier. Modifier ids are never used twice, so a
   * modifier added after another was deleted never takes the deleted one's
   * place in its part's order of volumes.
   */
  #nextModifier = 1;
  #mirrorDropped = 0;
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
   * Counts every change to the parts, so two plates that differ in anything,
   * however little, never share a number. A slice is matched to the plate by it.
   */
  get revision(): number {
    return this.#revision;
  }

  get canUndo(): boolean {
    return this.#history.length > 0;
  }

  get triangles(): number {
    return this.#parts.reduce((total, part) => total + partTriangles(part), 0);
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
   * wrote their corners in an order no subdivision follows exactly.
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
   * the free spot nearest the centre. The plate takes the meshes.
   */
  add(imported: ImportedMesh, name: string): AddRefusal | undefined {
    this.#mirrorDropped = 0;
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
    if (this.triangles + incoming > MAX_TRIANGLES) {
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
    const taken = this.#parts.map(footprintOf);
    for (const [index, geometry] of meshes.entries()) {
      const source = imported.parts[index];
      const own = modifiers[index] ?? [];
      for (const mesh of [geometry, ...own.map((one) => one.geometry)])
        if (!this.#meshes.includes(mesh)) this.#meshes.push(mesh);
      const rotation = new Matrix4();
      const { local, size, centre, floor } = orient(geometry, rotation);
      let at: [number, number] = centre;
      if (!imported.preservePlacement && bed)
        at = findFree(size, taken, bed) ?? bedCentre(bed);
      const { paint, dropped } = paintOf(source);
      if (dropped) this.#mirrorDropped += 1;
      const part: Part = {
        id: `part-${String(this.#next++)}`,
        name: nameOf(source?.name, name),
        geometry,
        rotation,
        local,
        size,
        x: at[0],
        y: at[1],
        // A part kept where the file put it keeps its height; one below the
        // bed is lifted onto it.
        z: imported.preservePlacement ? Math.max(0, floor) : 0,
        scale: 100,
        settings: source?.settings ?? {},
        modifiers: own,
        ...solidsOf(source?.solids, triangleCount(geometry)),
        ...orderOf(source?.order, source?.solids?.length ?? 1, own),
        ...(paint ? { paint } : {}),
      };
      taken.push(footprintOf(part));
      placed.push(part);
    }

    this.#setParts([...this.#parts, ...placed]);
    this.#selected = placed.map((part) => part.id);
    return undefined;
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
    if (this.triangles + triangleCount(geometry) > MAX_TRIANGLES)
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
  }

  /** The scale every selected part shares, or undefined when they differ. */
  get selectionScale(): number | undefined {
    const scales = this.selection.map((part) => part.scale);
    const [first] = scales;
    return scales.every((one) => one === first) ? first : undefined;
  }

  /**
   * Scales each selected part to `percent` of its size in the file, the same
   * on every axis, around the centre of its footprint, and puts it on the bed.
   * A value outside SCALE_PERCENT is refused and nothing changes.
   */
  scale(percent: number): void {
    if (
      !Number.isFinite(percent) ||
      percent < SCALE_PERCENT.min ||
      percent > SCALE_PERCENT.max ||
      this.#selected.length === 0 ||
      this.selection.every((part) => part.scale === percent)
    )
      return;
    this.#change((part) => {
      const factor = percent / part.scale;
      const turned = rotated(
        part,
        new Matrix4().makeScale(factor, factor, factor).multiply(part.rotation),
      );
      return { ...turned, scale: percent };
    });
  }

  /** Turns each selected part 90° about Z, around the centre of its footprint. */
  rotate(): void {
    if (this.#selected.length === 0) return;
    this.#change((part) =>
      rotated(part, QUARTER_TURN.clone().multiply(part.rotation)),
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
   * Arranges every part, or only the selected ones around the others. When a
   * part finds no free spot nothing moves, and it answers how many found none.
   */
  arrange(scope: 'all' | 'selection'): number {
    const bed = this.#bedOf();
    if (!bed || this.#parts.length === 0) return 0;
    const moving =
      scope === 'all'
        ? this.#parts
        : this.#parts.filter((part) => this.#selected.includes(part.id));
    if (moving.length === 0) return 0;
    const fixed = this.#parts
      .filter((part) => !moving.includes(part))
      .map(footprintOf);
    const { placed, unplaced } = arrange(moving, fixed, bed);
    // A part with no room would stay where it is, under the spot another
    // part was moved to, so nothing moves unless every part has room.
    if (unplaced.length > 0) return unplaced.length;
    this.#commit(
      this.#parts.map((part) => {
        const at = placed.get(part.id);
        return at ? { ...part, x: at[0], y: at[1], z: 0 } : part;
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
    if (this.triangles + incoming > MAX_TRIANGLES) return 'tooManyTriangles';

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
    // A drag still open would put its own snapshot back on the next move.
    this.#gesture = undefined;
    this.#history = this.#history.slice(0, -1);
    this.#setParts(previous);
    const present = previous.map((part) => part.id);
    const kept = this.#selected.filter((id) => present.includes(id));
    if (kept.length !== this.#selected.length) this.#selected = kept;
    if (this.#modifier && !this.#modifierOf(this.#modifier))
      this.#modifier = undefined;
    this.#collect();
  }

  /** Frees every mesh the plate holds, for a workspace that closes. */
  dispose(): void {
    for (const mesh of this.#meshes) mesh.dispose();
    this.#meshes.length = 0;
    this.#parts = [];
    this.#history = [];
    this.#selected = [];
    this.#modifier = undefined;
    this.#hidden = [];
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
    this.#parts = parts;
    this.#revision += 1;
  }

  #push(parts: readonly Part[]): void {
    this.#history = [...this.#history, parts].slice(-UNDO_STEPS);
    this.#collect();
  }

  /**
   * Frees each mesh that no part and no Undo step holds any more: one whose
   * last part was removed and whose step has dropped off the end of Undo, or
   * one a step after an Undo held.
   */
  #collect(): void {
    const held = [
      this.#parts,
      ...this.#history,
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
