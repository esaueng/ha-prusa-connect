// What the Measure tool measures between two picks on the plate, as
// PrusaSlicer's measure tool does: a corner, a place on an edge, or a face.
// A pick is taken on the bed, in mm, when it is made. Plain arithmetic; the
// Measure store keeps the picks.
import { Vector3 } from 'three';

import type { Triple } from './transforms';

/** One pick: a corner, a place on an edge with the edge's two ends, or a face. */
export type MeasureFeature =
  | { readonly kind: 'point'; readonly point: Triple }
  | {
      readonly kind: 'edge';
      readonly point: Triple;
      readonly from: Triple;
      readonly to: Triple;
    }
  | { readonly kind: 'face'; readonly point: Triple; readonly normal: Triple };

/** One value between two picks: a length in mm or an angle in degrees. */
export interface Measurement {
  readonly kind: 'distance' | 'planes' | 'toPlane' | 'toLine' | 'angle';
  readonly value: number;
  readonly unit: 'mm' | 'degree';
}

/** How near two directions may be and still count as parallel, in degrees. */
export const PARALLEL_DEGREES = 0.5;

const vector = (triple: Triple): Vector3 => new Vector3(...triple);

const degreesBetween = (a: Vector3, b: Vector3): number =>
  (Math.acos(
    Math.min(1, Math.abs(a.clone().normalize().dot(b.clone().normalize()))),
  ) *
    180) /
  Math.PI;

/** The direction of an edge pick, or of a face's normal. */
const directionOf = (feature: MeasureFeature): Vector3 | undefined => {
  if (feature.kind === 'edge')
    return vector(feature.to).sub(vector(feature.from));
  if (feature.kind === 'face') return vector(feature.normal);
  return undefined;
};

/** How far a point is from the line through an edge. */
const toLine = (point: Vector3, from: Vector3, to: Vector3): number => {
  const along = to.clone().sub(from);
  const length = along.length();
  if (length === 0) return point.distanceTo(from);
  return point.clone().sub(from).cross(along).length() / length;
};

/**
 * The values between two picks: always the distance between the places
 * picked; between two faces the angle between them, and their distance when
 * they are parallel; between a pick and a face the distance to the face's
 * plane; between a pick and an edge the distance to its line; between two
 * edges, or an edge and a face, the angle between them.
 */
export const measurements = (
  first: MeasureFeature,
  second: MeasureFeature,
): Measurement[] => {
  const a = vector(first.point);
  const b = vector(second.point);
  const out: Measurement[] = [
    { kind: 'distance', value: a.distanceTo(b), unit: 'mm' },
  ];
  const da = directionOf(first);
  const db = directionOf(second);
  if (first.kind === 'face' && second.kind === 'face' && da && db) {
    const angle = degreesBetween(da, db);
    out.push({ kind: 'angle', value: angle, unit: 'degree' });
    if (angle <= PARALLEL_DEGREES)
      out.push({
        kind: 'planes',
        value: Math.abs(da.clone().normalize().dot(b.clone().sub(a))),
        unit: 'mm',
      });
    return out;
  }
  const face = [first, second].find((one) => one.kind === 'face');
  const other = face === first ? second : first;
  if (face?.kind === 'face' && other.kind === 'point') {
    const normal = vector(face.normal).normalize();
    out.push({
      kind: 'toPlane',
      value: Math.abs(normal.dot(vector(other.point).sub(vector(face.point)))),
      unit: 'mm',
    });
    return out;
  }
  if (da && db) {
    // An edge and a face meet at the angle between the edge and the plane.
    const angle = degreesBetween(da, db);
    out.push({
      kind: 'angle',
      value: first.kind === second.kind ? angle : 90 - angle,
      unit: 'degree',
    });
    return out;
  }
  const edge = [first, second].find((one) => one.kind === 'edge');
  if (edge?.kind === 'edge') {
    const point = edge === first ? b : a;
    out.push({
      kind: 'toLine',
      value: toLine(point, vector(edge.from), vector(edge.to)),
      unit: 'mm',
    });
  }
  return out;
};

/** The places on screen a pick snaps to, in CSS pixels. */
export const SNAP_PX = { corner: 10, edge: 6 } as const;

/**
 * The pick a press on a triangle makes: its nearest corner when the press is
 * within SNAP_PX.corner of it on screen, else the nearest place on its
 * nearest edge within SNAP_PX.edge, else the face. `screen` turns a place on
 * the bed into CSS pixels.
 */
export const snapPick = (
  corners: readonly [Vector3, Vector3, Vector3],
  hit: Vector3,
  normal: Vector3,
  screen: (point: Vector3) => { x: number; y: number },
): MeasureFeature => {
  const at = screen(hit);
  const distance = (point: Vector3): number => {
    const on = screen(point);
    return Math.hypot(on.x - at.x, on.y - at.y);
  };
  const nearest = [...corners].sort((p, q) => distance(p) - distance(q))[0];
  if (nearest && distance(nearest) <= SNAP_PX.corner)
    return { kind: 'point', point: [nearest.x, nearest.y, nearest.z] };
  let best:
    { place: Vector3; from: Vector3; to: Vector3; gap: number } | undefined;
  for (let side = 0; side < 3; side += 1) {
    const from = corners[side];
    const to = corners[(side + 1) % 3];
    if (!from || !to) continue;
    const along = to.clone().sub(from);
    const share = Math.min(
      1,
      Math.max(0, hit.clone().sub(from).dot(along) / (along.lengthSq() || 1)),
    );
    const place = from.clone().addScaledVector(along, share);
    const gap = distance(place);
    if (!best || gap < best.gap) best = { place, from, to, gap };
  }
  if (best && best.gap <= SNAP_PX.edge)
    return {
      kind: 'edge',
      point: [best.place.x, best.place.y, best.place.z],
      from: [best.from.x, best.from.y, best.from.z],
      to: [best.to.x, best.to.y, best.to.z],
    };
  const unit = normal.clone().normalize();
  return {
    kind: 'face',
    point: [hit.x, hit.y, hit.z],
    normal: [unit.x, unit.y, unit.z],
  };
};
