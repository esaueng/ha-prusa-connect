// A closed mesh cut by a plane into the part above it and the part below it,
// each closed again with a flat cap where the plane cut it, and a mesh split
// into the pieces that share no edge.
//
// The cut works on the mesh's own triangles. No corner may lie on the plane,
// so a plane through a corner is moved off it by a tenth of a micrometre, far
// below what a printer draws. Every crossed edge is then crossed at a point of
// its own, and the cut edges always meet in closed loops. Each triangle the
// plane crosses is split in three along the plane, its corners kept in their
// order, so a triangle the plane does not cross keeps its place in the order
// of corners and its painting with it. The loops of cut edges are the outline
// of the cap; a loop whose outline turns the other way is a hole in the
// one around it. The cap is cut into triangles by earcut, which three.js
// ships as ShapeUtils.triangulateShape. Each piece is checked to be closed
// before it is answered: every edge is met by exactly two triangles, one in
// each direction.
import {
  BufferGeometry,
  Float32BufferAttribute,
  ShapeUtils,
  Vector2,
} from 'three';

/** A plane in a mesh's own coordinates: the points p where normal · p = offset. */
export interface MeshPlane {
  readonly normal: readonly [number, number, number];
  readonly offset: number;
}

/**
 * The triangles of a mesh with equal corners joined, so two triangles that
 * share an edge share its two corners.
 */
export interface WeldedMesh {
  /** Three numbers a corner. */
  readonly positions: Float64Array;
  /** Three corners a triangle, in the mesh's order. */
  readonly triangles: Uint32Array;
}

/** Why a mesh could not be cut. */
export type CutRefusal =
  /** A volume of the mesh is not closed, so it has no inside to cap. */
  | 'open'
  /** The plane misses the mesh, or leaves nothing on one side. */
  | 'missed'
  /** The outline the plane cuts could not be closed with a cap. */
  | 'uncapped';

/** One side of a cut: its triangles, each volume's, in the order kept. */
export interface CutPiece {
  /** Nine numbers a triangle: its three corners. */
  readonly corners: Float32Array;
  /**
   * The triangle of the mesh each triangle is, or -1 for a triangle the cut
   * made: a part of a triangle it split, or the cap.
   */
  readonly sources: Int32Array;
  /** The first and the last triangle of each volume, which may be empty. */
  readonly volumes: readonly (readonly [number, number] | undefined)[];
  /** The volume the piece encloses, in the mesh's cubic units. */
  readonly volume: number;
}

export interface CutResult {
  readonly above: CutPiece;
  readonly below: CutPiece;
  /** The triangles of the mesh the plane split, which lose their painting. */
  readonly split: ReadonlySet<number>;
}

/** The corners of a mesh, triangle by triangle, nine numbers a triangle. */
export const cornersOf = (geometry: BufferGeometry): Float32Array => {
  const position = geometry.getAttribute('position');
  const index = geometry.index;
  const count = index?.count ?? position.count;
  const corners = new Float32Array(count * 3);
  for (let at = 0; at < count; at += 1) {
    const vertex = index?.getX(at) ?? at;
    corners[at * 3] = position.getX(vertex);
    corners[at * 3 + 1] = position.getY(vertex);
    corners[at * 3 + 2] = position.getZ(vertex);
  }
  return corners;
};

/**
 * Joins the corners of triangles `first` to `last` that stand at exactly the
 * same place, as PrusaSlicer joins the corners of an STL file.
 */
export const weld = (
  corners: Float32Array,
  first = 0,
  last = corners.length / 9 - 1,
): WeldedMesh => {
  const ids = new Map<string, number>();
  const positions: number[] = [];
  const triangles = new Uint32Array((last - first + 1) * 3);
  for (let corner = first * 3; corner < (last + 1) * 3; corner += 1) {
    const x = corners[corner * 3] ?? 0;
    const y = corners[corner * 3 + 1] ?? 0;
    const z = corners[corner * 3 + 2] ?? 0;
    const key = `${String(x)},${String(y)},${String(z)}`;
    let id = ids.get(key);
    if (id === undefined) {
      id = positions.length / 3;
      ids.set(key, id);
      positions.push(x, y, z);
    }
    triangles[corner - first * 3] = id;
  }
  return { positions: Float64Array.from(positions), triangles };
};

