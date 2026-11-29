// The 3D view of the plate: the bed, the parts, and what a pointer does to
// them. It holds no state of the plate. It draws what it is handed and reports
// presses, drags and lay-flat picks, so the plate store stays the only record.
import {
  BufferGeometry,
  Float32BufferAttribute,
  Group,
  LineBasicMaterial,
  LineSegments,
  type Matrix4,
  Mesh,
  MeshBasicMaterial,
  MeshPhongMaterial,
  Plane,
  Raycaster,
  Vector2,
  Vector3,
} from 'three';

import type { STLBed } from '../api';
import { coplanarFaces } from './lay-flat';
import type { ModifierType, Rect } from './part';
import type { ModifierRef, PlateMode } from './plate.svelte';
import { stageOn } from './stage';

/** A modifier as the view draws it: placed on the bed, in its type's colour. */
export interface SceneModifier {
  readonly id: string;
  readonly type: ModifierType;
  readonly geometry: BufferGeometry;
  readonly matrix: Matrix4;
  readonly selected: boolean;
}

export interface ScenePart {
  readonly id: string;
  readonly geometry: BufferGeometry;
  readonly matrix: Matrix4;
  readonly rect: Rect;
  readonly selected: boolean;
  readonly outside: boolean;
  /** The view leaves the part and its modifiers out. */
  readonly hidden?: boolean;
  readonly modifiers?: readonly SceneModifier[];
}

export interface SceneEvents {
  /** A press on a part, or on the empty bed when `id` is undefined. */
  press(id: string | undefined, additive: boolean): void;
  /** A press on a modifier of a selected part. */
  pressModifier(ref: ModifierRef): void;
  /** A drag begins, of the modifier pressed or else of the selection. */
  dragStart(modifier?: ModifierRef): void;
  /** The offset on the bed since the drag began, in millimetres. */
  drag(dx: number, dy: number): void;
  dragEnd(): void;
  /** A press on a part in lay-flat mode, on the triangle `face`. */
  layFlat(id: string, face: number): void;
}

export interface PlateScene {
  bed(bed: STLBed): void;
  parts(parts: readonly ScenePart[]): void;
  mode(mode: PlateMode): void;
  view(top: boolean): void;
  dispose(): void;
}

// three.js takes colours as numbers. These are the theme's orange and
// destructive red, as the 3D view has drawn them since the first Prepare
// panel.
const PART = 0xff861f;
const PART_SELECTED = 0xffb066;
const PART_OUTSIDE = 0xf05454;
const PART_OUTSIDE_SELECTED = 0xff8a8a;
const FACE = 0xfff1e0;
const OUTLINE = 0xe8edf2;
// A modifier is drawn see-through in its type's colour, the colours
// PrusaSlicer gives them: amber for a modifier, grey for a negative volume,
// red for a support blocker and blue for a support enforcer.
const MODIFIER_COLOURS: Readonly<Record<ModifierType, number>> = {
  ParameterModifier: 0xe0b440,
  NegativeVolume: 0x9aa3ad,
  SupportBlocker: 0xf05454,
  SupportEnforcer: 0x4f8fe8,
};
const MODIFIER_OPACITY = 0.35;
const MODIFIER_SELECTED_OPACITY = 0.6;

/** How far a pointer may move and still be a click, in CSS pixels. */
const CLICK_SLOP = 4;
/** Lifts the outlines over the bed so they never sink into it. */
const LIFT = 0.05;

const outlineOf = (rects: readonly Rect[]): BufferGeometry => {
  const points: number[] = [];
  for (const { minX, minY, maxX, maxY } of rects) {
    const corners = [
      [minX, minY],
      [maxX, minY],
      [maxX, maxY],
      [minX, maxY],
    ] as const;
    corners.forEach(([x, y], i) => {
      const [nx, ny] = corners[(i + 1) % 4] ?? corners[0];
      points.push(x, y, LIFT, nx, ny, LIFT);
    });
  }
  return new BufferGeometry().setAttribute(
    'position',
    new Float32BufferAttribute(points, 3),
  );
};

/** The triangles of `faces`, copied out of a mesh, for the lay-flat highlight. */
const facesOf = (
  geometry: BufferGeometry,
  faces: readonly number[],
): BufferGeometry => {
  const position = geometry.getAttribute('position');
  const points = new Float32Array(faces.length * 9);
  const point = new Vector3();
  faces.forEach((face, i) => {
    for (let corner = 0; corner < 3; corner += 1) {
      const at = face * 3 + corner;
      point.fromBufferAttribute(position, geometry.index?.getX(at) ?? at);
      point.toArray(points, i * 9 + corner * 3);
    }
  });
  return new BufferGeometry().setAttribute(
    'position',
    new Float32BufferAttribute(points, 3),
  );
};

