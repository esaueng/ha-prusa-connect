// The brush of the paint tools: a port of the TriangleSelector of PrusaSlicer
// 2.9.2 (src/libslic3r/TriangleSelector.cpp). A stroke splits the triangles
// the brush's edge crosses, in the same way and in the same order, so the
// painting it writes is the painting PrusaSlicer would write for the same
// strokes. Every length is in the coordinates of the part's own mesh.
import type { BufferGeometry } from 'three';

import {
  decodePaint,
  encodePaint,
  type PaintNode,
  type PaintState,
} from './paint-codec';

type Vec = readonly [number, number, number];

/** One triangle of a subdivision, with its corners. */
interface Tri extends PaintNode {
  /** The corners, three numbers each. */
  p: Float64Array;
  depth: number;
  children?: Tri[];
  /** The triangle of the mesh it was split from. */
  facet: number;
}

/** The brush. `radius` is in the mesh's coordinates. */
export interface Cursor {
  readonly kind: 'sphere' | 'circle';
  readonly center: Vec;
  /** Where the eye is, in the mesh's coordinates. */
  readonly source: Vec;
  readonly radius: number;
}

/** The triangles of a mesh, with what painting needs to know of them. */
export interface PaintMesh {
  readonly count: number;
  /** Nine numbers a triangle, its corners in order. */
  readonly corners: Float32Array;
  /** Three numbers a triangle, its unit normal. */
  readonly normals: Float32Array;
  /** The triangle across the side from corner j to corner j + 1, or -1. */
  readonly neighbors: Int32Array;
}

/** The most sides of one corner that are compared with each other in turn. */
const FEW_SIDES = 16;

/** PrusaSlicer's SmartFillGapArea: a gap this small, in mm², fills too. */
const GAP_AREA = 0.02;
/** PrusaSlicer's EPSILON, which a smart fill takes off its angle's cosine. */
const EPSILON = 1e-4;

const meshes = new WeakMap<BufferGeometry, Map<string, PaintMesh>>();

/** The first and the last triangle of each volume of a mesh. */
export type MeshVolumes = readonly (readonly [number, number])[];

/**
 * The triangles of a geometry, read once for each geometry and division into
 * volumes. Two corners at the same place are one vertex, so triangles of a
 * mesh with no index find their neighbours. A triangle finds its neighbours
 * in its own volume alone, as PrusaSlicer keeps a mesh for each volume, so a
 * volume that touches another on a side never takes that side's neighbour.
 */
