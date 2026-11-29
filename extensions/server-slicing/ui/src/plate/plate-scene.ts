// The 3D view of the plate: the bed, the parts, and what a pointer does to
// them. It holds no state of the plate. It draws what it is handed and reports
// presses, drags, drags of the transform handles and lay-flat picks, so the
// plate store stays the only record.
import {
  BufferGeometry,
  DoubleSide,
  EdgesGeometry,
  Float32BufferAttribute,
  Group,
  LineBasicMaterial,
  LineSegments,
  type Matrix4,
  Mesh,
  MeshBasicMaterial,
  MeshLambertMaterial,
  MeshPhongMaterial,
  Plane,
  PlaneGeometry,
  Quaternion,
  Raycaster,
  RingGeometry,
  SphereGeometry,
  Vector2,
  Vector3,
} from 'three';

import type { STLBed } from '../api';
import { coplanarFaces } from './lay-flat';
import { type MeasureFeature, snapPick } from './measurements';
import type { ModifierType, Rect } from './part';
import { gizmoOn, type SceneGizmo } from './plate-gizmo';
import type { ModifierRef, PartChange, PlateMode } from './plate.svelte';
import { stageOn } from './stage';
import { raycastByTree } from './triangle-tree';

export type { SceneGizmo } from './plate-gizmo';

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
  /** The painted triangles, in the part's own coordinates, coloured by state. */
  readonly paint?: BufferGeometry | undefined;
  /** The faces that overhang past the support threshold, in the same coordinates. */
  readonly overhang?: BufferGeometry | undefined;
}

/** One place of a stroke on a part, both points on the bed. */
export interface SceneStroke {
  readonly phase: 'start' | 'move' | 'end';
  readonly id: string;
  readonly face: number;
  readonly point: Vector3;
  /** A point of the pointer's ray toward the eye. */
  readonly eye: Vector3;
}

/** The plane of the Cut tool: its middle, the way its upper side faces, its size in mm. */
export interface SceneCut {
  readonly centre: Vector3;
  readonly normal: Vector3;
  readonly size: number;
}

/** The brush drawn under the pointer in paint mode, its radius in mm. */
export interface SceneBrush {
  readonly kind: 'circle' | 'sphere' | 'fill';
  readonly radius: number;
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
  /** A stroke of a paint tool, in paint mode. */
  paint(stroke: SceneStroke): void;
  /** A pick of the Measure tool on a part. */
  measure(feature: MeasureFeature): void;
  /** A drag of the cut plane sets its height over the bed, in mm. */
  cutHeight(height: number): void;
  /** A drag of the transform handles begins. */
  transformStart(): void;
  /** The change of the drag of the handles since it began. */
  transform(change: PartChange): void;
  transformEnd(): void;
}

export interface PlateScene {
  bed(bed: STLBed): void;
  parts(parts: readonly ScenePart[]): void;
  mode(mode: PlateMode): void;
  view(top: boolean): void;
  /** The brush in paint mode. */
  brush(brush: SceneBrush): void;
  /** The picks of the Measure tool, and the line between two. */
  picks(picks: readonly MeasureFeature[]): void;
  /** The plane of the Cut tool, or none. */
  cut(cut: SceneCut | undefined): void;
  /** The transform handles over a part, or none. */
  gizmo(gizmo: SceneGizmo | undefined): void;
  /**
   * Draws a part's painting while a stroke changes it, or, with none, takes
   * it off.
   */
  overlay(id: string, paint: BufferGeometry | undefined): void;
  dispose(): void;
}