export const plateScene = (
  canvas: HTMLCanvasElement,
  events: SceneEvents,
): PlateScene => {
  const stage = stageOn(canvas);
  const { scene, camera, controls, draw } = stage;

  const materials = {
    normal: new MeshPhongMaterial({ color: PART, shininess: 22 }),
    selected: new MeshPhongMaterial({ color: PART_SELECTED, shininess: 22 }),
    outside: new MeshPhongMaterial({ color: PART_OUTSIDE, shininess: 22 }),
    outsideSelected: new MeshPhongMaterial({
      color: PART_OUTSIDE_SELECTED,
      shininess: 22,
    }),
  };
  const modifierMaterials = new Map<string, MeshPhongMaterial>();
  const modifierMaterial = (
    type: ModifierType,
    selected: boolean,
  ): MeshPhongMaterial => {
    const key = `${type}:${String(selected)}`;
    let material = modifierMaterials.get(key);
    if (!material) {
      material = new MeshPhongMaterial({
        color: MODIFIER_COLOURS[type],
        transparent: true,
        opacity: selected ? MODIFIER_SELECTED_OPACITY : MODIFIER_OPACITY,
        depthWrite: false,
      });
      modifierMaterials.set(key, material);
    }
    return material;
  };
  const outlineMaterial = new LineBasicMaterial({ color: OUTLINE });
  const faceMaterial = new MeshBasicMaterial({
    color: FACE,
    polygonOffset: true,
    polygonOffsetFactor: -2,
    polygonOffsetUnits: -2,
  });

  const materialOf = (part: ScenePart): MeshPhongMaterial => {
    if (part.outside)
      return part.selected ? materials.outsideSelected : materials.outside;
    return part.selected ? materials.selected : materials.normal;
  };

  const partGroup = new Group();
  const outline = new LineSegments(new BufferGeometry(), outlineMaterial);
  const highlight = new Mesh(new BufferGeometry(), faceMaterial);
  highlight.matrixAutoUpdate = false;
  highlight.visible = false;
  scene.add(partGroup, outline, highlight);

  const meshes = new Map<string, Mesh>();
  /** The modifiers drawn, by `<part>/<modifier>`. */
  const modifierMeshes = new Map<string, Mesh>();
  /** The modifiers a press may take: those of the selected parts. */
  let pickable: Mesh[] = [];
  let mode: PlateMode = 'move';
  let drag: { pointer: number; x: number; y: number } | undefined;
  let click: { pointer: number; x: number; y: number } | undefined;
  let hovered: { geometry: BufferGeometry; faces: Set<number> } | undefined;

  const ray = new Raycaster();
  const pointer = new Vector2();
  const floorPoint = new Vector3();
  const floor = new Plane(new Vector3(0, 0, 1));
  const roundMM = (value: number): number => Math.round(value * 10) / 10;
  const aim = (event: PointerEvent): void => {
    const box = canvas.getBoundingClientRect();
    pointer.set(
      ((event.clientX - box.left) / box.width) * 2 - 1,
      1 - ((event.clientY - box.top) / box.height) * 2,
    );
    ray.setFromCamera(pointer, camera);
  };
  /** The modifier of a selected part under the pointer, if any. */
  const hitModifier = (): ModifierRef | undefined => {
    partGroup.updateMatrixWorld(true);
    const [first] = ray.intersectObjects(pickable, false);
    const name = first?.object.name;
    if (!name) return undefined;
    const [part = '', modifier = ''] = name.split('/');
    return { part, modifier };
  };
  const hit = (): { id: string; face: number } | undefined => {
    partGroup.updateMatrixWorld(true);
    const [first] = ray.intersectObjects(
      [...meshes.values()].filter((mesh) => mesh.visible),
      false,
    );
    const id = first?.object.name;
    return first && id ? { id, face: first.faceIndex ?? 0 } : undefined;
  };

  const showFace = (target: { id: string; face: number } | undefined): void => {
    const mesh = target && meshes.get(target.id);
    if (!target || !mesh) {
      if (highlight.visible) {
        highlight.visible = false;
        hovered = undefined;
        draw();
      }
      return;
    }
    if (hovered?.geometry === mesh.geometry && hovered.faces.has(target.face)) {
      highlight.matrix.copy(mesh.matrix);
      return;
    }
    const faces = coplanarFaces(mesh.geometry, target.face);
    hovered = { geometry: mesh.geometry, faces: new Set(faces) };
    highlight.geometry.dispose();
    highlight.geometry = facesOf(mesh.geometry, faces);
    highlight.matrix.copy(mesh.matrix);
    highlight.matrixWorldNeedsUpdate = true;
    highlight.visible = true;
    draw();
  };

  const down = (event: PointerEvent): void => {
    if (!event.isPrimary || event.button !== 0) return;
    aim(event);
    const modifier = mode === 'move' ? hitModifier() : undefined;
    if (modifier) {
      controls.enabled = false;
      canvas.setPointerCapture(event.pointerId);
      events.pressModifier(modifier);
      if (!ray.ray.intersectPlane(floor, floorPoint)) return;
      drag = { pointer: event.pointerId, x: floorPoint.x, y: floorPoint.y };
      events.dragStart(modifier);
      return;
    }
    const target = hit();
    if (!target) {
      click = { pointer: event.pointerId, x: event.clientX, y: event.clientY };
      return;
    }
    // The orbit controls take every press on the canvas; a press on a part
    // is the plate's, so they are switched off until it ends.
    controls.enabled = false;
    canvas.setPointerCapture(event.pointerId);
    if (mode === 'layflat') {
      events.layFlat(target.id, target.face);
      showFace(undefined);
      drag = undefined;
      return;
    }
    events.press(target.id, event.shiftKey);
    if (event.shiftKey || !ray.ray.intersectPlane(floor, floorPoint)) return;
    drag = { pointer: event.pointerId, x: floorPoint.x, y: floorPoint.y };
    events.dragStart();
  };

  const move = (event: PointerEvent): void => {
    aim(event);
    if (drag?.pointer === event.pointerId) {
      if (!ray.ray.intersectPlane(floor, floorPoint)) return;
      events.drag(
        roundMM(floorPoint.x - drag.x),
        roundMM(floorPoint.y - drag.y),
      );
      return;
    }
    if (event.buttons !== 0) return;
    const target = hit();
    canvas.dataset.hover = target || hitModifier() ? mode : '';
    showFace(mode === 'layflat' ? target : undefined);
  };

  const up = (event: PointerEvent): void => {
    if (click?.pointer === event.pointerId) {
      const still =
        Math.hypot(event.clientX - click.x, event.clientY - click.y) <=
        CLICK_SLOP;
      click = undefined;
      if (still) events.press(undefined, event.shiftKey);
    }
  };

  const release = (event: PointerEvent): void => {
    controls.enabled = true;
    if (drag?.pointer !== event.pointerId) return;
    drag = undefined;
    events.dragEnd();
  };

  const leave = (): void => {
    canvas.dataset.hover = '';
    showFace(undefined);
  };

  canvas.addEventListener('pointerdown', down, { capture: true });
  canvas.addEventListener('pointermove', move);
  canvas.addEventListener('pointerup', up);
  canvas.addEventListener('lostpointercapture', release);
  canvas.addEventListener('pointerleave', leave);

  return {
    bed(bed: STLBed) {
      if (stage.bed(bed)) stage.view(false);
    },
    parts(parts) {
      const present = new Set(parts.map((part) => part.id));
      for (const [id, mesh] of meshes) {
        if (present.has(id)) continue;
        partGroup.remove(mesh);
        meshes.delete(id);
      }
      const drawn = new Set<string>();
      pickable = [];
      for (const part of parts) {
        for (const modifier of part.modifiers ?? []) {
          const key = `${part.id}/${modifier.id}`;
          drawn.add(key);
          let mesh = modifierMeshes.get(key);
          if (!mesh) {
            mesh = new Mesh(modifier.geometry);
            mesh.name = key;
            mesh.matrixAutoUpdate = false;
            // Drawn after the parts, so a modifier inside a part shows through.
            mesh.renderOrder = 1;
            modifierMeshes.set(key, mesh);
            partGroup.add(mesh);
          }
          mesh.geometry = modifier.geometry;
          mesh.matrix.copy(modifier.matrix);
          mesh.matrixWorldNeedsUpdate = true;
          mesh.material = modifierMaterial(modifier.type, modifier.selected);
          mesh.visible = part.hidden !== true;
          if (part.selected && mesh.visible) pickable.push(mesh);
        }
      }
      for (const [key, mesh] of modifierMeshes) {
        if (drawn.has(key)) continue;
        partGroup.remove(mesh);
        modifierMeshes.delete(key);
      }
      for (const part of parts) {
        let mesh = meshes.get(part.id);
        if (!mesh) {
          mesh = new Mesh(part.geometry, materials.normal);
          mesh.name = part.id;
          mesh.matrixAutoUpdate = false;
          meshes.set(part.id, mesh);
          partGroup.add(mesh);
        }
        mesh.geometry = part.geometry;
        mesh.matrix.copy(part.matrix);
        mesh.matrixWorldNeedsUpdate = true;
        mesh.material = materialOf(part);
        mesh.visible = part.hidden !== true;
      }
      outline.geometry.dispose();
      outline.geometry = outlineOf(
        parts
          .filter((part) => part.selected && part.hidden !== true)
          .map((part) => part.rect),
      );
      hovered = undefined;
      highlight.visible = false;
      draw();
    },
    mode(next) {
      mode = next;
      if (mode !== 'layflat') showFace(undefined);
    },
    view: stage.view,
    dispose() {
      canvas.removeEventListener('pointerdown', down, { capture: true });
      canvas.removeEventListener('pointermove', move);
      canvas.removeEventListener('pointerup', up);
      canvas.removeEventListener('lostpointercapture', release);
      canvas.removeEventListener('pointerleave', leave);
      outline.geometry.dispose();
      highlight.geometry.dispose();
      for (const material of [
        ...Object.values(materials),
        ...modifierMaterials.values(),
        outlineMaterial,
        faceMaterial,
      ])
        material.dispose();
      stage.dispose();
    },
  };
};