export const paintMeshOf = (
  geometry: BufferGeometry,
  volumes: MeshVolumes = [],
): PaintMesh => {
  const signature = volumes
    .map(([first, last]) => `${String(first)}-${String(last)}`)
    .join(',');
  let known = meshes.get(geometry);
  if (!known) {
    known = new Map();
    meshes.set(geometry, known);
  }
  const cached = known.get(signature);
  if (cached) return cached;
  const position = geometry.getAttribute('position');
  const index = geometry.index;
  const count = (index?.count ?? position.count) / 3;
  const corners = new Float32Array(count * 9);
  for (let at = 0; at < count * 3; at += 1) {
    const vertex = index?.getX(at) ?? at;
    corners[at * 3] = position.getX(vertex);
    corners[at * 3 + 1] = position.getY(vertex);
    corners[at * 3 + 2] = position.getZ(vertex);
  }

  // One id for each place a corner stands.
  const ids = new Int32Array(count * 3);
  const view = new Uint32Array(corners.buffer);
  const buckets = new Map<number, number[]>();
  const places: number[] = [];
  for (let corner = 0; corner < count * 3; corner += 1) {
    const x = view[corner * 3] ?? 0;
    const y = view[corner * 3 + 1] ?? 0;
    const z = view[corner * 3 + 2] ?? 0;
    const hash =
      (Math.imul(x, 73856093) ^
        Math.imul(y, 19349663) ^
        Math.imul(z, 83492791)) >>>
      0;
    let bucket = buckets.get(hash);
    if (!bucket) {
      bucket = [];
      buckets.set(hash, bucket);
    }
    let id = -1;
    for (const one of bucket) {
      const first = places[one] ?? 0;
      if (
        view[first * 3] === x &&
        view[first * 3 + 1] === y &&
        view[first * 3 + 2] === z
      ) {
        id = one;
        break;
      }
    }
    if (id < 0) {
      id = places.length;
      places.push(corner);
      bucket.push(id);
    }
    ids[corner] = id;
  }

  // The volume of each triangle; a triangle no volume takes is one of its own.
  const volumeOf = new Int32Array(count).fill(volumes.length === 0 ? 0 : -1);
  volumes.forEach(([first, last], volume) => {
    for (
      let face = Math.max(0, first);
      face <= Math.min(last, count - 1);
      face += 1
    )
      volumeOf[face] = volume;
  });
  // The sides of the triangles, filed under the lower id of their two
  // corners in face order, in typed arrays: a map of every side took most of
  // a second at two million triangles. Within one corner's few sides, the
  // first two that join the same two corners in one volume are neighbours,
  // and a third finds none, as PrusaSlicer reads a side that is not manifold.
  const neighbors = new Int32Array(count * 3).fill(-1);
  const starts = new Int32Array(places.length + 1);
  for (let side = 0; side < count * 3; side += 1) {
    if ((volumeOf[Math.floor(side / 3)] ?? -1) < 0) continue;
    const a = ids[side] ?? 0;
    const b = ids[side - (side % 3) + ((side + 1) % 3)] ?? 0;
    starts[Math.min(a, b) + 1] = (starts[Math.min(a, b) + 1] ?? 0) + 1;
  }
  for (let at = 1; at <= places.length; at += 1)
    starts[at] = (starts[at] ?? 0) + (starts[at - 1] ?? 0);
  const filed = new Int32Array(starts[places.length] ?? 0);
  const next = starts.slice(0, places.length);
  for (let side = 0; side < count * 3; side += 1) {
    if ((volumeOf[Math.floor(side / 3)] ?? -1) < 0) continue;
    const a = ids[side] ?? 0;
    const b = ids[side - (side % 3) + ((side + 1) % 3)] ?? 0;
    const low = Math.min(a, b);
    filed[next[low] ?? 0] = side;
    next[low] = (next[low] ?? 0) + 1;
  }
  const highOf = (side: number): number =>
    Math.max(ids[side] ?? 0, ids[side - (side % 3) + ((side + 1) % 3)] ?? 0);
  // 1 for a side that has met its neighbour, or found the pair taken.
  const done = new Uint8Array(count * 3);
  /** Joins a side to the first earlier side across the same two corners. */
  const meet = (side: number, other: number): void => {
    if (done[other] === 0) {
      neighbors[side] = Math.floor(other / 3);
      neighbors[other] = Math.floor(side / 3);
    }
    done[other] = 1;
    done[side] = 1;
  };
  // A corner holds a few sides, and those are compared in turn. One that
  // holds many, such as the tip of a cone, has its sides looked up by the
  // corner across and the volume, so the time grows with the sides alone.
  const firstAcross = new Map<number, number>();
  const kinds = volumes.length + 1;
  for (let low = 0; low < places.length; low += 1) {
    const begin = starts[low] ?? 0;
    const end = starts[low + 1] ?? 0;
    if (end - begin > FEW_SIDES) {
      firstAcross.clear();
      for (let at = begin; at < end; at += 1) {
        const side = filed[at] ?? 0;
        const key =
          highOf(side) * kinds + (volumeOf[Math.floor(side / 3)] ?? 0) + 1;
        const other = firstAcross.get(key);
        if (other === undefined) firstAcross.set(key, side);
        else meet(side, other);
      }
      continue;
    }
    for (let at = begin; at < end; at += 1) {
      const side = filed[at] ?? 0;
      const high = highOf(side);
      const volume = volumeOf[Math.floor(side / 3)];
      for (let earlier = begin; earlier < at; earlier += 1) {
        const other = filed[earlier] ?? 0;
        if (
          highOf(other) !== high ||
          volumeOf[Math.floor(other / 3)] !== volume
        )
          continue;
        meet(side, other);
        break;
      }
    }
  }

  const normals = new Float32Array(count * 3);
  for (let face = 0; face < count; face += 1) {
    const c = face * 9;
    const ux = (corners[c + 3] ?? 0) - (corners[c] ?? 0);
    const uy = (corners[c + 4] ?? 0) - (corners[c + 1] ?? 0);
    const uz = (corners[c + 5] ?? 0) - (corners[c + 2] ?? 0);
    const vx = (corners[c + 6] ?? 0) - (corners[c] ?? 0);
    const vy = (corners[c + 7] ?? 0) - (corners[c + 1] ?? 0);
    const vz = (corners[c + 8] ?? 0) - (corners[c + 2] ?? 0);
    const nx = uy * vz - uz * vy;
    const ny = uz * vx - ux * vz;
    const nz = ux * vy - uy * vx;
    const length = Math.hypot(nx, ny, nz) || 1;
    normals[face * 3] = nx / length;
    normals[face * 3 + 1] = ny / length;
    normals[face * 3 + 2] = nz / length;
  }

  const read: PaintMesh = { count, corners, normals, neighbors };
  known.set(signature, read);
  return read;
};