/** A key for the edge from corner `a` to corner `b`. */
const edgeKey = (a: number, b: number): number => a * 0x100000000 + b;

/**
 * True when every edge of the triangles is met by exactly two of them, one
 * going each way: the surface is closed and its faces all point out or all
 * point in. A triangle whose corners meet is left out, as it has no edge.
 */
export const isClosed = (triangles: ArrayLike<number>): boolean => {
  const edges = new Map<number, number>();
  for (let at = 0; at + 2 < triangles.length; at += 3) {
    const corners = [
      triangles[at] ?? 0,
      triangles[at + 1] ?? 0,
      triangles[at + 2] ?? 0,
    ] as const;
    const [a, b, c] = corners;
    if (a === b || b === c || a === c) continue;
    for (let side = 0; side < 3; side += 1) {
      const from = corners[side] ?? 0;
      const to = corners[(side + 1) % 3] ?? 0;
      const key = edgeKey(from, to);
      if (edges.has(key)) return false;
      edges.set(key, to);
    }
  }
  for (const key of edges.keys()) {
    const from = Math.floor(key / 0x100000000);
    const to = key - from * 0x100000000;
    if (!edges.has(edgeKey(to, from))) return false;
  }
  return true;
};

/** The volume a closed mesh encloses, from nine numbers a triangle. */
export const volumeOf = (corners: ArrayLike<number>): number => {
  let sum = 0;
  for (let at = 0; at + 8 < corners.length; at += 9) {
    const ax = corners[at] ?? 0;
    const ay = corners[at + 1] ?? 0;
    const az = corners[at + 2] ?? 0;
    const bx = corners[at + 3] ?? 0;
    const by = corners[at + 4] ?? 0;
    const bz = corners[at + 5] ?? 0;
    const cx = corners[at + 6] ?? 0;
    const cy = corners[at + 7] ?? 0;
    const cz = corners[at + 8] ?? 0;
    sum +=
      ax * (by * cz - bz * cy) +
      ay * (bz * cx - bx * cz) +
      az * (bx * cy - by * cx);
  }
  return sum / 6;
};

/** The signed area of a loop of points, positive when it turns left. */
const areaOf = (loop: readonly Vector2[]): number => {
  let sum = 0;
  for (let at = 0; at < loop.length; at += 1) {
    const a = loop[at];
    const b = loop[(at + 1) % loop.length];
    if (a && b) sum += a.x * b.y - b.x * a.y;
  }
  return sum / 2;
};

/** True when a point is inside a loop, by the number of its sides a ray crosses. */
const inside = (point: Vector2, loop: readonly Vector2[]): boolean => {
  let crossings = false;
  for (let at = 0, before = loop.length - 1; at < loop.length; before = at++) {
    const a = loop[at];
    const b = loop[before];
    if (!a || !b) continue;
    if (
      a.y > point.y !== b.y > point.y &&
      point.x < ((b.x - a.x) * (point.y - a.y)) / (b.y - a.y) + a.x
    )
      crossings = !crossings;
  }
  return crossings;
};

/** The cut of one closed volume: its triangles above and below, by corner. */
interface VolumeCut {
  readonly above: number[];
  readonly below: number[];
  readonly aboveSources: number[];
  readonly belowSources: number[];
}

/**
 * Cuts one welded, closed volume. New corners are added to `positions`.
 * `source` is the mesh's number of the volume's first triangle.
 */
