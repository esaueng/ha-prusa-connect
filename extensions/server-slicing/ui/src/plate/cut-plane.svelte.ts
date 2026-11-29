// What the Cut tool is set to: how high its plane stands over the bed, how
// it is tilted, which sides stay, and whether the upper part is laid on its
// cut face. The height belongs to one part: another part starts with the
// plane level through the middle of its own height. A class, because the cut panel and the 3D view read one plane
// (svelte-5.md). It changes nothing the slicer reads until the cut is made,
// so Undo does not record it.
import { Matrix4, Vector3 } from 'three';

import type { Part } from './part';
import { CUT_KEEPS, type BedPlane, type CutKeep } from './plate.svelte';

/** How far the plane may tilt from level about X or Y, in degrees. */
export const CUT_TILT = { min: -90, max: 90 } as const;
/** The highest the plane may stand, in mm over the bed. */
export const CUT_HEIGHT_MAX = 10_000;

const within = (value: number, min: number, max: number): boolean =>
  Number.isFinite(value) && value >= min && value <= max;

export class CutPlane {
  /** The part the height was set for. */
  #part = $state<string>();
  #height = $state(0);
  #tiltX = $state(0);
  #tiltY = $state(0);
  #keep = $state<CutKeep>('both');
  #layAbove = $state(true);

  /**
   * The height of the plane's middle over the bed for a part, in mm: the one
   * set for it, else the middle of its height.
   */
  heightFor(part: Part): number {
    return this.#part === part.id
      ? this.#height
      : part.z + part.size.height / 2;
  }

  /** Sets the height for a part. A height below the bed or past the limit is refused. */
  setHeight(part: Part, value: number): void {
    if (!within(value, 0, CUT_HEIGHT_MAX)) return;
    this.#part = part.id;
    this.#height = value;
  }

  /** The tilt about the bed's X axis, in degrees. */
  get tiltX(): number {
    return this.#tiltX;
  }

  set tiltX(value: number) {
    if (within(value, CUT_TILT.min, CUT_TILT.max)) this.#tiltX = value;
  }

  /** The tilt about the bed's Y axis, in degrees. */
  get tiltY(): number {
    return this.#tiltY;
  }

  set tiltY(value: number) {
    if (within(value, CUT_TILT.min, CUT_TILT.max)) this.#tiltY = value;
  }

  get keep(): CutKeep {
    return this.#keep;
  }

  set keep(value: CutKeep) {
    if (CUT_KEEPS.includes(value)) this.#keep = value;
  }

  /** The upper part is turned to lie on its cut face. */
  get layAbove(): boolean {
    return this.#layAbove;
  }

  set layAbove(value: boolean) {
    this.#layAbove = value;
  }

  /** The way the plane's upper side faces, a unit vector on the bed. */
  get normal(): Vector3 {
    const turn = new Matrix4()
      .makeRotationX((this.#tiltX * Math.PI) / 180)
      .multiply(new Matrix4().makeRotationY((this.#tiltY * Math.PI) / 180));
    return new Vector3(0, 0, 1).transformDirection(turn);
  }

  /** The plane through a part's footprint at the height set. */
  planeFor(part: Part): BedPlane {
    const { x, y, z } = this.normal;
    return {
      point: [part.x, part.y, this.heightFor(part)],
      normal: [x, y, z],
    };
  }
}