// Small vector arithmetic on three numbers at an offset.
const dot3 = (
  a: ArrayLike<number>,
  i: number,
  b: ArrayLike<number>,
  j: number,
): number =>
  (a[i] ?? 0) * (b[j] ?? 0) +
  (a[i + 1] ?? 0) * (b[j + 1] ?? 0) +
  (a[i + 2] ?? 0) * (b[j + 2] ?? 0);

const squared = (p: Float64Array, i: number, j: number): number => {
  const x = (p[i] ?? 0) - (p[j] ?? 0);
  const y = (p[i + 1] ?? 0) - (p[j + 1] ?? 0);
  const z = (p[i + 2] ?? 0) - (p[j + 2] ?? 0);
  return x * x + y * y + z * z;
};

/** A midpoint the way PrusaSlicer keeps it: summed in single precision, halved. */
const midpoint = (
  p: Float64Array,
  i: number,
  j: number,
  out: number[],
): void => {
  for (let axis = 0; axis < 3; axis += 1)
    out.push(Math.fround((p[i + axis] ?? 0) + (p[j + axis] ?? 0)) * 0.5);
};

/** A brush ready to test points: its direction, and the limit on a side. */
class Brush {
  readonly sphere: boolean;
  readonly c: Vec;
  readonly dir: Vec;
  readonly radius: number;
  readonly radiusSqr: number;
  /** A side longer than this is split. */
  readonly edgeLimitSqr: number;

  constructor(cursor: Cursor) {
    this.sphere = cursor.kind === 'sphere';
    this.c = cursor.center;
    const dx = cursor.center[0] - cursor.source[0];
    const dy = cursor.center[1] - cursor.source[1];
    const dz = cursor.center[2] - cursor.source[2];
    const length = Math.hypot(dx, dy, dz) || 1;
    this.dir = [dx / length, dy / length, dz / length];
    this.radius = cursor.radius;
    this.radiusSqr = cursor.radius * cursor.radius;
    this.edgeLimitSqr = (cursor.radius / 5) ** 2;
  }

  inside(p: Float64Array, i: number): boolean {
    const dx = this.c[0] - (p[i] ?? 0);
    const dy = this.c[1] - (p[i + 1] ?? 0);
    const dz = this.c[2] - (p[i + 2] ?? 0);
    if (this.sphere) return dx * dx + dy * dy + dz * dz < this.radiusSqr;
    const along = dx * this.dir[0] + dy * this.dir[1] + dz * this.dir[2];
    const px = dx - along * this.dir[0];
    const py = dy - along * this.dir[1];
    const pz = dz - along * this.dir[2];
    return px * px + py * py + pz * pz < this.radiusSqr;
  }

