// A bounding-volume tree over the triangles of one mesh, so a press, a hover
// and a paint stroke find the triangle under the pointer without testing
// every triangle. three.js tests each one in turn: 2 million tests for each
// pointer move over a large model, about 50 ms on a fast laptop. The tree is
// built once for a geometry, the first time a ray asks, and kept while the
// geometry is.
import {
  BackSide,
  BufferAttribute,
  type BufferGeometry,
  FrontSide,
  type Intersection,
  Matrix4,
  type Mesh,
  type Raycaster,
  Ray,
  Vector3,
} from 'three';

/** The most triangles a leaf of the tree holds. */
const LEAF = 8;

export interface TriangleTree {
  /** Six numbers a node: its box, min then max. */
  readonly bounds: Float32Array;
  /** A leaf's first triangle in `order`, or a branch's first child. */
  readonly offset: Uint32Array;
  /** A branch's second child. */
  readonly second: Uint32Array;
  /** A leaf's triangle count; 0 marks a branch. */
  readonly count: Uint32Array;
  /** The triangles, in the order the leaves name them. */
  readonly order: Uint32Array;
  /** Nine numbers a triangle, its corners, in the mesh's own coordinates. */
  readonly corners: Float32Array;
}

/** The tree of each geometry, and the version of its corners it was built from. */
const trees = new WeakMap<
  BufferGeometry,
  { readonly version: number; readonly tree: TriangleTree }
>();

const cornersOf = (geometry: BufferGeometry): Float32Array => {
  const position = geometry.getAttribute('position');
  const index = geometry.index;
  const corners = (index?.count ?? position.count) * 3;
  const out = new Float32Array(corners);
  for (let at = 0; at < corners / 3; at += 1) {
    const vertex = index ? index.getX(at) : at;
    out[at * 3] = position.getX(vertex);
    out[at * 3 + 1] = position.getY(vertex);
    out[at * 3 + 2] = position.getZ(vertex);
  }
  return out;
};

/**
 * Builds the tree. Each node splits its triangles at the middle of the
 * longest side of their centres' box, which takes one pass over them a level.
 */