const cutVolume = (
  mesh: WeldedMesh,
  positions: number[],
  plane: MeshPlane,
  source: number,
  split: Set<number>,
): VolumeCut | 'uncapped' => {
  const [nx, ny, nz] = plane.normal;
  const count = mesh.positions.length / 3;
  // How far each corner is above the plane, the plane moved off any corner
  // it passes through.
  const raw = new Float64Array(count);
  for (let corner = 0; corner < count; corner += 1)
    raw[corner] =
      nx * (mesh.positions[corner * 3] ?? 0) +
      ny * (mesh.positions[corner * 3 + 1] ?? 0) +
      nz * (mesh.positions[corner * 3 + 2] ?? 0) -
      plane.offset;
  const shift = clearShift(raw);
  const distance = raw.map((value) => value - shift);
  const isAbove = (corner: number): boolean => (distance[corner] ?? 0) > 0;

  // The corner where the plane crosses an edge, made once for both of the
  // edge's triangles.
  const crossings = new Map<number, number>();
  const crossing = (a: number, b: number): number => {
    const key = a < b ? edgeKey(a, b) : edgeKey(b, a);
    const known = crossings.get(key);
    if (known !== undefined) return known;
    const da = distance[a] ?? 0;
    const db = distance[b] ?? 0;
    const share = Math.min(1, Math.max(0, da / (da - db)));
    const id = positions.length / 3;
    for (let axis = 0; axis < 3; axis += 1) {
      const from = mesh.positions[a * 3 + axis] ?? 0;
      const to = mesh.positions[b * 3 + axis] ?? 0;
      positions.push(from + (to - from) * share);
    }
    crossings.set(key, id);
    return id;
  };

  const out: VolumeCut = {
    above: [],
    below: [],
    aboveSources: [],
    belowSources: [],
  };
  const put = (up: boolean, from: number, ...corners: number[]): void => {
    (up ? out.above : out.below).push(...corners);
    const sources = up ? out.aboveSources : out.belowSources;
    for (let at = 0; at < corners.length; at += 3) sources.push(from);
  };
  /** The cut edges of the part below, each from its start to its end. */
  const edges = new Map<number, number>();

  for (let triangle = 0; triangle * 3 < mesh.triangles.length; triangle += 1) {
    const corners = [
      mesh.triangles[triangle * 3] ?? 0,
      mesh.triangles[triangle * 3 + 1] ?? 0,
      mesh.triangles[triangle * 3 + 2] ?? 0,
    ];
    const sides = corners.map(isAbove);
    const ups = sides.filter(Boolean).length;
    if (ups === 3 || ups === 0) {
      put(ups === 3, source + triangle, ...corners);
      continue;
    }
    split.add(source + triangle);
    // The corner alone on its side, then the next two in the triangle's order.
    const lone = sides.findIndex((side) => side !== (ups === 1 ? false : true));
    const p = corners[lone] ?? 0;
    const q = corners[(lone + 1) % 3] ?? 0;
    const r = corners[(lone + 2) % 3] ?? 0;
    const pq = crossing(p, q);
    const rp = crossing(r, p);
    const loneUp = isAbove(p);
    put(loneUp, -1, p, pq, rp);
    put(!loneUp, -1, pq, q, r, pq, r, rp);
    // The edge the part below leaves open on the plane.
    const [from, to] = loneUp ? [rp, pq] : [pq, rp];
    if (edges.has(from)) return 'uncapped';
    edges.set(from, to);
  }

  if (edges.size === 0) return out;

  // The loops of cut edges, each walked against the open edges of the part
  // below, which is the way round its cap goes.
  const loops: number[][] = [];
  const left = new Map(edges);
  for (const start of edges.keys()) {
    if (!left.has(start)) continue;
    const loop: number[] = [];
    let at: number | undefined = start;
    while (at !== undefined && left.has(at)) {
      loop.push(at);
      const next: number | undefined = left.get(at);
      left.delete(at);
      at = next;
    }
    if (at !== start) return 'uncapped';
    loops.push(loop.reverse());
  }

  // The plane's own two axes, so the loops can be drawn flat on it.
  const [ux, uy, uz] =
    Math.abs(nx) < 0.9 ? normalized([0, nz, -ny]) : normalized([-nz, 0, nx]);
  const [vx, vy, vz] = normalized([
    ny * uz - nz * uy,
    nz * ux - nx * uz,
    nx * uy - ny * ux,
  ]);
  const flat = (corner: number): Vector2 => {
    const x = positions[corner * 3] ?? 0;
    const y = positions[corner * 3 + 1] ?? 0;
    const z = positions[corner * 3 + 2] ?? 0;
    return new Vector2(x * ux + y * uy + z * uz, x * vx + y * vy + z * vz);
  };
  const drawn = loops.map((loop) => {
    const points = loop.map(flat);
    return { loop, points, area: areaOf(points) };
  });
  const outers = drawn.filter((one) => one.area > 0);
  const holes = drawn.filter((one) => one.area < 0);
  const holesOf = new Map(outers.map((outer) => [outer, [] as typeof holes]));
  for (const hole of holes) {
    const first = hole.points[0];
    const around = outers
      .filter((outer) => first && inside(first, outer.points))
      .sort((a, b) => a.area - b.area)[0];
    if (!around) return 'uncapped';
    holesOf.get(around)?.push(hole);
  }

  let capArea = 0;
  for (const [outer, its] of holesOf) {
    const corners = [outer.loop, ...its.map((hole) => hole.loop)].flat();
    const points = [outer.points, ...its.map((hole) => hole.points)].flat();
    const faces = ShapeUtils.triangulateShape(
      outer.points.map((point) => point.clone()),
      its.map((hole) => hole.points.map((point) => point.clone())),
    );
    // Earcut lays every triangle of one call the same way round; the cap of
    // the part below must turn left about the plane's normal.
    let sum = 0;
    for (const [a = 0, b = 0, c = 0] of faces)
      sum += areaOf([points[a], points[b], points[c]].filter(isPoint));
    const flip = sum < 0;
    for (const [a = 0, b = 0, c = 0] of faces) {
      const [first, second, third] = [corners[a], corners[b], corners[c]];
      if (first === undefined || second === undefined || third === undefined)
        return 'uncapped';
      if (flip) {
        put(false, -1, first, third, second);
        put(true, -1, first, second, third);
      } else {
        put(false, -1, first, second, third);
        put(true, -1, first, third, second);
      }
    }
    capArea += Math.abs(sum);
    // The cap covers the outline less its holes, or it is not a cap of it.
    const expected =
      outer.area + its.reduce((total, hole) => total + hole.area, 0);
    if (Math.abs(Math.abs(sum) - expected) > 1e-6 * Math.max(expected, 1))
      return 'uncapped';
  }
  if (capArea <= 0) return 'uncapped';
  return out;
};