  /** The line through the brush's centre along its direction meets the triangle. */
  pointerIn(p: Float64Array): boolean {
    const q1 = [
      this.c[0] + this.dir[0],
      this.c[1] + this.dir[1],
      this.c[2] + this.dir[2],
    ];
    const q2 = [
      this.c[0] - this.dir[0],
      this.c[1] - this.dir[1],
      this.c[2] - this.dir[2],
    ];
    const corner = (k: number): number[] => [
      p[k * 3] ?? 0,
      p[k * 3 + 1] ?? 0,
      p[k * 3 + 2] ?? 0,
    ];
    const sign = (
      a: number[],
      b: number[],
      c: number[],
      d: number[],
    ): boolean => {
      const bx = (b[0] ?? 0) - (a[0] ?? 0);
      const by = (b[1] ?? 0) - (a[1] ?? 0);
      const bz = (b[2] ?? 0) - (a[2] ?? 0);
      const cx = (c[0] ?? 0) - (a[0] ?? 0);
      const cy = (c[1] ?? 0) - (a[1] ?? 0);
      const cz = (c[2] ?? 0) - (a[2] ?? 0);
      const nx = by * cz - bz * cy;
      const ny = bz * cx - bx * cz;
      const nz = bx * cy - by * cx;
      return (
        nx * ((d[0] ?? 0) - (a[0] ?? 0)) +
          ny * ((d[1] ?? 0) - (a[1] ?? 0)) +
          nz * ((d[2] ?? 0) - (a[2] ?? 0)) >
        0
      );
    };
    const p1 = corner(0);
    const p2 = corner(1);
    const p3 = corner(2);
    if (sign(q1, p1, p2, p3) === sign(q2, p1, p2, p3)) return false;
    const positive = sign(q1, q2, p1, p2);
    return (
      sign(q1, q2, p2, p3) === positive && sign(q1, q2, p3, p1) === positive
    );
  }

  edgeInside(p: Float64Array): boolean {
    for (let side = 0; side < 3; side += 1) {
      const a = side * 3;
      const b = (side < 2 ? side + 1 : 0) * 3;
      if (this.sphere ? this.#sphereLine(p, a, b) : this.#circleLine(p, a, b))
        return true;
    }
    return false;
  }

  // test_line_inside_sphere of TriangleSelector.cpp.
  #sphereLine(p: Float64Array, a: number, b: number): boolean {
    const nx = (p[b] ?? 0) - (p[a] ?? 0);
    const ny = (p[b + 1] ?? 0) - (p[a + 1] ?? 0);
    const nz = (p[b + 2] ?? 0) - (p[a + 2] ?? 0);
    const mx = (p[a] ?? 0) - this.c[0];
    const my = (p[a + 1] ?? 0) - this.c[1];
    const mz = (p[a + 2] ?? 0) - this.c[2];
    const mm = mx * mx + my * my + mz * mz;
    const ex = (p[b] ?? 0) - this.c[0];
    const ey = (p[b + 1] ?? 0) - this.c[1];
    const ez = (p[b + 2] ?? 0) - this.c[2];
    if (mm <= this.radiusSqr || ex * ex + ey * ey + ez * ez <= this.radiusSqr)
      return true;
    const nn = nx * nx + ny * ny + nz * nz;
    const mn = mx * nx + my * ny + mz * nz;
    const discriminant = mn * mn - nn * (mm - this.radiusSqr);
    if (discriminant < 0) return false;
    const root = Math.sqrt(discriminant);
    const t1 = (-mn - root) / nn;
    if (t1 >= 0 && t1 <= 1) return true;
    const t2 = (-mn + root) / nn;
    return t2 >= 0 && t2 <= 1 && root > 0;
  }

  // Circle::is_any_edge_inside_cursor of TriangleSelector.cpp.
  #circleLine(p: Float64Array, a: number, b: number): boolean {
    const ex = (p[b] ?? 0) - (p[a] ?? 0);
    const ey = (p[b + 1] ?? 0) - (p[a + 1] ?? 0);
    const ez = (p[b + 2] ?? 0) - (p[a + 2] ?? 0);
    const length = Math.hypot(ex, ey, ez);
    const sx = ex / length;
    const sy = ey / length;
    const sz = ez / length;
    const t =
      (this.c[0] - (p[a] ?? 0)) * sx +
      (this.c[1] - (p[a + 1] ?? 0)) * sy +
      (this.c[2] - (p[a + 2] ?? 0)) * sz;
    const vx = (p[a] ?? 0) + t * sx - this.c[0];
    const vy = (p[a + 1] ?? 0) + t * sy - this.c[1];
    const vz = (p[a + 2] ?? 0) + t * sz - this.c[2];
    const along = vx * this.dir[0] + vy * this.dir[1] + vz * this.dir[2];
    const distance = vx * vx + vy * vy + vz * vz - along * along;
    return distance < this.radiusSqr && t >= 0 && t <= length;
  }
}

/**
 * The painting of one part for one tool, supports or seams: the subdivision
 * of each painted triangle, made and changed as PrusaSlicer makes it.
 */
export class PaintSelector {
  readonly mesh: PaintMesh;
  readonly #roots = new Map<number, Tri>();

