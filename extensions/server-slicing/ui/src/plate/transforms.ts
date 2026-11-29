// The arithmetic of the transform tools: a part moved, turned, stretched or
// mirrored on the bed. It holds no state; the plate applies what it answers.
//
// A part's `rotation` is the whole linear part of its placement, `R · S`: a
// rotation, which may mirror, after a scale along the mesh's own axes. A
// column of the matrix is the direction a mesh axis points on the bed, and
// its length is that axis's scale. So a stretch multiplies columns and a turn
// multiplies from the left.
import { Matrix4, Quaternion, Vector3 } from 'three';

import { type Part, rotated } from './part';

export const AXES = ['x', 'y', 'z'] as const;
export type Axis = (typeof AXES)[number];

/** One number for each mesh axis, X then Y then Z. */
export type Triple = readonly [number, number, number];

/** The scale a part may take on one axis, in percent of its size in the file. */
export const SCALE_PERCENT = { min: 1, max: 1000 } as const;

/** How far a turn may move up and still count as a turn about Z alone. */
const UPRIGHT = 1e-9;

/** A turn of `degrees` about one axis of the bed. */
export const axisTurn = (axis: Axis, degrees: number): Matrix4 => {
  const angle = (degrees * Math.PI) / 180;
  if (axis === 'x') return new Matrix4().makeRotationX(angle);
  if (axis === 'y') return new Matrix4().makeRotationY(angle);
  return new Matrix4().makeRotationZ(angle);
};

/** True when a turn leaves straight up pointing straight up: a turn about Z. */
export const keepsUp = (turn: Matrix4): boolean => {
  const up = new Vector3(0, 0, 1).transformDirection(turn);
  return Math.abs(up.x) <= UPRIGHT && Math.abs(up.y) <= UPRIGHT;
};

/**
 * The part turned by `turn` about the middle of its footprint. A turn about
 * Z keeps the part's height; any other turn drops the part onto the bed, as
 * PrusaSlicer drops an object after it is turned about X or Y.
 */
export const turnedBy = (part: Part, turn: Matrix4): Part =>
  rotated(
    part,
    turn.clone().multiply(part.rotation),
    keepsUp(turn) ? part.z : 0,
  );

/** True when every scale is inside SCALE_PERCENT. */
export const validScales = (scales: Triple): boolean =>
  scales.every(
    (one) =>
      Number.isFinite(one) &&
      one >= SCALE_PERCENT.min &&
      one <= SCALE_PERCENT.max,
  );

/**
 * The part scaled to `scales` percent of the file's size along each of its
 * mesh's own axes, around the middle of its footprint, its lowest point kept
 * where it was. The caller checks the scales first.
 */
export const stretchedTo = (part: Part, scales: Triple): Part => {
  const factors = scales.map((one, axis) => one / (part.scales[axis] ?? 100));
  const rotation = part.rotation
    .clone()
    .multiply(
      new Matrix4().makeScale(
        factors[0] ?? 1,
        factors[1] ?? 1,
        factors[2] ?? 1,
      ),
    );
  return { ...rotated(part, rotation, part.z), scales };
};

/**
 * The scales a stretch by `factors` gives, each held inside SCALE_PERCENT, as
 * a drag of the scale handles does when it is pulled past them.
 */
export const stretchScales = (scales: Triple, factors: Triple): Triple => {
  const held = (value: number): number =>
    Math.min(
      SCALE_PERCENT.max,
      Math.max(SCALE_PERCENT.min, Number.isFinite(value) ? value : 0),
    );
  return [
    held(scales[0] * factors[0]),
    held(scales[1] * factors[1]),
    held(scales[2] * factors[2]),
  ];
};

/**
 * The part mirrored across a bed axis through the middle of its box. Its mesh
 * and its painting stay as they are: the mirror is in its placement, as
 * PrusaSlicer keeps it in an instance's transformation, so each triangle
 * keeps its corners in their order and the painting that names them.
 */
export const mirroredOn = (part: Part, axis: Axis): Part => {
  const flip = new Matrix4().makeScale(
    axis === 'x' ? -1 : 1,
    axis === 'y' ? -1 : 1,
    axis === 'z' ? -1 : 1,
  );
  return rotated(part, flip.multiply(part.rotation), part.z);
};

/** True when the part's placement mirrors its mesh. */
export const isMirrored = (part: Pick<Part, 'rotation'>): boolean =>
  part.rotation.determinant() < 0;

/**
 * Where the transform handles stand for a part: the middle of its box, and
 * the turn of its mesh's axes on the bed. A mirrored placement has no turn
 * that gives it, so the turn of its mesh's X axis is taken the other way, which
 * is still that axis.
 */
export const gizmoFrame = (
  part: Part,
): { centre: Vector3; turn: Quaternion } => {
  const x = new Vector3();
  const y = new Vector3();
  const z = new Vector3();
  part.rotation.extractBasis(x, y, z);
  x.normalize();
  y.normalize();
  z.normalize();
  if (isMirrored(part)) x.negate();
  const basis = new Matrix4().makeBasis(x, y, z);
  return {
    centre: new Vector3(part.x, part.y, part.z + part.size.height / 2),
    turn: new Quaternion().setFromRotationMatrix(basis),
  };
};

/** The size of the part's mesh along each of its own axes, scaled, in mm. */
export const sizeAlongAxes = (
  part: Pick<Part, 'geometry' | 'scales'>,
): Triple => {
  part.geometry.computeBoundingBox();
  const box = part.geometry.boundingBox;
  if (!box) return [0, 0, 0];
  const size = box.getSize(new Vector3());
  return [
    (size.x * part.scales[0]) / 100,
    (size.y * part.scales[1]) / 100,
    (size.z * part.scales[2]) / 100,
  ];
};
