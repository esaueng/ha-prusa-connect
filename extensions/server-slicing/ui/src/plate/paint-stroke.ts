// One stroke of a paint tool on one part, and the meshes the 3D view draws
// the painting with. A stroke works in the part's own coordinates, where the
// painting is kept: the pointer's place and the eye are taken there, and the
// brush is shrunk by the part's scale.
import {
  BufferGeometry,
  Float32BufferAttribute,
  Matrix4,
  Vector3,
} from 'three';

import { PAINT_STATES, type PaintState } from './paint-codec';
import { type PaintCursor } from './paint-brush.svelte';
import { PaintSelector, paintMeshOf } from './paint-selector';
import type { PaintTool } from './paint';
import { type Part, worldMatrix } from './part';

/** What a stroke is set to when it starts. */
export interface StrokeBrush {
  readonly tool: PaintTool;
  readonly cursor: PaintCursor;
  readonly state: PaintState;
  /** In millimetres on the bed. */
  readonly radius: number;
  readonly angle: number;
}

/** A place the pointer is on the part, both points on the bed. */
export interface StrokePoint {
  readonly face: number;
  readonly point: Vector3;
  /** A point of the pointer's ray before the part, toward the eye. */
  readonly eye: Vector3;
}

export class PaintStroke {
  readonly part: Part;
  readonly brush: StrokeBrush;
  readonly #selector: PaintSelector;
  readonly #inverse: Matrix4;
  readonly #scale: number;
  #changed = false;

  constructor(part: Part, brush: StrokeBrush) {
    this.part = part;
    this.brush = brush;
    this.#selector = new PaintSelector(
      paintMeshOf(part.geometry),
      part.paint?.[brush.tool],
    );
    const world = worldMatrix(part);
    this.#inverse = world.clone().invert();
    // A part is scaled the same on every axis.
    this.#scale = new Vector3().setFromMatrixScale(world).x || 1;
  }

  /** Paints at one place of the stroke, and answers whether anything changed. */
  at(where: StrokePoint): boolean {
    const center = where.point.clone().applyMatrix4(this.#inverse);
    const source = where.eye.clone().applyMatrix4(this.#inverse);
    const touched =
      this.brush.cursor === 'fill'
        ? this.#selector.smartFill(
            where.face,
            this.brush.angle,
            this.brush.state,
          )
        : this.#selector.selectPatch(
            where.face,
            {
              kind: this.brush.cursor,
              center: [center.x, center.y, center.z],
              source: [source.x, source.y, source.z],
              radius: this.brush.radius / this.#scale,
            },
            this.brush.state,
          );
    if (touched.size > 0) this.#changed = true;
    return touched.size > 0;
  }

  /** The tool's painting after the stroke, when it changed anything. */
  result(): Map<number, string> | undefined {
    return this.#changed ? this.#selector.serialize() : undefined;
  }

  /** The painting as the stroke has left it so far, as the view draws it. */
  overlay(): BufferGeometry {
    return overlayOf(this.#selector);
  }
}

// The colours PrusaSlicer paints with, which the view draws modifiers in too:
// blue where support or the seam is enforced, red where it is blocked.
const ENFORCED = [0x4f / 255, 0x8f / 255, 0xe8 / 255] as const;
const BLOCKED = [0xf0 / 255, 0x54 / 255, 0x54 / 255] as const;

const overlayOf = (selector: PaintSelector): BufferGeometry => {
  const points: number[] = [];
  const colours: number[] = [];
  selector.leaves((_facet, state, corners) => {
    const colour = state === PAINT_STATES.block ? BLOCKED : ENFORCED;
    for (let k = 0; k < 9; k += 1) points.push(corners[k] ?? 0);
    for (let corner = 0; corner < 3; corner += 1) colours.push(...colour);
  });
  const geometry = new BufferGeometry()
    .setAttribute('position', new Float32BufferAttribute(points, 3))
    .setAttribute('color', new Float32BufferAttribute(colours, 3));
  geometry.computeVertexNormals();
  return geometry;
};

/** The support threshold PrusaSlicer's automatic detection is shaded at. */
export const AUTOMATIC_THRESHOLD = 45;

/**
 * The faces of a part that hang over the bed at less than `degrees` from
 * level, which PrusaSlicer gives support: their normal on the bed points down
 * within `degrees` of straight down. `turn` is the part's rotation.
 */
export const overhangFaces = (
  geometry: BufferGeometry,
  turn: Matrix4,
  degrees: number,
): BufferGeometry => {
  const mesh = paintMeshOf(geometry);
  const limit = Math.cos((degrees * Math.PI) / 180);
  const normal = new Vector3();
  const points: number[] = [];
  const rotation = new Matrix4().extractRotation(turn);
  for (let face = 0; face < mesh.count; face += 1) {
    normal
      .set(
        mesh.normals[face * 3] ?? 0,
        mesh.normals[face * 3 + 1] ?? 0,
        mesh.normals[face * 3 + 2] ?? 0,
      )
      .applyMatrix4(rotation);
    if (-normal.z <= limit) continue;
    for (let k = 0; k < 9; k += 1) points.push(mesh.corners[face * 9 + k] ?? 0);
  }
  return new BufferGeometry().setAttribute(
    'position',
    new Float32BufferAttribute(points, 3),
  );
};

/**
 * The meshes the view draws over the parts: each part's painting of one tool
 * and its overhangs. A mesh is made again only when what it shows changed,
 * and freed when it is replaced, when its part goes, and on dispose.
 */
export class PaintLayers {
  readonly #paint = new Map<
    string,
    { map: ReadonlyMap<number, string>; geometry: BufferGeometry }
  >();
  readonly #overhang = new Map<
    string,
    { key: string; geometry: BufferGeometry }
  >();

  /** The painting of one tool on a part, or undefined for none. */
  paintOf(part: Part, tool: PaintTool): BufferGeometry | undefined {
    const map = part.paint?.[tool];
    const known = this.#paint.get(part.id);
    if (known && known.map === map) return known.geometry;
    known?.geometry.dispose();
    this.#paint.delete(part.id);
    if (!map || map.size === 0) return undefined;
    const geometry = overlayOf(
      new PaintSelector(paintMeshOf(part.geometry), map),
    );
    this.#paint.set(part.id, { map, geometry });
    return geometry;
  }

  /** The faces of a part past the threshold, as the part stands now. */
  overhangOf(part: Part, degrees: number): BufferGeometry {
    const key = `${String(part.geometry.id)}:${part.rotation.elements.join(',')}:${String(degrees)}`;
    const known = this.#overhang.get(part.id);
    if (known?.key === key) return known.geometry;
    known?.geometry.dispose();
    const geometry = overhangFaces(part.geometry, part.rotation, degrees);
    this.#overhang.set(part.id, { key, geometry });
    return geometry;
  }

  /** Frees the meshes of every part not named. */
  keep(ids: ReadonlySet<string>): void {
    for (const layers of [this.#paint, this.#overhang])
      for (const [id, { geometry }] of [...layers])
        if (!ids.has(id)) {
          geometry.dispose();
          layers.delete(id);
        }
  }

  /** Frees the overhang meshes, when the shading is switched off. */
  dropOverhangs(): void {
    for (const { geometry } of this.#overhang.values()) geometry.dispose();
    this.#overhang.clear();
  }

  dispose(): void {
    this.keep(new Set());
  }
}