export const buildTree = (geometry: BufferGeometry): TriangleTree => {
  const corners = cornersOf(geometry);
  const triangles = corners.length / 9;
  const centres = new Float32Array(triangles * 3);
  for (let t = 0; t < triangles; t += 1)
    for (let axis = 0; axis < 3; axis += 1)
      centres[t * 3 + axis] =
        ((corners[t * 9 + axis] ?? 0) +
          (corners[t * 9 + 3 + axis] ?? 0) +
          (corners[t * 9 + 6 + axis] ?? 0)) /
        3;
  const order = new Uint32Array(triangles);
  for (let t = 0; t < triangles; t += 1) order[t] = t;

  // A tree of n leaves has 2n - 1 nodes. Leaves at least half full is the
  // usual case and the first guess; uneven splits make more leaves, up to
  // one a triangle, and the arrays then grow.
  let room = Math.max(1, 2 * Math.ceil(triangles / (LEAF / 2)));
  let bounds = new Float32Array(room * 6);
  let offset = new Uint32Array(room);
  let second = new Uint32Array(room);
  let count = new Uint32Array(room);
  let nodes = 0;
  const grow = (): void => {
    room *= 2;
    const more = <T extends Float32Array | Uint32Array>(
      held: T,
      made: T,
    ): T => {
      made.set(held);
      return made;
    };
    bounds = more(bounds, new Float32Array(room * 6));
    offset = more(offset, new Uint32Array(room));
    second = more(second, new Uint32Array(room));
    count = more(count, new Uint32Array(room));
  };

  // A leaf's box is read from its triangles' corners, once for each
  // triangle. A branch's is the union of its children's, worked out after.
  const leafBox = (node: number, start: number, end: number): void => {
    let [x0, y0, z0] = [Infinity, Infinity, Infinity];
    let [x1, y1, z1] = [-Infinity, -Infinity, -Infinity];
    for (let at = start; at < end; at += 1) {
      const t = order[at] ?? 0;
      for (let k = 0; k < 9; k += 3) {
        const x = corners[t * 9 + k] ?? 0;
        const y = corners[t * 9 + k + 1] ?? 0;
        const z = corners[t * 9 + k + 2] ?? 0;
        if (x < x0) x0 = x;
        if (y < y0) y0 = y;
        if (z < z0) z0 = z;
        if (x > x1) x1 = x;
        if (y > y1) y1 = y;
        if (z > z1) z1 = z;
      }
    }
    bounds.set([x0, y0, z0, x1, y1, z1], node * 6);
  };

  // An explicit stack: a deep tree would overflow the call stack.
  const pending: [node: number, start: number, end: number][] = [];
  const root = nodes++;
  pending.push([root, 0, triangles]);
  while (pending.length > 0) {
    const [node, start, end] = pending.pop() ?? [0, 0, 0];
    if (end - start <= LEAF) {
      leafBox(node, start, end);
      offset[node] = start;
      count[node] = end - start;
      continue;
    }
    // The box of the centres, and its longest side.
    let [lx, ly, lz] = [Infinity, Infinity, Infinity];
    let [hx, hy, hz] = [-Infinity, -Infinity, -Infinity];
    for (let at = start; at < end; at += 1) {
      const t = (order[at] ?? 0) * 3;
      const x = centres[t] ?? 0;
      const y = centres[t + 1] ?? 0;
      const z = centres[t + 2] ?? 0;
      if (x < lx) lx = x;
      if (y < ly) ly = y;
      if (z < lz) lz = z;
      if (x > hx) hx = x;
      if (y > hy) hy = y;
      if (z > hz) hz = z;
    }
    const sides = [hx - lx, hy - ly, hz - lz];
    let axis = 0;
    for (let a = 1; a < 3; a += 1)
      if ((sides[a] ?? 0) > (sides[axis] ?? 0)) axis = a;
    const lo = [lx, ly, lz];
    const hi = [hx, hy, hz];
    const split = ((lo[axis] ?? 0) + (hi[axis] ?? 0)) / 2;
    let middle = start;
    for (let at = start; at < end; at += 1) {
      const t = order[at] ?? 0;
      if ((centres[t * 3 + axis] ?? 0) < split) {
        order[at] = order[middle] ?? 0;
        order[middle] = t;
        middle += 1;
      }
    }
    // Centres all in one place split in half, so the tree always ends.
    if (middle === start || middle === end) middle = (start + end) >> 1;
    if (nodes + 2 > room) grow();
    const left = nodes++;
    const right = nodes++;
    offset[node] = left;
    second[node] = right;
    count[node] = 0;
    pending.push([right, middle, end], [left, start, middle]);
  }

  // A child is always numbered after its parent, so walking back from the
  // last node meets both children of a branch before the branch.
  for (let node = nodes - 1; node >= 0; node -= 1) {
    if ((second[node] ?? 0) === 0) continue;
    const a = (offset[node] ?? 0) * 6;
    const b = (second[node] ?? 0) * 6;
    for (let k = 0; k < 3; k += 1) {
      bounds[node * 6 + k] = Math.min(bounds[a + k] ?? 0, bounds[b + k] ?? 0);
      bounds[node * 6 + 3 + k] = Math.max(
        bounds[a + 3 + k] ?? 0,
        bounds[b + 3 + k] ?? 0,
      );
    }
  }

  return {
    bounds: bounds.slice(0, nodes * 6),
    offset: offset.slice(0, nodes),
    second: second.slice(0, nodes),
    count: count.slice(0, nodes),
    order,
    corners,
  };
};

/** The tree of a geometry, built on first use and again once its corners change. */
export const treeOf = (geometry: BufferGeometry): TriangleTree => {
  const position = geometry.getAttribute('position');
  // A geometry whose corners are written again moves this version on.
  const version =
    position instanceof BufferAttribute
      ? position.version
      : position.data.version;
  const known = trees.get(geometry);
  if (known?.version === version) return known.tree;
  const tree = buildTree(geometry);
  trees.set(geometry, { version, tree });
  return tree;
};

/** The nearest triangle a ray meets, in the mesh's own coordinates. */
export interface TreeHit {
  readonly face: number;
  /** Along the ray, in the units of the ray's own direction. */
  readonly along: number;
}

const a = new Vector3();
const b = new Vector3();
const c = new Vector3();
const found = new Vector3();

/**
 * The nearest triangle `ray` meets, within `far` along it. `cull` leaves out
 * triangles seen from behind, and `back` flips which side that is, as
 * three.js does for FrontSide and BackSide.
 */