/** How near a corner may be to the plane and still not be on it. */
const NEAR = 1e-7;
/** How far the plane moves off a corner it passes through. */
export const CUT_SHIFT = 1e-4;

/**
 * How far to move the plane so no corner is within NEAR of it: none when no
 * corner is, else the first of CUT_SHIFT, -CUT_SHIFT, 2 CUT_SHIFT and on
 * that clears every corner.
 */
const clearShift = (distances: Float64Array): number => {
  const clears = (shift: number): boolean =>
    distances.every((value) => Math.abs(value - shift) > NEAR);
  if (clears(0)) return 0;
  for (let step = 1; step <= 64; step += 1)
    for (const shift of [step * CUT_SHIFT, -step * CUT_SHIFT])
      if (clears(shift)) return shift;
  return CUT_SHIFT / 3;
};

const isPoint = (point: Vector2 | undefined): point is Vector2 =>
  point !== undefined;

const normalized = (
  vector: readonly [number, number, number],
): readonly [number, number, number] => {
  const length = Math.hypot(...vector) || 1;
  return [vector[0] / length, vector[1] / length, vector[2] / length];
};

/** A piece from the triangles of each volume, by corner. */
const pieceOf = (
  positions: readonly number[],
  volumes: readonly { triangles: number[]; sources: number[] }[],
): CutPiece => {
  const total = volumes.reduce((sum, one) => sum + one.triangles.length / 3, 0);
  const corners = new Float32Array(total * 9);
  const sources = new Int32Array(total);
  const ranges: (readonly [number, number] | undefined)[] = [];
  let at = 0;
  for (const volume of volumes) {
    const first = at;
    for (let corner = 0; corner < volume.triangles.length; corner += 1) {
      const id = volume.triangles[corner] ?? 0;
      corners[at * 9 + (corner % 3) * 3] = positions[id * 3] ?? 0;
      corners[at * 9 + (corner % 3) * 3 + 1] = positions[id * 3 + 1] ?? 0;
      corners[at * 9 + (corner % 3) * 3 + 2] = positions[id * 3 + 2] ?? 0;
      if (corner % 3 === 2) {
        sources[at] = volume.sources[(corner - 2) / 3] ?? -1;
        at += 1;
      }
    }
    ranges.push(at > first ? [first, at - 1] : undefined);
  }
  return { corners, sources, volumes: ranges, volume: volumeOf(corners) };
};

