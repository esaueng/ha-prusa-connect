// A closed mesh cut by a plane into the part above it and the part below it,
// each closed again with a flat cap where the plane cut it, and a mesh split
// into the pieces that share no edge, a sealed cavity kept with its solid.
//
// The cut works on the mesh's own triangles. A corner on the plane stays a
// corner of both sides, so a cut along the mesh's own edges splits no
// triangle. A triangle the plane crosses is split along it, its corners kept
// in their order, so a triangle the plane does not cross keeps its place in
// the order of corners and its painting with it. The edges each side leaves
// open make loops on the plane, the outline of its cap; a loop that turns
// the other way is a hole in the one around it. The cap is cut into
// triangles by earcut, which three.js ships as ShapeUtils.triangulateShape.
// Each piece is checked to be closed at the places it is written in before
// it is answered: every edge is met by exactly two triangles, one each way.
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
  | 'uncapped'
  /**
   * The pieces would not be sound solids at the places written: an edge or
   * a corner not met as a closed surface meets it, a flat or a repeated
   * triangle, or volumes that do not add up to the whole.
   */
  | 'unsound';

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

/** The smallest area a triangle may have, in square millimetres. */
const FLAT = 1e-12;

/**
 * True when a mesh of nine numbers a triangle is a sound solid as written:
 * no triangle is flat or comes twice, every edge is met by exactly two
 * triangles going opposite ways, and the triangles round each corner form
 * one fan, so no two surfaces touch at a point.
 */