// three.js takes colours as numbers. These are the theme's orange and
// destructive red, as the 3D view has drawn them since the first Prepare
// panel.
export const PART = 0xff861f;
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
// The overhang shading is the theme's warning amber, see-through so the
// painting under it shows.
const OVERHANG = 0xf5b83d;
const OVERHANG_OPACITY = 0.45;
const BRUSH = 0xffffff;
// The cut plane is the outline's light grey, see-through, so the part shows
// through it on both sides.
const CUT = 0xe8edf2;
const CUT_OPACITY = 0.3;
const UP = new Vector3(0, 0, 1);
// The picks of the Measure tool are the theme's info blue, drawn over
// everything so a pick behind a part still shows.
const PICK = 0x4f8fe8;
/** The radius of a pick's marker on screen, in CSS pixels. */
const PICK_PX = 5;
/** The brush is sampled at this share of its radius along a stroke. */
const STROKE_STEP = 0.5;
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
  // The painting and the shading lie on the part's faces, drawn in front of
  // them. The painting is nearer than the shading, so the shading never
  // covers it.
  const paintMaterial = new MeshLambertMaterial({
    vertexColors: true,
    polygonOffset: true,
    polygonOffsetFactor: -2,
    polygonOffsetUnits: -2,
  });
  const overhangMaterial = new MeshBasicMaterial({
    color: OVERHANG,
    transparent: true,
    opacity: OVERHANG_OPACITY,
    depthWrite: false,
    polygonOffset: true,
    polygonOffsetFactor: -1,
    polygonOffsetUnits: -1,
  });
  const brushMaterial = new MeshBasicMaterial({
    color: BRUSH,
    transparent: true,
    opacity: 0.9,
    depthTest: false,
  });
  const ballMaterial = new MeshBasicMaterial({
    color: BRUSH,
    transparent: true,
    opacity: 0.25,
    depthWrite: false,
  });
  const outlineMaterial = new LineBasicMaterial({ color: OUTLINE });
  const pickMaterial = new MeshBasicMaterial({
    color: PICK,
    depthTest: false,
    transparent: true,
  });
  const hoverMaterial = new MeshBasicMaterial({
    color: PICK,
    depthTest: false,
    transparent: true,
    opacity: 0.5,
  });
  const pickLineMaterial = new LineBasicMaterial({
    color: PICK,
    depthTest: false,
  });
  const cutMaterial = new MeshBasicMaterial({
    color: CUT,
    transparent: true,
    opacity: CUT_OPACITY,
    side: DoubleSide,
    depthWrite: false,
  });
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
  // The brush: a ring that faces the eye, and for the sphere a ball inside it.
  const ring = new Mesh(new RingGeometry(0.9, 1, 48), brushMaterial);
  const ball = new Mesh(new SphereGeometry(1, 24, 16), ballMaterial);
  ring.renderOrder = 3;
  ring.visible = false;
  ball.visible = false;
  // The cut plane: a square of the part's size and its edge.
  const cutSquare = new PlaneGeometry(1, 1);
  const cutPlane = new Mesh(cutSquare, cutMaterial);
  const cutEdge = new LineSegments(
    new EdgesGeometry(cutSquare),
    outlineMaterial,
  );
  cutPlane.add(cutEdge);
  cutPlane.renderOrder = 4;
  cutPlane.visible = false;
  // The Measure tool's markers: one for each pick, one under the pointer, and
  // the line between two picks.
  const dot = new SphereGeometry(1, 16, 12);
  const pickDots = [new Mesh(dot, pickMaterial), new Mesh(dot, pickMaterial)];
  const hoverDot = new Mesh(dot, hoverMaterial);
  const pickLine = new LineSegments(new BufferGeometry(), pickLineMaterial);
  for (const marker of [...pickDots, hoverDot, pickLine]) {
    marker.visible = false;
    marker.renderOrder = 5;
  }
  scene.add(partGroup, outline, highlight, ring, ball, cutPlane);
  scene.add(...pickDots, hoverDot, pickLine);
  const handles = gizmoOn(
    scene,
    camera,
    canvas,
    {
      start: () => {
        events.transformStart();
      },
      change: (change) => {
        events.transform(change);
      },
      end: () => {
        events.transformEnd();
      },
    },
    draw,
  );

  const meshes = new Map<string, Mesh>();
  const paintMeshes = new Map<string, Mesh>();
  const overhangMeshes = new Map<string, Mesh>();
  let brush: SceneBrush = { kind: 'circle', radius: 2 };
  let stroke: { pointer: number; id: string; x: number; y: number } | undefined;
  /** The modifiers drawn, by `<part>/<modifier>`. */
  const modifierMeshes = new Map<string, Mesh>();
  /** The modifiers a press may take: those of the selected parts. */
  let pickable: Mesh[] = [];
  let mode: PlateMode = 'move';
  let drag: { pointer: number; x: number; y: number } | undefined;
  /** A drag of the cut plane: where it began, on an upright plane facing the eye. */
  let lift:
    { pointer: number; from: number; height: number; plane: Plane } | undefined;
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
  const hit = (
    only?: string,
  ): { id: string; face: number; point: Vector3 } | undefined => {
    partGroup.updateMatrixWorld(true);
    const [first] = ray.intersectObjects(
      [...meshes.values()].filter(
        (mesh) => mesh.visible && (only === undefined || mesh.name === only),
      ),
      false,
    );
    const id = first?.object.name;
    return first && id
      ? { id, face: first.faceIndex ?? 0, point: first.point.clone() }
      : undefined;
  };

  /** How many mm a CSS pixel is in the view, which is orthographic. */
  const mmPerPixel = (): number => {
    const box = canvas.getBoundingClientRect();
    return (camera.top - camera.bottom) / camera.zoom / Math.max(box.height, 1);
  };

  /** A place on the bed, in CSS pixels of the canvas. */
  const onScreen = (point: Vector3): { x: number; y: number } => {
    const box = canvas.getBoundingClientRect();
    const projected = point.clone().project(camera);
    return {
      x: ((projected.x + 1) / 2) * box.width,
      y: ((1 - projected.y) / 2) * box.height,
    };
  };

  /** The pick a press at the pointer on a part would make, snapped. */
  const pickAt = (target: {
    id: string;
    face: number;
    point: Vector3;
  }): MeasureFeature | undefined => {
    const mesh = meshes.get(target.id);
    if (!mesh) return undefined;
    const position = mesh.geometry.getAttribute('position');
    const index = mesh.geometry.index;
    const corners = [0, 1, 2].map((corner) =>
      new Vector3()
        .fromBufferAttribute(
          position,
          index?.getX(target.face * 3 + corner) ?? target.face * 3 + corner,
        )
        .applyMatrix4(mesh.matrixWorld),
    ) as [Vector3, Vector3, Vector3];
    const [a, b, c] = corners;
    // A mirrored part's corners turn the other way on the bed.
    const normal = b
      .clone()
      .sub(a)
      .cross(c.clone().sub(a))
      .multiplyScalar(Math.sign(mesh.matrixWorld.determinant()) || 1);
    return snapPick(corners, target.point, normal, onScreen);
  };

  /** Puts a marker of a pick at its place, sized to the view. */
  const placeDot = (
    marker: Mesh,
    feature: MeasureFeature | undefined,
  ): void => {
    marker.visible = feature !== undefined;
    if (!feature) return;
    marker.position.set(...feature.point);
    marker.scale.setScalar(PICK_PX * mmPerPixel());
  };

  let shownPicks: readonly MeasureFeature[] = [];
  const showPicks = (): void => {
    pickDots.forEach((marker, at) => {
      placeDot(marker, shownPicks[at]);
    });
    const [first, second] = shownPicks;
    pickLine.visible = first !== undefined && second !== undefined;
    if (first && second) {
      pickLine.geometry.dispose();
      pickLine.geometry = new BufferGeometry().setAttribute(
        'position',
        new Float32BufferAttribute([...first.point, ...second.point], 3),
      );
    }
    draw();
  };
  controls.addEventListener('change', showPicks);

  /** Puts the brush where the pointer is on a part, or hides it. */
  const showBrush = (at: Vector3 | undefined): void => {
    const shown = at !== undefined && mode === 'paint';
    if (!shown && !ring.visible) return;
    ring.visible = shown && brush.kind !== 'fill';
    ball.visible = shown && brush.kind === 'sphere';
    if (at) {
      ring.position.copy(at);
      ring.quaternion.copy(camera.quaternion);
      ring.scale.setScalar(brush.radius);
      ball.position.copy(at);
      ball.scale.setScalar(brush.radius);
    }
    draw();
  };

  /** The pointer's ray from the eye, as a stroke takes it. */
  const strokeAt = (
    phase: SceneStroke['phase'],
    target: { id: string; face: number; point: Vector3 },
  ): void => {
    events.paint({
      phase,
      id: target.id,
      face: target.face,
      point: target.point,
      eye: ray.ray.origin.clone(),
    });
  };

  /**
   * Paints along the pointer's way from the last place to this one, a few
   * places a brush apart, so a fast stroke leaves no gaps. The places are
   * cast on the part the stroke began on.
   */
  const strokeTo = (event: PointerEvent): void => {
    if (!stroke) return;
    const box = canvas.getBoundingClientRect();
    // The view is orthographic, so a millimetre is the same on screen
    // everywhere in it.
    const perMM =
      (box.height * camera.zoom) / Math.max(camera.top - camera.bottom, 1e-6);
    const spacing = Math.max(1, brush.radius * perMM * STROKE_STEP);
    const dx = event.clientX - stroke.x;
    const dy = event.clientY - stroke.y;
    const steps = Math.min(64, Math.ceil(Math.hypot(dx, dy) / spacing));
    for (let step = 1; step <= steps; step += 1) {
      const share = step / steps;
      pointer.set(
        ((stroke.x + dx * share - box.left) / box.width) * 2 - 1,
        1 - ((stroke.y + dy * share - box.top) / box.height) * 2,
      );
      ray.setFromCamera(pointer, camera);
      const target = hit(stroke.id);
      if (target) strokeAt('move', target);
    }
    stroke.x = event.clientX;
    stroke.y = event.clientY;
    aim(event);
    showBrush(hit(stroke.id)?.point);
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
    // A press on a handle is the handles' own, and they follow it from here.
    if (handles.hits(pointer)) {
      controls.enabled = false;
      return;
    }
    if (mode === 'cut' && cutPlane.visible) {
      const [on] = ray.intersectObject(cutPlane, false);
      if (on) {
        controls.enabled = false;
        canvas.setPointerCapture(event.pointerId);
        // The height follows the pointer up and down a plane that stands
        // upright through the press and faces the eye.
        const facing = new Vector3()
          .subVectors(camera.position, controls.target)
          .setZ(0);
        if (facing.lengthSq() === 0) facing.set(0, -1, 0);
        lift = {
          pointer: event.pointerId,
          from: on.point.z,
          height: cutPlane.position.z,
          plane: new Plane().setFromNormalAndCoplanarPoint(
            facing.normalize(),
            on.point,
          ),
        };
        return;
      }
    }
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
    // is the plate's, so they are switched off until it ends. The press
    // selects the part, and a real press lets the page attach the move
    // handles before the handles' own listener runs, under the pointer. So
    // the press stops here, and the handles never see it.
    controls.enabled = false;
    event.stopImmediatePropagation();
    canvas.setPointerCapture(event.pointerId);
    if (mode === 'paint') {
      stroke = {
        pointer: event.pointerId,
        id: target.id,
        x: event.clientX,
        y: event.clientY,
      };
      strokeAt('start', target);
      return;
    }
    if (mode === 'measure') {
      const feature = pickAt(target);
      if (feature) events.measure(feature);
      return;
    }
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
    if (stroke?.pointer === event.pointerId) {
      strokeTo(event);
      return;
    }
    if (handles.dragging) {
      handles.fine(event.shiftKey);
      return;
    }
    aim(event);
    if (lift?.pointer === event.pointerId) {
      if (!ray.ray.intersectPlane(lift.plane, floorPoint)) return;
      events.cutHeight(
        Math.max(0, roundMM(lift.height + floorPoint.z - lift.from)),
      );
      return;
    }
    if (drag?.pointer === event.pointerId) {
      if (!ray.ray.intersectPlane(floor, floorPoint)) return;
      events.drag(
        roundMM(floorPoint.x - drag.x),
        roundMM(floorPoint.y - drag.y),
      );
      return;
    }
    if (event.buttons !== 0) return;
    if (handles.hits(pointer)) {
      canvas.dataset.hover = 'gizmo';
      canvas.dataset.axis = handles.axis ?? '';
      showBrush(undefined);
      return;
    }
    canvas.dataset.axis = '';
    if (mode === 'cut' && cutPlane.visible) {
      const [on] = ray.intersectObject(cutPlane, false);
      if (on) {
        canvas.dataset.hover = 'plane';
        return;
      }
    }
    const target = hit();
    canvas.dataset.hover =
      target || (mode === 'move' && hitModifier()) ? mode : '';
    if (mode === 'measure') {
      const feature = target ? pickAt(target) : undefined;
      canvas.dataset.pick = feature?.kind ?? '';
      placeDot(hoverDot, feature);
      draw();
    }
    showFace(mode === 'layflat' ? target : undefined);
    showBrush(target?.point);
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
    if (lift?.pointer === event.pointerId) {
      lift = undefined;
      return;
    }
    if (stroke?.pointer === event.pointerId) {
      const { id } = stroke;
      stroke = undefined;
      events.paint({
        phase: 'end',
        id,
        face: -1,
        point: new Vector3(),
        eye: new Vector3(),
      });
      return;
    }
    if (drag?.pointer !== event.pointerId) return;
    drag = undefined;
    events.dragEnd();
  };

  const leave = (): void => {
    canvas.dataset.hover = '';
    if (hoverDot.visible) {
      hoverDot.visible = false;
      draw();
    }
    showFace(undefined);
    if (!stroke) showBrush(undefined);
  };

  /** Draws a geometry of a part over it, with the part's matrix, or takes it off. */
  const layer = (
    drawn: Map<string, Mesh>,
    id: string,
    geometry: BufferGeometry | undefined,
    matrix: Matrix4 | undefined,
    material: MeshLambertMaterial | MeshBasicMaterial,
    order: number,
  ): void => {
    let mesh = drawn.get(id);
    if (!geometry || !matrix) {
      if (mesh) {
        partGroup.remove(mesh);
        drawn.delete(id);
      }
      return;
    }
    if (!mesh) {
      mesh = new Mesh(geometry, material);
      mesh.matrixAutoUpdate = false;
      mesh.renderOrder = order;
      // A press goes to the part under it, never to its painting.
      mesh.raycast = () => undefined;
      drawn.set(id, mesh);
      partGroup.add(mesh);
    }
    mesh.geometry = geometry;
    mesh.matrix.copy(matrix);
    mesh.matrixWorldNeedsUpdate = true;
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
            mesh.raycast = raycastByTree;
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
          // Every hover and stroke asks which triangle is under the pointer.
          mesh.raycast = raycastByTree;
          meshes.set(part.id, mesh);
          partGroup.add(mesh);
        }
        mesh.geometry = part.geometry;
        mesh.matrix.copy(part.matrix);
        mesh.matrixWorldNeedsUpdate = true;
        mesh.material = materialOf(part);
        mesh.visible = part.hidden !== true;
        const shown = part.hidden !== true;
        layer(
          paintMeshes,
          part.id,
          shown ? part.paint : undefined,
          part.matrix,
          paintMaterial,
          1,
        );
        layer(
          overhangMeshes,
          part.id,
          shown ? part.overhang : undefined,
          part.matrix,
          overhangMaterial,
          2,
        );
      }
      for (const drawn of [paintMeshes, overhangMeshes])
        for (const id of [...drawn.keys()])
          if (!present.has(id))
            layer(drawn, id, undefined, undefined, paintMaterial, 0);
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
      if (mode !== 'measure' && hoverDot.visible) {
        hoverDot.visible = false;
        draw();
      }
      // Painting the underside of a model needs a view from below the bed,
      // as PrusaSlicer's paint tools give. The other modes stay above it.
      controls.maxPolarAngle = mode === 'paint' ? Math.PI : Math.PI / 2;
      controls.update();
      if (mode !== 'layflat') showFace(undefined);
      if (mode !== 'paint') showBrush(undefined);
    },
    view: stage.view,
    gizmo(next) {
      handles.show(next);
    },
    picks(next) {
      shownPicks = next;
      showPicks();
    },
    cut(next) {
      cutPlane.visible = next !== undefined;
      if (next) {
        cutPlane.position.copy(next.centre);
        cutPlane.quaternion.copy(
          new Quaternion().setFromUnitVectors(
            UP,
            next.normal.clone().normalize(),
          ),
        );
        cutPlane.scale.setScalar(next.size);
        // A press may come before the next frame lays the plane out.
        cutPlane.updateMatrixWorld(true);
      }
      draw();
    },
    brush(next) {
      brush = next;
      if (ring.visible || ball.visible) showBrush(ring.position);
    },
    overlay(id, paint) {
      const mesh = meshes.get(id);
      layer(paintMeshes, id, paint, mesh?.matrix, paintMaterial, 1);
      draw();
    },
    dispose() {
      canvas.removeEventListener('pointerdown', down, { capture: true });
      canvas.removeEventListener('pointermove', move);
      canvas.removeEventListener('pointerup', up);
      canvas.removeEventListener('lostpointercapture', release);
      canvas.removeEventListener('pointerleave', leave);
      handles.dispose();
      outline.geometry.dispose();
      controls.removeEventListener('change', showPicks);
      dot.dispose();
      pickLine.geometry.dispose();
      pickMaterial.dispose();
      hoverMaterial.dispose();
      pickLineMaterial.dispose();
      cutSquare.dispose();
      cutEdge.geometry.dispose();
      cutMaterial.dispose();
      highlight.geometry.dispose();
      ring.geometry.dispose();
      ball.geometry.dispose();
      for (const material of [
        paintMaterial,
        overhangMaterial,
        brushMaterial,
        ballMaterial,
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
