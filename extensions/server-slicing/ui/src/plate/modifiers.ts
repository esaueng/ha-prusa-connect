// The shapes a modifier is added as, and the box a person edits it by: where
// its centre stands against the object and how large it is, in millimetres
// on the bed. A modifier's matrix is kept in the coordinates of the object's
// mesh, so it moves, turns and scales with the object.
import {
  BoxGeometry,
  CylinderGeometry,
  Matrix4,
  SphereGeometry,
  Vector3,
  type BufferGeometry,
} from 'three';

import { type ModifierShape, type Part, worldMatrix } from './part';

/** The smallest and largest side of a modifier, in millimetres. */
export const MODIFIER_SIZE_MM = { min: 0.1, max: 1000 } as const;

/**
 * Each shape once, one unit across and centred on its origin, for the whole
 * page: no modifier owns it, so none frees it.
 */
const shapes = new Map<ModifierShape, BufferGeometry>();

export const shapeGeometry = (
  shape: Exclude<ModifierShape, 'mesh'>,
): BufferGeometry => {
  let geometry = shapes.get(shape);
  if (!geometry) {
    if (shape === 'box') geometry = new BoxGeometry(1, 1, 1);
    else if (shape === 'cylinder')
      // three.js stands a cylinder on Y; the bed's up is Z.
      geometry = new CylinderGeometry(0.5, 0.5, 1, 48).rotateX(Math.PI / 2);
    else geometry = new SphereGeometry(0.5, 32, 16);
    shapes.set(shape, geometry);
  }
  return geometry;
};

/**
 * Where a modifier stands and how large it is. `x` and `y` are its centre
 * against the centre of the object's footprint, `z` its centre above the
 * object's lowest point, and the sizes are along its own axes.
 */
export interface ModifierBox {
  readonly x: number;
  readonly y: number;
  readonly z: number;
  readonly width: number;
  readonly depth: number;
  readonly height: number;
}

const round = (value: number): number => Math.round(value * 1000) / 1000;

/**
 * The size of a modifier's geometry before its matrix: one unit for a shape,
 * and the box around it for a mesh from a file, which is centred on its
 * origin when it is read.
 */
const extentOf = (geometry: BufferGeometry): Vector3 => {
  if (!geometry.boundingBox) geometry.computeBoundingBox();
  const size = new Vector3(1, 1, 1);
  geometry.boundingBox?.getSize(size);
  return size.max(new Vector3(1e-6, 1e-6, 1e-6));
};

/** The box a modifier's matrix gives it on the bed. */
export const boxOf = (
  part: Part,
  matrix: Matrix4,
  geometry: BufferGeometry,
): ModifierBox => {
  const placed = worldMatrix(part).multiply(matrix);
  const centre = new Vector3().setFromMatrixPosition(placed);
  const size = new Vector3()
    .setFromMatrixScale(placed)
    .multiply(extentOf(geometry));
  return {
    x: round(centre.x - part.x),
    y: round(centre.y - part.y),
    z: round(centre.z - part.z),
    width: round(size.x),
    depth: round(size.y),
    height: round(size.z),
  };
};

/** True when every field is a number and each side is within the bounds. */
export const validBox = (box: ModifierBox): boolean =>
  [box.x, box.y, box.z].every(Number.isFinite) &&
  [box.width, box.depth, box.height].every(
    (side) =>
      Number.isFinite(side) &&
      side >= MODIFIER_SIZE_MM.min &&
      side <= MODIFIER_SIZE_MM.max,
  );

/**
 * The matrix that puts a modifier at `box`, keeping the way it is turned. A
 * modifier of a turned object stays turned with it.
 */
export const matrixFor = (
  part: Part,
  matrix: Matrix4,
  geometry: BufferGeometry,
  box: ModifierBox,
): Matrix4 => {
  const world = worldMatrix(part);
  const placed = world.clone().multiply(matrix);
  const turn = new Matrix4().extractRotation(placed);
  const extent = extentOf(geometry);
  const target = new Matrix4()
    .makeTranslation(part.x + box.x, part.y + box.y, part.z + box.z)
    .multiply(turn)
    .multiply(
      new Matrix4().makeScale(
        box.width / extent.x,
        box.depth / extent.y,
        box.height / extent.z,
      ),
    );
  return world.invert().multiply(target);
};

/**
 * A mesh from a file moved so its box is centred on its origin, and the
 * matrix that puts it back where the file had it.
 */
export const centred = (
  geometry: BufferGeometry,
): { geometry: BufferGeometry; matrix: Matrix4 } => {
  if (!geometry.boundingBox) geometry.computeBoundingBox();
  const centre = new Vector3();
  geometry.boundingBox?.getCenter(centre);
  geometry.translate(-centre.x, -centre.y, -centre.z);
  geometry.computeBoundingBox();
  return {
    geometry,
    matrix: new Matrix4().makeTranslation(centre.x, centre.y, centre.z),
  };
};

/** A new modifier's box: half the object's size, in the middle of it. */
export const firstBox = (part: Part): ModifierBox => ({
  x: 0,
  y: 0,
  z: round(part.size.height / 2),
  width: round(Math.max(part.size.halfX, MODIFIER_SIZE_MM.min)),
  depth: round(Math.max(part.size.halfY, MODIFIER_SIZE_MM.min)),
  height: round(Math.max(part.size.height / 2, MODIFIER_SIZE_MM.min)),
});

/** The matrix of a new modifier, straight on the bed whatever the object's turn. */
export const firstMatrix = (part: Part): Matrix4 => {
  const box = firstBox(part);
  const target = new Matrix4()
    .makeTranslation(part.x + box.x, part.y + box.y, part.z + box.z)
    .multiply(new Matrix4().makeScale(box.width, box.depth, box.height));
  return worldMatrix(part).invert().multiply(target);
};