/**
 * Cuts a mesh by a plane. Each volume, a run of the mesh's triangles, is cut
 * on its own and must be closed. `volumes` lists the runs; none is the whole
 * mesh as one volume.
 */
export const cutMesh = (
  corners: Float32Array,
  plane: MeshPlane,
  volumes: readonly (readonly [number, number])[] = [],
): CutResult | CutRefusal => {
  const runs: readonly (readonly [number, number])[] =
    volumes.length > 0 ? volumes : [[0, corners.length / 9 - 1]];
  const above: { triangles: number[]; sources: number[] }[] = [];
  const below: { triangles: number[]; sources: number[] }[] = [];
  const split = new Set<number>();
  const positionsAbove: number[] = [];
  const positionsBelow: number[] = [];
  for (const [first, last] of runs) {
    const mesh = weld(corners, first, last);
    if (!isClosed(mesh.triangles)) return 'open';
    const positions = [...mesh.positions];
    const cut = cutVolume(mesh, positions, plane, first, split);
    if (cut === 'uncapped') return cut;
    // Both pieces read their corners from one list, each its own copy.
    const offsetAbove = positionsAbove.length / 3;
    const offsetBelow = positionsBelow.length / 3;
    positionsAbove.push(...positions);
    positionsBelow.push(...positions);
    above.push({
      triangles: cut.above.map((id) => id + offsetAbove),
      sources: cut.aboveSources,
    });
    below.push({
      triangles: cut.below.map((id) => id + offsetBelow),
      sources: cut.belowSources,
    });
    if (
      !isClosed(cut.above.map((id) => id + offsetAbove)) ||
      !isClosed(cut.below.map((id) => id + offsetBelow))
    )
      return 'uncapped';
  }
  const result = {
    above: pieceOf(positionsAbove, above),
    below: pieceOf(positionsBelow, below),
    split,
  };
  // A sliver the plane's own shift made is no piece.
  const whole = Math.abs(volumeOf(corners));
  const least = 1e-5 * whole;
  if (result.above.volume <= least || result.below.volume <= least)
    return 'missed';
  return result;
};

/** A mesh of nine numbers a triangle, with no index. */
export const geometryOf = (corners: Float32Array): BufferGeometry =>
  new BufferGeometry().setAttribute(
    'position',
    new Float32BufferAttribute(corners, 3),
  );

/**
 * The pieces of a mesh that share no edge, as lists of its triangles in their
 * order, the piece with the first triangle first. Triangles that touch only
 * at a corner are pieces of their own, as PrusaSlicer splits them.
 */
export const piecesOf = (
  corners: Float32Array,
  first = 0,
  last = corners.length / 9 - 1,
): number[][] => {
  const mesh = weld(corners, first, last);
  const count = mesh.triangles.length / 3;
  const parent = Int32Array.from({ length: count }, (_, at) => at);
  const root = (at: number): number => {
    let top = at;
    while ((parent[top] ?? top) !== top) top = parent[top] ?? top;
    let walk = at;
    while ((parent[walk] ?? walk) !== top) {
      const next = parent[walk] ?? walk;
      parent[walk] = top;
      walk = next;
    }
    return top;
  };
  const owner = new Map<number, number>();
  for (let triangle = 0; triangle < count; triangle += 1)
    for (let side = 0; side < 3; side += 1) {
      const a = mesh.triangles[triangle * 3 + side] ?? 0;
      const b = mesh.triangles[triangle * 3 + ((side + 1) % 3)] ?? 0;
      const key = a < b ? edgeKey(a, b) : edgeKey(b, a);
      const other = owner.get(key);
      if (other === undefined) owner.set(key, triangle);
      else {
        const ra = root(triangle);
        const rb = root(other);
        if (ra !== rb) parent[Math.max(ra, rb)] = Math.min(ra, rb);
      }
    }
  const pieces = new Map<number, number[]>();
  for (let triangle = 0; triangle < count; triangle += 1) {
    const top = root(triangle);
    let piece = pieces.get(top);
    if (!piece) {
      piece = [];
      pieces.set(top, piece);
    }
    piece.push(first + triangle);
  }
  return [...pieces.values()];
};