export const nearestHit = (
  tree: TriangleTree,
  ray: Ray,
  far: number,
  cull: boolean,
  back: boolean,
): TreeHit | undefined => {
  const { bounds, offset, second, count, order, corners } = tree;
  const ox = ray.origin.x;
  const oy = ray.origin.y;
  const oz = ray.origin.z;
  const ix = 1 / ray.direction.x;
  const iy = 1 / ray.direction.y;
  const iz = 1 / ray.direction.z;
  // Where the ray enters a node's box, or Infinity when it misses.
  const enter = (node: number): number => {
    const at = node * 6;
    let near = ((ix >= 0 ? bounds[at] : bounds[at + 3]) ?? 0) - ox;
    let leave = ((ix >= 0 ? bounds[at + 3] : bounds[at]) ?? 0) - ox;
    near *= ix;
    leave *= ix;
    const yNear =
      (((iy >= 0 ? bounds[at + 1] : bounds[at + 4]) ?? 0) - oy) * iy;
    const yLeave =
      (((iy >= 0 ? bounds[at + 4] : bounds[at + 1]) ?? 0) - oy) * iy;
    if (near > yLeave || yNear > leave) return Infinity;
    near = Math.max(near, yNear);
    leave = Math.min(leave, yLeave);
    const zNear =
      (((iz >= 0 ? bounds[at + 2] : bounds[at + 5]) ?? 0) - oz) * iz;
    const zLeave =
      (((iz >= 0 ? bounds[at + 5] : bounds[at + 2]) ?? 0) - oz) * iz;
    if (near > zLeave || zNear > leave) return Infinity;
    near = Math.max(near, zNear);
    leave = Math.min(leave, zLeave);
    return leave < 0 ? Infinity : Math.max(near, 0);
  };

  let best: TreeHit | undefined;
  let limit = far;
  const pending = [0];
  for (let node = pending.pop(); node !== undefined; node = pending.pop()) {
    // A box the ray misses enters at Infinity, which an unbounded ray's
    // limit equals, so the test is strict.
    if (enter(node) >= limit) continue;
    const many = count[node] ?? 0;
    if (many > 0) {
      const first = offset[node] ?? 0;
      for (let at = first; at < first + many; at += 1) {
        const face = order[at] ?? 0;
        a.fromArray(corners, face * 9);
        b.fromArray(corners, face * 9 + 3);
        c.fromArray(corners, face * 9 + 6);
        const met = back
          ? ray.intersectTriangle(c, b, a, cull, found)
          : ray.intersectTriangle(a, b, c, cull, found);
        if (!met) continue;
        const along = found.sub(ray.origin).dot(ray.direction);
        if (along < limit) {
          limit = along;
          best = { face, along };
        }
      }
      continue;
    }
    // The nearer child is walked first, so a hit there rules out the other.
    const left = offset[node] ?? 0;
    const right = second[node] ?? 0;
    const toLeft = enter(left);
    const toRight = enter(right);
    if (toLeft <= toRight) {
      if (toRight < limit) pending.push(right);
      if (toLeft < limit) pending.push(left);
    } else {
      if (toLeft < limit) pending.push(left);
      if (toRight < limit) pending.push(right);
    }
  }
  return best;
};

const inverse = new Matrix4();
const local = new Ray();
const point = new Vector3();

/**
 * A `raycast` for a mesh that answers through its geometry's tree. It adds
 * the nearest hit alone, which is the one every caller on the plate reads,
 * with the fields three.js gives a hit on a mesh.
 */
export function raycastByTree(
  this: Mesh,
  raycaster: Raycaster,
  intersects: Intersection[],
): void {
  const geometry = this.geometry;
  const material = Array.isArray(this.material)
    ? this.material[0]
    : this.material;
  if (!material || geometry.getAttribute('position').count === 0) return;
  inverse.copy(this.matrixWorld).invert();
  local.copy(raycaster.ray).applyMatrix4(inverse);
  // A matrix that scales changes lengths, so the far bound is taken in the
  // mesh's own units through a point on the ray.
  const scale = local.direction.length();
  local.direction.normalize();
  const far = Number.isFinite(raycaster.far) ? raycaster.far * scale : Infinity;
  const side = material.side;
  const hit = nearestHit(
    treeOf(geometry),
    local,
    far,
    side === FrontSide || side === BackSide,
    side === BackSide,
  );
  if (!hit) return;
  local.at(hit.along, point).applyMatrix4(this.matrixWorld);
  const distance = raycaster.ray.origin.distanceTo(point);
  if (distance < raycaster.near || distance > raycaster.far) return;
  const index = geometry.index;
  const corner = (k: number): number =>
    index ? index.getX(hit.face * 3 + k) : hit.face * 3 + k;
  const tree = treeOf(geometry);
  a.fromArray(tree.corners, hit.face * 9);
  b.fromArray(tree.corners, hit.face * 9 + 3);
  c.fromArray(tree.corners, hit.face * 9 + 6);
  const normal = new Vector3()
    .subVectors(c, b)
    .cross(a.clone().sub(b))
    .normalize();
  intersects.push({
    distance,
    point: point.clone(),
    object: this,
    face: {
      a: corner(0),
      b: corner(1),
      c: corner(2),
      normal,
      materialIndex: 0,
    },
    faceIndex: hit.face,
  });
}
