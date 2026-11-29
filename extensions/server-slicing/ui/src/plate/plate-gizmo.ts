// The transform handles over the selected part: arrows and squares that move
// it, rings that turn it and boxes that scale it, as PrusaSlicer's move,
// rotate and scale tools draw them. three.js's TransformControls draws the
// handles and follows the pointer. It moves a stand-in object, never the
// part; each step of a drag is reported as a change from where the drag began,
// and the plate store applies it.
import {
  Group,
  MathUtils,
  Matrix4,
  type OrthographicCamera,
  Quaternion,
  type Scene,
  type Vector2,
  Vector3,
} from 'three';
import { TransformControls } from 'three/addons/controls/TransformControls.js';

import type { PartChange } from './plate.svelte';

export type GizmoMode = 'move' | 'rotate' | 'scale';

/** Where the handles stand and which of them are shown. */
export interface SceneGizmo {
  readonly mode: GizmoMode;
  readonly centre: Vector3;
  /** The turn of the part's mesh axes, which the scale handles follow. */
  readonly turn: Quaternion;
}

export interface GizmoEvents {
  start(): void;
  change(change: PartChange): void;
  end(): void;
}

/**
 * The steps a drag snaps to: a millimetre, 15° and 5 %, and with Shift held
 * a tenth of a millimetre, 1° and 1 %.
 */
export const GIZMO_SNAP = {
  move: { coarse: 1, fine: 0.1 },
  rotate: { coarse: 15, fine: 1 },
  scale: { coarse: 0.05, fine: 0.01 },
} as const;

const MODES = {
  move: 'translate',
  rotate: 'rotate',
  scale: 'scale',
} as const;

export interface PlateGizmo {
  /** Shows the handles at a part, or hides them. A drag keeps them where it began. */
  show(gizmo: SceneGizmo | undefined): void;
  /** True when the pointer at `pointer`, in view coordinates, is over a handle. */
  hits(pointer: Vector2): boolean;
  /** Snaps to the fine steps while Shift is held. */
  fine(held: boolean): void;
  readonly dragging: boolean;
  /** The handle under the pointer, such as X or XY, or none. */
  readonly axis: string | null;
  dispose(): void;
}

export const gizmoOn = (
  scene: Scene,
  camera: OrthographicCamera,
  canvas: HTMLCanvasElement,
  events: GizmoEvents,
  draw: () => void,
): PlateGizmo => {
  const proxy = new Group();
  scene.add(proxy);
  const controls = new TransformControls(camera, canvas);
  const helper = controls.getHelper();
  scene.add(helper);
  let shown: SceneGizmo | undefined;
  let fine = false;
  const from = { position: new Vector3(), quaternion: new Quaternion() };

  const snap = (): void => {
    const step = fine ? 'fine' : 'coarse';
    controls.setTranslationSnap(GIZMO_SNAP.move[step]);
    controls.setRotationSnap(MathUtils.degToRad(GIZMO_SNAP.rotate[step]));
    controls.setScaleSnap(GIZMO_SNAP.scale[step]);
  };
  snap();

  /** Puts the stand-in where the part is. */
  const place = (): void => {
    // Hidden, the handles are switched off, so they take no press of the
    // other tools.
    controls.enabled = shown !== undefined;
    if (!shown) {
      controls.detach();
      draw();
      return;
    }
    proxy.position.copy(shown.centre);
    proxy.quaternion.copy(shown.turn);
    proxy.scale.set(1, 1, 1);
    proxy.updateMatrixWorld(true);
    controls.setMode(MODES[shown.mode]);
    // The scale handles follow the mesh's axes, which the plate scales
    // along; the arrows and the rings follow the bed's.
    controls.setSpace(shown.mode === 'scale' ? 'local' : 'world');
    if (controls.object !== proxy) controls.attach(proxy);
    draw();
  };

  const started = (): void => {
    from.position.copy(proxy.position);
    from.quaternion.copy(proxy.quaternion);
    events.start();
  };

  const changed = (): void => {
    if (!controls.dragging || !shown) return;
    if (shown.mode === 'move') {
      const by = proxy.position.clone().sub(from.position);
      events.change({ kind: 'move', by: [by.x, by.y, by.z] });
    } else if (shown.mode === 'rotate') {
      const turn = proxy.quaternion
        .clone()
        .multiply(from.quaternion.clone().invert());
      events.change({
        kind: 'turn',
        by: new Matrix4().makeRotationFromQuaternion(turn),
      });
    } else {
      // A scale handle pulled through the middle would turn the part inside
      // out; the plate holds each scale at its smallest instead.
      const { x, y, z } = proxy.scale;
      events.change({
        kind: 'stretch',
        by: [Math.max(x, 1e-3), Math.max(y, 1e-3), Math.max(z, 1e-3)],
      });
    }
  };

  const ended = (): void => {
    events.end();
    // The part may stand elsewhere once it is dropped onto the bed, so the
    // handles go to where it is now.
    place();
  };

  controls.addEventListener('mouseDown', started);
  controls.addEventListener('objectChange', changed);
  controls.addEventListener('mouseUp', ended);
  controls.addEventListener('change', draw);

  return {
    show(next) {
      shown = next;
      if (!controls.dragging) place();
    },
    hits(pointer) {
      // Shown, the handles are attached: show attaches them unless a drag
      // holds them, and a drag ends by attaching them again.
      if (!shown) return false;
      // The handles are laid out for the camera when a frame is drawn, and a
      // press may come before the first frame of a new tool or view.
      helper.updateMatrixWorld(true);
      controls.getRaycaster().setFromCamera(pointer, camera);
      // A null pointer makes the controls cast the ray already set.
      controls.pointerHover(null);
      return controls.axis !== null;
    },
    fine(held) {
      if (held === fine) return;
      fine = held;
      snap();
    },
    get dragging() {
      return controls.dragging;
    },
    get axis() {
      return controls.axis;
    },
    dispose() {
      controls.removeEventListener('mouseDown', started);
      controls.removeEventListener('objectChange', changed);
      controls.removeEventListener('mouseUp', ended);
      controls.removeEventListener('change', draw);
      controls.detach();
      controls.dispose();
      scene.remove(helper, proxy);
    },
  };
};