  constructor(mesh: PaintMesh, paint?: ReadonlyMap<number, string>) {
    this.mesh = mesh;
    for (const [facet, text] of paint ?? []) {
      if (facet < 0 || facet >= mesh.count) continue;
      const node = decodePaint(text);
      if (node) this.#roots.set(facet, this.#grow(this.#rootOf(facet), node));
    }
  }

  /** The painted triangles of the mesh. */
  get painted(): number {
    return this.#roots.size;
  }

  /** Paints with the brush from the triangle under it, as select_patch does. */
  selectPatch(
    facet: number,
    cursor: Cursor,
    state: PaintState,
    highlight?: { readonly degrees: number; readonly down: Vec },
  ): Set<number> {
    const brush = new Brush(cursor);
    const touched = new Set<number>();
    const limit = highlight ? Math.cos((highlight.degrees * Math.PI) / 180) : 0;
    const queue = [facet];
    const visited = new Set<number>();
    // The queue grows as it is read, as PrusaSlicer's does.
    for (const current of queue) {
      if (
        !visited.has(current) &&
        (!highlight || this.#downness(current, highlight.down) >= limit)
      ) {
        if (this.#select(current, brush, state)) {
          touched.add(current);
          for (let j = 0; j < 3; j += 1) {
            const neighbor = this.mesh.neighbors[current * 3 + j] ?? -1;
            if (
              neighbor >= 0 &&
              (brush.sphere ||
                dot3(this.mesh.normals, neighbor * 3, brush.dir, 0) < 0)
            )
              queue.push(neighbor);
          }
        }
      }
      visited.add(current);
    }
    return touched;
  }

  /**
   * Paints the triangles that turn from the one under the pointer by less
   * than `degrees` at each step, as a smart fill does.
   */
  smartFill(
    facet: number,
    degrees: number,
    state: PaintState,
    highlight?: { readonly degrees: number; readonly down: Vec },
  ): Set<number> {
    const chosen = new Set<Tri>();
    const visited = new Set<Tri>();
    const angleLimit = Math.cos((degrees * Math.PI) / 180) - EPSILON;
    const highlightLimit = highlight
      ? Math.cos((highlight.degrees * Math.PI) / 180)
      : 0;
    const gaps: number[] = [];
    const queue: Tri[] = [this.#rootOf(facet)];
    for (const current of queue) {
      if (
        !visited.has(current) &&
        (!highlight ||
          this.#downness(current.facet, highlight.down) >= highlightLimit)
      ) {
        if (current.children) {
          for (const child of current.children)
            if (!visited.has(child)) queue.push(child);
        } else chosen.add(current);
        if (current.depth === 0) {
          for (let j = 0; j < 3; j += 1) {
            const neighbor = this.mesh.neighbors[current.facet * 3 + j] ?? -1;
            if (neighbor < 0) continue;
            const next = this.#rootOf(neighbor);
            if (visited.has(next)) continue;
            const turn = Math.min(
              Math.max(
                dot3(
                  this.mesh.normals,
                  neighbor * 3,
                  this.mesh.normals,
                  current.facet * 3,
                ),
                0,
              ),
              1,
            );
            if (turn >= angleLimit) queue.push(next);
            else if (this.#area(neighbor) <= GAP_AREA) gaps.push(neighbor);
          }
        }
      }
      visited.add(current);
    }
    this.#fillGaps(gaps, chosen);

    const touched = new Set<number>();
    for (const leaf of chosen) {
      leaf.state = state;
      touched.add(leaf.facet);
    }
    for (const one of touched) {
      const root = this.#roots.get(one);
      if (root) this.#removeUseless(root);
    }
    return touched;
  }

  /** Takes every painting of the part away. */
  clear(): Set<number> {
    const touched = new Set(this.#roots.keys());
    this.#roots.clear();
    return touched;
  }

  /**
   * The painting as a 3MF project writes it: one text a painted triangle.
   * A triangle whose painting is gone is left out.
   */
  serialize(): Map<number, string> {
    const out = new Map<number, string>();
    for (const [facet, root] of [...this.#roots].sort(([a], [b]) => a - b)) {
      if (root.sides === 0 && root.state === 0) continue;
      out.set(facet, encodePaint(root));
    }
    return out;
  }

  /** Calls `leaf` for each painted leaf triangle, with its corners. */
  leaves(
    leaf: (facet: number, state: number, corners: Float64Array) => void,
  ): void {
    // A stack of its own, so a deep subdivision needs no deep recursion.
    const pending: Tri[] = [...this.#roots.values()];
    for (let tri = pending.pop(); tri; tri = pending.pop()) {
      if (tri.children) pending.push(...tri.children);
      else if (tri.state !== 0) leaf(tri.facet, tri.state, tri.p);
    }
  }

  #downness(facet: number, down: Vec): number {
    return dot3(this.mesh.normals, facet * 3, down, 0);
  }

  #area(facet: number): number {
    const c = this.mesh.corners;
    const i = facet * 9;
    const ux = (c[i + 3] ?? 0) - (c[i] ?? 0);
    const uy = (c[i + 4] ?? 0) - (c[i + 1] ?? 0);
    const uz = (c[i + 5] ?? 0) - (c[i + 2] ?? 0);
    const vx = (c[i + 6] ?? 0) - (c[i] ?? 0);
    const vy = (c[i + 7] ?? 0) - (c[i + 1] ?? 0);
    const vz = (c[i + 8] ?? 0) - (c[i + 2] ?? 0);
    return (
      Math.hypot(uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx) / 2
    );
  }

  /** The unsplit, unpainted triangle of the mesh, or the one kept for it. */
  #rootOf(facet: number): Tri {
    const known = this.#roots.get(facet);
    if (known) return known;
    const p = new Float64Array(9);
    for (let k = 0; k < 9; k += 1) p[k] = this.mesh.corners[facet * 9 + k] ?? 0;
    const root: Tri = { sides: 0, side: 0, state: 0, p, depth: 0, facet };
    this.#roots.set(facet, root);
    return root;
  }

  /** Splits a triangle as a read subdivision says, and gives the leaves their states. */
  #grow(root: Tri, top: PaintNode): Tri {
    const pending: [Tri, PaintNode][] = [[root, top]];
    for (let pair = pending.pop(); pair; pair = pending.pop()) {
      const [tri, node] = pair;
      if (node.sides === 0 || !node.children) {
        tri.state = node.state;
        continue;
      }
      this.#split(tri, node.sides, node.side);
      tri.children?.forEach((child, at) => {
        const next = node.children?.[at];
        if (next) pending.push([child, next]);
      });
    }
    return root;
  }

  // select_triangle: the triangle and its subdivision under the brush.
  #select(facet: number, brush: Brush, state: PaintState): boolean {
    const known = this.#roots.get(facet);
    const root = known ?? this.#rootOf(facet);
    if (!this.#selectRecursive(root, brush, state)) {
      if (!known) this.#roots.delete(facet);
      return false;
    }
    this.#removeUseless(root);
    if (root.sides === 0 && root.state === 0) this.#roots.delete(facet);
    return true;
  }

  /**
   * select_triangle_recursive of TriangleSelector.cpp, with a stack of its
   * own, so a deep subdivision needs no deep recursion. It answers whether
   * the brush reaches the triangle.
   */
  #selectRecursive(root: Tri, brush: Brush, state: PaintState): boolean {
    const pending = [root];
    for (let tri = pending.pop(); tri; tri = pending.pop()) {
      let inside = 0;
      for (let corner = 0; corner < 3; corner += 1)
        if (brush.inside(tri.p, corner * 3)) inside += 1;
      if (inside === 0 && !brush.pointerIn(tri.p) && !brush.edgeInside(tri.p)) {
        if (tri === root) return false;
        continue;
      }
      if (inside === 3) {
        delete tri.children;
        tri.sides = 0;
        tri.side = 0;
        tri.state = state;
        continue;
      }
      if (!tri.children && tri.state === state) continue;
      if (!tri.children) this.#splitByLength(tri, brush.edgeLimitSqr);
      pending.push(...(tri.children ?? []));
    }
    return true;
  }

  // split_triangle: the sides longer than the limit are split.
  #splitByLength(tri: Tri, limitSqr: number): void {
    const sides = [
      squared(tri.p, 6, 3),
      squared(tri.p, 0, 6),
      squared(tri.p, 3, 0),
    ];
    const split: number[] = [];
    let keep = -1;
    sides.forEach((side, at) => {
      if (side > limitSqr) split.push(at);
      else keep = at;
    });
    if (split.length === 0) return;
    this.#split(tri, split.length, split.length === 2 ? keep : (split[0] ?? 0));
  }