export const isSoundSolid = (corners: Float32Array): boolean => {
  const { positions, triangles } = weld(corners);
  const seen = new Set<string>();
  for (let at = 0; at + 2 < triangles.length; at += 3) {
    const a = triangles[at] ?? 0;
    const b = triangles[at + 1] ?? 0;
    const c = triangles[at + 2] ?? 0;
    if (a === b || b === c || a === c) return false;
    const key = [a, b, c].sort((x, y) => x - y).join(',');
    if (seen.has(key)) return false;
    seen.add(key);
    const ux = (positions[b * 3] ?? 0) - (positions[a * 3] ?? 0);
    const uy = (positions[b * 3 + 1] ?? 0) - (positions[a * 3 + 1] ?? 0);
    const uz = (positions[b * 3 + 2] ?? 0) - (positions[a * 3 + 2] ?? 0);
    const vx = (positions[c * 3] ?? 0) - (positions[a * 3] ?? 0);
    const vy = (positions[c * 3 + 1] ?? 0) - (positions[a * 3 + 1] ?? 0);
    const vz = (positions[c * 3 + 2] ?? 0) - (positions[a * 3 + 2] ?? 0);
    const area =
      Math.hypot(uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx) / 2;
    if (area < FLAT) return false;
  }
  if (!isClosed(triangles)) return false;
  // Round each corner, the triangles that meet it must follow each other
  // across their shared edges in one ring.
  const around = new Map<number, number[]>();
  for (let triangle = 0; triangle * 3 < triangles.length; triangle += 1)
    for (let side = 0; side < 3; side += 1) {
      const corner = triangles[triangle * 3 + side] ?? 0;
      const list = around.get(corner);
      if (list) list.push(triangle);
      else around.set(corner, [triangle]);
    }
  for (const [corner, faces] of around) {
    // Each face round the corner leads, across the edge after the corner, to
    // the face whose edge before the corner is that edge's other way.
    const after = new Map<number, number>();
    const before = new Map<number, number>();
    for (const face of faces) {
      const k = [0, 1, 2].find((side) => triangles[face * 3 + side] === corner);
      if (k === undefined) return false;
      const next = triangles[face * 3 + ((k + 1) % 3)] ?? 0;
      const previous = triangles[face * 3 + ((k + 2) % 3)] ?? 0;
      after.set(face, next);
      before.set(previous, face);
    }
    let face = faces[0] ?? 0;
    let walked = 0;
    do {
      const next = before.get(after.get(face) ?? -1);
      if (next === undefined) return false;
      face = next;
      walked += 1;
    } while (face !== faces[0] && walked <= faces.length);
    if (walked !== faces.length) return false;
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

/** The fewest millimetres a corner may be from the plane and still be off it. */
const NEAR = 1e-7;
/**
 * How many steps of a 32-bit number, at the mesh's largest coordinate, a
 * corner may be from the plane and still count as on it. A mesh holds its
 * corners as 32-bit numbers, which step by 15 nanometres at 137 mm, so a place
 * the cut made nearer a corner than a few steps would be written at the corner
 * itself.
 */
const ON_PLANE_STEPS = 16;

/** How near the plane a corner counts as on it, for a mesh of this size. */
export const onPlaneTolerance = (size: number): number =>
  Math.max(NEAR, ON_PLANE_STEPS * Math.max(Math.abs(size), 1) * 2 ** -23);

/**
 * Cuts one welded, closed volume. New corners are added to `positions`.
 * `source` is the mesh's number of the volume's first triangle.
 *
 * A corner within onPlaneTolerance of the plane is on it. A triangle with no
 * corner on the far side of the plane stays whole on its side, with its place
 * in the mesh, so a cut along the mesh's own edges splits nothing. A triangle
 * lying in the plane goes with the side its face looks away from. A triangle
 * with corners on both sides is split along the plane. Each side is then
 * closed with a cap of its own over the edges it left open.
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
  let size = 0;
  for (const value of mesh.positions) size = Math.max(size, Math.abs(value));
  const near = onPlaneTolerance(size);
  const distance = new Float64Array(count);
  for (let corner = 0; corner < count; corner += 1) {
    const value =
      nx * (mesh.positions[corner * 3] ?? 0) +
      ny * (mesh.positions[corner * 3 + 1] ?? 0) +
      nz * (mesh.positions[corner * 3 + 2] ?? 0) -
      plane.offset;
    distance[corner] = Math.abs(value) <= near ? 0 : value;
    // A corner on the plane is put exactly on it, so both caps lie in one
    // plane and meet whatever way each is cut into triangles.
    if (distance[corner] === 0 && value !== 0)
      for (const [axis, along] of [nx, ny, nz].entries())
        positions[corner * 3 + axis] =
          (positions[corner * 3 + axis] ?? 0) - value * along;
  }
  const sideOf = (corner: number): number => Math.sign(distance[corner] ?? 0);

  // The corner where the plane crosses an edge between the two sides, made
  // once for both of the edge's triangles.
  const crossings = new Map<number, number>();
  const crossing = (a: number, b: number): number => {
    const key = a < b ? edgeKey(a, b) : edgeKey(b, a);
    const known = crossings.get(key);
    if (known !== undefined) return known;
    const da = distance[a] ?? 0;
    const db = distance[b] ?? 0;
    const share = da / (da - db);
    const id = positions.length / 3;
    for (let axis = 0; axis < 3; axis += 1) {
      const from = positions[a * 3 + axis] ?? 0;
      const to = positions[b * 3 + axis] ?? 0;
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

  for (let triangle = 0; triangle * 3 < mesh.triangles.length; triangle += 1) {
    const corners = [
      mesh.triangles[triangle * 3] ?? 0,
      mesh.triangles[triangle * 3 + 1] ?? 0,
      mesh.triangles[triangle * 3 + 2] ?? 0,
    ];
    const sides = corners.map(sideOf);
    const ups = sides.filter((side) => side > 0).length;
    const downs = sides.filter((side) => side < 0).length;
    if (ups === 0 && downs === 0) {
      // In the plane: its face looks up out of the part below, or down out
      // of the part above.
      put(
        facing(positions, corners, plane.normal) < 0,
        source + triangle,
        ...corners,
      );
      continue;
    }
    if (downs === 0 || ups === 0) {
      put(downs === 0, source + triangle, ...corners);
      continue;
    }
    split.add(source + triangle);
    const onPlane = sides.indexOf(0);
    if (onPlane >= 0) {
      // One corner on the plane and one on each side: two triangles.
      const p = corners[onPlane] ?? 0;
      const q = corners[(onPlane + 1) % 3] ?? 0;
      const r = corners[(onPlane + 2) % 3] ?? 0;
      const x = crossing(q, r);
      put(sideOf(q) > 0, -1, p, q, x);
      put(sideOf(r) > 0, -1, p, x, r);
      continue;
    }
    // The corner alone on its side, then the next two in the triangle's order.
    const lone = sides.findIndex((side) => (ups === 1 ? side > 0 : side < 0));
    const p = corners[lone] ?? 0;
    const q = corners[(lone + 1) % 3] ?? 0;
    const r = corners[(lone + 2) % 3] ?? 0;
    const pq = crossing(p, q);
    const rp = crossing(r, p);
    const loneUp = sideOf(p) > 0;
    put(loneUp, -1, p, pq, rp);
    put(!loneUp, -1, pq, q, r, pq, r, rp);
  }

  // The plane's own two axes, so the open edges can be drawn flat on it.
  const [ux, uy, uz] =
    Math.abs(nx) < 0.9 ? normalized([0, nz, -ny]) : normalized([-nz, 0, nx]);
  const [vx, vy, vz] = normalized([
    ny * uz - nz * uy,
    nz * ux - nx * uz,
    nx * uy - ny * ux,
  ]);
  // Where the two sides leave the same edges open, each the other way, the
  // cap of the part above is the cap of the part below turned over, so the
  // two meet triangle for triangle.
  const openBelow = openEdgesOf(out.below);
  const openAbove = openEdgesOf(out.above);
  const mirrored =
    openBelow.size === openAbove.size &&
    [...openBelow].every((key) => {
      const from = Math.floor(key / 0x100000000);
      return openAbove.has(edgeKey(key - from * 0x100000000, from));
    });
  let belowCap: number[] = [];
  for (const up of [false, true]) {
    if (up && mirrored) {
      for (let at = 0; at + 2 < belowCap.length; at += 3)
        put(
          true,
          -1,
          belowCap[at] ?? 0,
          belowCap[at + 2] ?? 0,
          belowCap[at + 1] ?? 0,
        );
      continue;
    }
    // Drawn from the side the cap looks out of: up from the part below,
    // down from the part above, so an outline turns left either way.
    const turn = up ? -1 : 1;
    const flat = (corner: number): Vector2 => {
      const x = positions[corner * 3] ?? 0;
      const y = positions[corner * 3 + 1] ?? 0;
      const z = positions[corner * 3 + 2] ?? 0;
      return new Vector2(
        x * ux + y * uy + z * uz,
        turn * (x * vx + y * vy + z * vz),
      );
    };
    const cap = capOf(up ? out.above : out.below, flat);
    if (cap === 'uncapped') return cap;
    if (!up) belowCap = cap;
    for (let at = 0; at < cap.length; at += 3)
      put(up, -1, cap[at] ?? 0, cap[at + 1] ?? 0, cap[at + 2] ?? 0);
  }
  return out;
};

/** The edges, from corner to corner, that no other triangle meets the other way. */
const openEdgesOf = (triangles: readonly number[]): Set<number> => {
  const edges = new Set<number>();
  for (let at = 0; at + 2 < triangles.length; at += 3)
    for (let side = 0; side < 3; side += 1)
      edges.add(
        edgeKey(
          triangles[at + side] ?? 0,
          triangles[at + ((side + 1) % 3)] ?? 0,
        ),
      );
  const open = new Set<number>();
  for (const key of edges) {
    const from = Math.floor(key / 0x100000000);
    if (!edges.has(edgeKey(key - from * 0x100000000, from))) open.add(key);
  }
  return open;
};

/** The sign of the way a triangle's face looks along a direction. */
const facing = (
  positions: readonly number[],
  corners: readonly number[],
  direction: readonly [number, number, number],
): number => {
  const at = (corner: number, axis: number): number =>
    positions[(corners[corner] ?? 0) * 3 + axis] ?? 0;
  const ux = at(1, 0) - at(0, 0);
  const uy = at(1, 1) - at(0, 1);
  const uz = at(1, 2) - at(0, 2);
  const vx = at(2, 0) - at(0, 0);
  const vy = at(2, 1) - at(0, 1);
  const vz = at(2, 2) - at(0, 2);
  return (
    (uy * vz - uz * vy) * direction[0] +
    (uz * vx - ux * vz) * direction[1] +
    (ux * vy - uy * vx) * direction[2]
  );
};

/**
 * The cap of one side: triangles over the loops of the edges its triangles
 * leave open, which all lie on the plane. `flat` draws a corner on the plane
 * as seen from outside the cap, where an outline turns left and a hole turns
 * right. None when nothing is open; 'uncapped' when the open edges do not
 * close into loops or the cap does not cover them.
 */
const capOf = (
  triangles: readonly number[],
  flat: (corner: number) => Vector2,
): number[] | 'uncapped' => {
  const edges = new Set<number>();
  for (let at = 0; at + 2 < triangles.length; at += 3)
    for (let side = 0; side < 3; side += 1)
      edges.add(
        edgeKey(
          triangles[at + side] ?? 0,
          triangles[at + ((side + 1) % 3)] ?? 0,
        ),
      );
  // An open edge is one no triangle of this side meets the other way; the
  // cap goes round it the other way. Two outlines may touch at a corner, so
  // a corner may start more than one edge.
  const next = new Map<number, number[]>();
  let open = 0;
  for (const key of edges) {
    const from = Math.floor(key / 0x100000000);
    const to = key - from * 0x100000000;
    if (edges.has(edgeKey(to, from))) continue;
    const starts = next.get(to);
    if (starts) starts.push(from);
    else next.set(to, [from]);
    open += 1;
  }
  if (open === 0) return [];

  // At a corner two outlines share, a loop keeps to its own outline, so
  // outlines that touch come out as loops of their own.
  const loops: number[][] = [];
  const take = (at: number, from: number | undefined): number | undefined => {
    const starts = next.get(at);
    if (!starts || starts.length === 0) return undefined;
    let chosen = 0;
    if (starts.length > 1 && from !== undefined) {
      const here = flat(at);
      const back = flat(from).sub(here);
      let best = -Infinity;
      starts.forEach((to, index) => {
        const out = flat(to).sub(here);
        // The angle turned from the way in, the most to the left first.
        const angle = Math.atan2(
          back.x * out.y - back.y * out.x,
          back.x * out.x + back.y * out.y,
        );
        // Measured round from the way back, the outline's own edge on is
        // the one furthest round; the other outline's edge comes sooner.
        const round = angle < 0 ? angle + 2 * Math.PI : angle;
        if (round > best) {
          best = round;
          chosen = index;
        }
      });
    }
    const [to] = starts.splice(chosen, 1);
    return to;
  };
  for (const start of next.keys()) {
    while ((next.get(start)?.length ?? 0) > 0) {
      const loop: number[] = [start];
      let from: number | undefined;
      let at = start;
      for (let steps = 0; steps <= open; steps += 1) {
        const to = take(at, from);
        if (to === undefined) return 'uncapped';
        from = at;
        at = to;
        if (at === start) break;
        loop.push(at);
      }
      if (at !== start) return 'uncapped';
      loops.push(loop);
    }
  }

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

  const cap: number[] = [];
  for (const [outer, its] of holesOf) {
    const corners = [outer.loop, ...its.map((hole) => hole.loop)].flat();
    const points = [outer.points, ...its.map((hole) => hole.points)].flat();
    const faces = ShapeUtils.triangulateShape(
      outer.points.map((point) => point.clone()),
      its.map((hole) => hole.points.map((point) => point.clone())),
    );
    // Earcut lays every triangle of one call the same way round; the cap
    // turns left as it is drawn.
    let sum = 0;
    for (const [a = 0, b = 0, c = 0] of faces)
      sum += areaOf([points[a], points[b], points[c]].filter(isPoint));
    const group: number[] = [];
    for (const [a = 0, b = 0, c = 0] of faces) {
      const [first, second, third] = [corners[a], corners[b], corners[c]];
      if (first === undefined || second === undefined || third === undefined)
        return 'uncapped';
      if (sum < 0) group.push(first, third, second);
      else group.push(first, second, third);
    }
    const placeOf = new Map<number, Vector2>();
    corners.forEach((corner, at) => {
      const point = points[at];
      if (point) placeOf.set(corner, point);
    });
    cap.push(...keepEveryCorner(group, placeOf));
    // The cap covers the outline less its holes, or it is not a cap of it.
    const expected =
      outer.area + its.reduce((total, hole) => total + hole.area, 0);
    if (Math.abs(Math.abs(sum) - expected) > 1e-6 * Math.max(expected, 1))
      return 'uncapped';
  }
  return cap;
};

/**
 * Earcut leaves out a corner of a loop that lies on the line between its
 * neighbours, and may cut a flat triangle along such a line where it joins a
 * hole to its outline. Either would leave edges no cap triangle meets. So a
 * flat triangle is dropped, and a triangle with a corner of the loops on one
 * of its sides is split there in two, until no corner lies on a side. The
 * triangles keep their way round. `placeOf` draws each corner on the plane.
 */
const keepEveryCorner = (
  cap: readonly number[],
  placeOf: ReadonlyMap<number, Vector2>,
): number[] => {
  const at = (corner: number): Vector2 => placeOf.get(corner) ?? new Vector2();
  let span = 0;
  for (const point of placeOf.values())
    span = Math.max(span, Math.abs(point.x), Math.abs(point.y));
  const hair = 1e-9 * Math.max(span, 1);
  const twice = (a: number, b: number, c: number): number => {
    const p = at(a);
    const q = at(b);
    const r = at(c);
    return (q.x - p.x) * (r.y - p.y) - (r.x - p.x) * (q.y - p.y);
  };
  let out: number[] = [];
  for (let k = 0; k + 2 < cap.length; k += 3) {
    const [a = 0, b = 0, c = 0] = [cap[k], cap[k + 1], cap[k + 2]];
    if (Math.abs(twice(a, b, c)) > hair * hair) out.push(a, b, c);
  }
  /** True when a corner lies on the side from `a` to `b`, between them. */
  const onSide = (corner: number, a: number, b: number): boolean => {
    if (corner === a || corner === b) return false;
    const p = at(a);
    const q = at(b);
    const v = at(corner);
    const length = Math.hypot(q.x - p.x, q.y - p.y);
    if (length === 0) return false;
    const off =
      Math.abs((q.x - p.x) * (v.y - p.y) - (v.x - p.x) * (q.y - p.y)) / length;
    const along =
      ((v.x - p.x) * (q.x - p.x) + (v.y - p.y) * (q.y - p.y)) / length;
    return off <= hair && along > hair && along < length - hair;
  };
  const corners = [...placeOf.keys()];
  for (let pass = 0; pass <= corners.length; pass += 1) {
    let changed = false;
    const next: number[] = [];
    for (let k = 0; k + 2 < out.length; k += 3) {
      const tri = [out[k] ?? 0, out[k + 1] ?? 0, out[k + 2] ?? 0];
      let done = false;
      for (let side = 0; side < 3 && !done; side += 1) {
        const a = tri[side] ?? 0;
        const b = tri[(side + 1) % 3] ?? 0;
        const c = tri[(side + 2) % 3] ?? 0;
        const corner = corners.find((one) => onSide(one, a, b));
        if (corner === undefined) continue;
        next.push(a, corner, c, corner, b, c);
        done = true;
        changed = true;
      }
      if (!done) next.push(...tri);
    }
    out = next;
    if (!changed) break;
  }
  return out;
};

const isPoint = (point: Vector2 | undefined): point is Vector2 =>
  point !== undefined;

const normalized = (
  vector: readonly [number, number, number],
): readonly [number, number, number] => {
  const length = Math.hypot(...vector) || 1;
  return [vector[0] / length, vector[1] / length, vector[2] / length];
};

/**
 * One side of a volume's cut at the places it is written in: each corner
 * rounded to the 32-bit number a mesh holds, the corners that round to one
 * place joined, and a triangle the cut made whose corners then meet left
 * out. Two places the cut made a hair apart become one, as they will be in
 * the file, so the closed check reads what the slicer reads.
 */
const settled = (
  positions: readonly number[],
  triangles: readonly number[],
  sources: readonly number[],
): { positions: number[]; triangles: number[]; sources: number[] } => {
  const ids = new Map<string, number>();
  const idOf = new Int32Array(positions.length / 3).fill(-1);
  const out: number[] = [];
  const corner = (id: number): number => {
    const known = idOf[id] ?? -1;
    if (known >= 0) return known;
    const x = Math.fround(positions[id * 3] ?? 0);
    const y = Math.fround(positions[id * 3 + 1] ?? 0);
    const z = Math.fround(positions[id * 3 + 2] ?? 0);
    const key = `${String(x)},${String(y)},${String(z)}`;
    let next = ids.get(key);
    if (next === undefined) {
      next = out.length / 3;
      ids.set(key, next);
      out.push(x, y, z);
    }
    idOf[id] = next;
    return next;
  };
  const kept: number[] = [];
  const keptSources: number[] = [];
  for (let at = 0; at + 2 < triangles.length; at += 3) {
    const a = corner(triangles[at] ?? 0);
    const b = corner(triangles[at + 1] ?? 0);
    const c = corner(triangles[at + 2] ?? 0);
    const source = sources[at / 3] ?? -1;
    if (source < 0 && (a === b || b === c || a === c)) continue;
    kept.push(a, b, c);
    keptSources.push(source);
  }
  return { positions: out, triangles: kept, sources: keptSources };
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

/** How far the two pieces' volumes may be from the whole, as a share of it. */
export const CUT_VOLUME_TOLERANCE = 1e-6;

/**
 * Cuts a mesh by a plane. Each volume, a run of the mesh's triangles, is cut
 * on its own and must be closed. `volumes` lists the runs; none is the whole
 * mesh as one volume.
 *
 * Every cut passes a last gate before it is answered: both pieces are sound
 * solids at the places written (isSoundSolid), and their volumes add up to
 * the whole within CUT_VOLUME_TOLERANCE. Where a plane through a corner
 * meets two surfaces that touch only there, as at the middle of a saddle,
 * the pieces would touch at that corner too; the cut is then made again with
 * the plane moved a hair off it. A cut no try gets through is refused.
 */
export const cutMesh = (
  corners: Float32Array,
  plane: MeshPlane,
  volumes: readonly (readonly [number, number])[] = [],
): CutResult | CutRefusal => {
  const runs: readonly (readonly [number, number])[] =
    volumes.length > 0 ? volumes : [[0, corners.length / 9 - 1]];
  const whole = volumeOf(corners);
  const sound = (cut: CutResult): boolean =>
    isSoundSolid(cut.above.corners) &&
    isSoundSolid(cut.below.corners) &&
    Math.abs(cut.above.volume + cut.below.volume - whole) <=
      CUT_VOLUME_TOLERANCE * Math.abs(whole);
  const first = cutAt(corners, plane, runs);
  if (first === 'open' || first === 'missed') return first;
  if (typeof first !== 'string' && sound(first)) return first;
  let size = 0;
  for (const value of corners) size = Math.max(size, Math.abs(value));
  const step = Math.max(1e-4, 4 * onPlaneTolerance(size));
  for (let tries = 1; tries <= 4; tries += 1)
    for (const way of [1, -1]) {
      const moved = cutAt(
        corners,
        { normal: plane.normal, offset: plane.offset + way * tries * step },
        runs,
      );
      if (typeof moved !== 'string' && sound(moved)) return moved;
    }
  return first === 'uncapped' ? first : 'unsound';
};

/** One try of a cut, before the last gate. */
const cutAt = (
  corners: Float32Array,
  plane: MeshPlane,
  runs: readonly (readonly [number, number])[],
): CutResult | CutRefusal => {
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
    for (const [triangles, sources, into, all] of [
      [cut.above, cut.aboveSources, above, positionsAbove],
      [cut.below, cut.belowSources, below, positionsBelow],
    ] as const) {
      const placed = settled(positions, triangles, sources);
      // A piece that is not closed at the places it is written in is no
      // solid, whatever it was before they were rounded.
      if (!isClosed(placed.triangles)) return 'uncapped';
      const offset = all.length / 3;
      all.push(...placed.positions);
      into.push({
        triangles: placed.triangles.map((id) => id + offset),
        sources: placed.sources,
      });
    }
  }
  const result = {
    above: pieceOf(positionsAbove, above),
    below: pieceOf(positionsBelow, below),
    split,
  };
  // A sliver the plane's own shift made is no piece.
  const whole = Math.abs(volumeOf(corners));
  const least = 1e-4 * whole;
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

/** The volume enclosed by some of a mesh's triangles, each nine numbers. */
const volumeOfTriangles = (
  corners: Float32Array,
  triangles: readonly number[],
): number => {
  const picked = new Float32Array(triangles.length * 9);
  triangles.forEach((triangle, at) => {
    picked.set(corners.subarray(triangle * 9, triangle * 9 + 9), at * 9);
  });
  return volumeOf(picked);
};

/**
 * How many times some of a mesh's triangles wind round a point: about 1
 * inside a closed shell that faces out, -1 inside one that faces in, 0
 * outside. It sums the solid angle of each triangle seen from the point
 * (Van Oosterom and Strackee).
 */
const windingAt = (
  corners: Float32Array,
  triangles: readonly number[],
  point: readonly [number, number, number],
): number => {
  let sum = 0;
  for (const triangle of triangles) {
    const at = triangle * 9;
    const ax = (corners[at] ?? 0) - point[0];
    const ay = (corners[at + 1] ?? 0) - point[1];
    const az = (corners[at + 2] ?? 0) - point[2];
    const bx = (corners[at + 3] ?? 0) - point[0];
    const by = (corners[at + 4] ?? 0) - point[1];
    const bz = (corners[at + 5] ?? 0) - point[2];
    const cx = (corners[at + 6] ?? 0) - point[0];
    const cy = (corners[at + 7] ?? 0) - point[1];
    const cz = (corners[at + 8] ?? 0) - point[2];
    const la = Math.hypot(ax, ay, az);
    const lb = Math.hypot(bx, by, bz);
    const lc = Math.hypot(cx, cy, cz);
    const triple =
      ax * (by * cz - bz * cy) +
      ay * (bz * cx - bx * cz) +
      az * (bx * cy - by * cx);
    const below =
      la * lb * lc +
      (ax * bx + ay * by + az * bz) * lc +
      (bx * cx + by * cy + bz * cz) * la +
      (cx * ax + cy * ay + cz * az) * lb;
    sum += 2 * Math.atan2(triple, below);
  }
  return sum / (4 * Math.PI);
};

/**
 * A point a hair off the middle of a triangle, the way its face looks, or
 * none for a flat triangle.
 */
const probeOf = (
  corners: Float32Array,
  triangle: number,
): [number, number, number] | undefined => {
  const at = triangle * 9;
  const a = [corners[at] ?? 0, corners[at + 1] ?? 0, corners[at + 2] ?? 0];
  const b = [corners[at + 3] ?? 0, corners[at + 4] ?? 0, corners[at + 5] ?? 0];
  const c = [corners[at + 6] ?? 0, corners[at + 7] ?? 0, corners[at + 8] ?? 0];
  const u = [0, 1, 2].map((k) => (b[k] ?? 0) - (a[k] ?? 0));
  const v = [0, 1, 2].map((k) => (c[k] ?? 0) - (a[k] ?? 0));
  const [ux = 0, uy = 0, uz = 0] = u;
  const [vx = 0, vy = 0, vz = 0] = v;
  const normal = [uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx];
  const length = Math.hypot(...normal);
  if (length === 0) return undefined;
  // A thousandth of the triangle's own size off its face.
  const hair = 1e-3 * Math.sqrt(length);
  return [0, 1, 2].map(
    (k) =>
      ((a[k] ?? 0) + (b[k] ?? 0) + (c[k] ?? 0)) / 3 +
      ((normal[k] ?? 0) / length) * hair,
  ) as [number, number, number];
};

/**
 * The shells of a mesh, as split keeps them: the pieces that share no edge,
 * except that a piece facing in, the inside wall of a sealed cavity, stays
 * with the smallest piece facing out that holds it, as PrusaSlicer keeps a
 * cavity with its solid. Each shell lists its triangles in their order, the
 * shell with the first triangle first.
 */
export const shellsOf = (
  corners: Float32Array,
  first = 0,
  last = corners.length / 9 - 1,
): number[][] => {
  const pieces = piecesOf(corners, first, last);
  const volumes = pieces.map((piece) => volumeOfTriangles(corners, piece));
  const into = pieces.map((_, at) => at);
  pieces.forEach((piece, at) => {
    if ((volumes[at] ?? 0) >= 0) return;
    // A point a hair into the cavity from one of its faces, along the way
    // the face looks: a point on the face itself may lie on a face of the
    // solid too, where the winding is a half and says nothing. A face whose
    // point is still a near half gives way to the next.
    let holder: number | undefined;
    for (const triangle of piece.slice(0, 8)) {
      const probe = probeOf(corners, triangle);
      if (!probe) continue;
      let ambiguous = false;
      let found: number | undefined;
      for (const [index, other] of pieces.entries()) {
        const volume = volumes[index] ?? 0;
        if (index === at || volume <= 0) continue;
        const winding = windingAt(corners, other, probe);
        if (Math.abs(winding - Math.round(winding)) > 0.25) ambiguous = true;
        if (winding < 0.5) continue;
        if (found === undefined || volume < (volumes[found] ?? 0))
          found = index;
      }
      if (ambiguous) continue;
      holder = found;
      break;
    }
    if (holder !== undefined) into[at] = holder;
  });
  const shells = new Map<number, number[]>();
  pieces.forEach((piece, at) => {
    const owner = into[at] ?? at;
    const shell = shells.get(owner) ?? [];
    shell.push(...piece);
    shells.set(owner, shell);
  });
  return [...shells.values()]
    .map((shell) => shell.sort((a, b) => a - b))
    .sort((a, b) => (a[0] ?? 0) - (b[0] ?? 0));
};
