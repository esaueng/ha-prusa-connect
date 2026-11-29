// What the paint tools are set to: which painting, which brush, what it
// does, and how large it is. A class, because the top bar, the brush panel
// and the 3D view read one brush (svelte-5.md). It changes nothing the slicer
// reads, so Undo does not record it.
import { PAINT_STATES, type PaintState } from './paint-codec';
import { PAINT_TOOLS, type PaintTool } from './paint';

/** The brushes: a circle through the model, a ball, or a fill by angle. */
export const PAINT_CURSORS = ['circle', 'sphere', 'fill'] as const;
export type PaintCursor = (typeof PAINT_CURSORS)[number];

/** What a stroke does to what it covers. */
export const PAINT_ACTIONS = ['enforce', 'block', 'erase'] as const;
export type PaintAction = (typeof PAINT_ACTIONS)[number];

/** PrusaSlicer's bounds on the brush, in millimetres (GLGizmoPainterBase.hpp). */
export const BRUSH_RADIUS = { min: 0.4, max: 8, step: 0.2 } as const;
/** PrusaSlicer's bounds on the smart fill angle, in degrees. */
export const FILL_ANGLE = { min: 0, max: 90, step: 1 } as const;

const STATE_OF: Readonly<Record<PaintAction, PaintState>> = {
  enforce: PAINT_STATES.enforce,
  block: PAINT_STATES.block,
  erase: PAINT_STATES.none,
};

const within = (value: number, bounds: { min: number; max: number }): boolean =>
  Number.isFinite(value) && value >= bounds.min && value <= bounds.max;

export class PaintBrush {
  #tool = $state<PaintTool>('supports');
  #cursor = $state<PaintCursor>('circle');
  #action = $state<PaintAction>('enforce');
  #radius = $state(2);
  #angle = $state(30);
  #overhangs = $state(false);

  get tool(): PaintTool {
    return this.#tool;
  }

  set tool(value: PaintTool) {
    if (!PAINT_TOOLS.includes(value)) return;
    this.#tool = value;
    // The seam has no smart fill in PrusaSlicer, so a fill turns to a circle.
    if (value === 'seam' && this.#cursor === 'fill') this.#cursor = 'circle';
  }

  get cursor(): PaintCursor {
    return this.#cursor;
  }

  set cursor(value: PaintCursor) {
    if (!PAINT_CURSORS.includes(value)) return;
    if (value === 'fill' && this.#tool === 'seam') return;
    this.#cursor = value;
  }

  get action(): PaintAction {
    return this.#action;
  }

  set action(value: PaintAction) {
    if (PAINT_ACTIONS.includes(value)) this.#action = value;
  }

  /** The state a stroke paints. */
  get state(): PaintState {
    return STATE_OF[this.#action];
  }

  /** The brush's radius on the model, in millimetres. */
  get radius(): number {
    return this.#radius;
  }

  set radius(value: number) {
    if (within(value, BRUSH_RADIUS)) this.#radius = value;
  }

  /** How far a smart fill turns between two triangles, in degrees. */
  get angle(): number {
    return this.#angle;
  }

  set angle(value: number) {
    if (within(value, FILL_ANGLE)) this.#angle = value;
  }

  /** The faces past the support threshold are shaded. Supports only. */
  get overhangs(): boolean {
    return this.#overhangs;
  }

  set overhangs(value: boolean) {
    this.#overhangs = value;
  }
}