  // perform_split: the children of a split, each with the state of its parent.
  #split(tri: Tri, sides: number, side: number): void {
    const p = tri.p;
    const at = (k: number): number => ((side + k) % 3) * 3;
    const corners: number[][] = [];
    const v = (k: number): number[] => [
      p[at(k)] ?? 0,
      p[at(k) + 1] ?? 0,
      p[at(k) + 2] ?? 0,
    ];
    const mid = (i: number, j: number): number[] => {
      const out: number[] = [];
      midpoint(p, at(i), at(j), out);
      return out;
    };
    if (sides === 1) {
      const m = mid(2, 1);
      corners.push([...v(0), ...v(1), ...m], [...m, ...v(2), ...v(0)]);
    } else if (sides === 2) {
      const m01 = mid(1, 0);
      const m20 = mid(0, 2);
      corners.push(
        [...v(0), ...m01, ...m20],
        [...m01, ...v(1), ...m20],
        [...v(1), ...v(2), ...m20],
      );
    } else {
      const m01 = mid(1, 0);
      const m12 = mid(2, 1);
      const m20 = mid(0, 2);
      corners.push(
        [...v(0), ...m01, ...m20],
        [...m01, ...v(1), ...m12],
        [...m12, ...v(2), ...m20],
        [...m01, ...m12, ...m20],
      );
    }
    tri.sides = sides;
    tri.side = side;
    tri.children = corners.map((points) => ({
      sides: 0,
      side: 0,
      state: tri.state,
      p: Float64Array.from(points),
      depth: tri.depth + 1,
      facet: tri.facet,
    }));
  }

  /**
   * remove_useless_children: children that are leaves of one state go. The
   * splits are visited children first, from a list of their own, so a deep
   * subdivision needs no deep recursion.
   */
  #removeUseless(root: Tri): boolean {
    const splits: Tri[] = [];
    const pending = [root];
    for (let tri = pending.pop(); tri; tri = pending.pop())
      if (tri.children) {
        splits.push(tri);
        pending.push(...tri.children);
      }
    let removed = false;
    for (let at = splits.length - 1; at >= 0; at -= 1) {
      const tri = splits[at];
      const [first] = tri?.children ?? [];
      if (
        !tri?.children ||
        !first ||
        tri.children.some(
          (child) =>
            child.children !== undefined || child.state !== first.state,
        )
      )
        continue;
      tri.state = first.state;
      delete tri.children;
      tri.sides = 0;
      tri.side = 0;
      removed = true;
    }
    return removed;
  }

  // seed_fill_fill_gaps: a small unfilled area next to the fill joins it.
  #fillGaps(candidates: readonly number[], chosen: Set<Tri>): void {
    const visited = new Set<Tri>();
    for (const start of candidates) {
      const first = this.#rootOf(start);
      if (visited.has(first)) continue;
      if (chosen.has(first) || first.children) {
        visited.add(first);
        continue;
      }
      const touchesFill = [0, 1, 2].some((j) => {
        const neighbor = this.mesh.neighbors[start * 3 + j] ?? -1;
        const root = neighbor >= 0 ? this.#roots.get(neighbor) : undefined;
        return root !== undefined && !root.children && chosen.has(root);
      });
      if (!touchesFill) continue;
      let area = 0;
      let gap: Tri[] = [];
      const queue: Tri[] = [first];
      for (const current of queue) {
        if (visited.has(current)) continue;
        if (current.depth === 0) area += this.#area(current.facet);
        if (area > GAP_AREA) {
          for (const one of gap) visited.delete(one);
          gap = [];
          break;
        }
        if (current.children) {
          for (const child of current.children)
            if (!visited.has(child)) queue.push(child);
        } else if (area < GAP_AREA) gap.push(current);
        if (current.depth === 0) {
          for (let j = 0; j < 3; j += 1) {
            const neighbor = this.mesh.neighbors[current.facet * 3 + j] ?? -1;
            if (neighbor < 0) continue;
            const next = this.#rootOf(neighbor);
            if (!visited.has(next) && !(chosen.has(next) && !next.children))
              queue.push(next);
          }
        }
        visited.add(current);
      }
      for (const one of gap) chosen.add(one);
    }
  }
}
