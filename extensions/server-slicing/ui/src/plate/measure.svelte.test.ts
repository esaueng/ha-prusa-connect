// The Measure tool: what it measures between two picks, worked out by hand,
// how a press snaps to a corner or an edge, and the store that keeps the
// picks of one revision of the plate.
import { Vector3 } from 'three';
import { describe, expect, it } from 'vitest';

import { Measure } from './measure.svelte';
import {
  type MeasureFeature,
  measurements,
  snapPick,
  SNAP_PX,
} from './measurements';

const corner = (x: number, y: number, z: number): MeasureFeature => ({
  kind: 'point',
  point: [x, y, z],
});
const face = (
  point: [number, number, number],
  normal: [number, number, number],
): MeasureFeature => ({ kind: 'face', point, normal });
const edge = (
  from: [number, number, number],
  to: [number, number, number],
): MeasureFeature => ({ kind: 'edge', point: from, from, to });

const valuesOf = (first: MeasureFeature, second: MeasureFeature) =>
  Object.fromEntries(
    measurements(first, second).map((one) => [one.kind, one.value]),
  );

describe('what the Measure tool measures', () => {
  it('measures the distance between two corners', () => {
    expect(valuesOf(corner(0, 0, 0), corner(3, 4, 12))).toEqual({
      distance: 13,
    });
  });

  it('measures the angle between two faces, and their distance when they are parallel', () => {
    const top = face([0, 0, 20], [0, 0, 1]);
    const bottom = face([5, 5, 0], [0, 0, -1]);
    const values = valuesOf(top, bottom);
    expect(values.angle).toBeCloseTo(0, 9);
    expect(values.planes).toBeCloseTo(20, 9);
    const tilted = face([0, 0, 0], [0, Math.SQRT1_2, Math.SQRT1_2]);
    const leaning = valuesOf(top, tilted);
    expect(leaning.angle).toBeCloseTo(45, 9);
    expect(leaning.planes).toBeUndefined();
  });

  it('measures from a corner to the plane of a face, and to the line of an edge', () => {
    expect(
      valuesOf(corner(7, 2, 9), face([0, 0, 4], [0, 0, 1])).toPlane,
    ).toBeCloseTo(5, 9);
    expect(
      valuesOf(edge([0, 0, 0], [10, 0, 0]), corner(5, 3, 4)).toLine,
    ).toBeCloseTo(5, 9);
  });

  it('measures the angle between two edges, and between an edge and a face', () => {
    expect(
      valuesOf(edge([0, 0, 0], [1, 0, 0]), edge([0, 0, 0], [1, 1, 0])).angle,
    ).toBeCloseTo(45, 9);
    // An edge standing straight up meets the bed's plane at 90°.
    expect(
      valuesOf(edge([0, 0, 0], [0, 0, 5]), face([0, 0, 0], [0, 0, 1])).angle,
    ).toBeCloseTo(90, 9);
  });
});

describe('a press of the Measure tool', () => {
  // A triangle on the bed, seen from straight above at a pixel a millimetre.
  const corners = [
    new Vector3(0, 0, 0),
    new Vector3(100, 0, 0),
    new Vector3(0, 100, 0),
  ] as const;
  const screen = (point: Vector3) => ({ x: point.x, y: -point.y });
  const up = new Vector3(0, 0, 1);

  it('snaps to a corner near it, then to an edge near it, and else takes the face', () => {
    expect(
      snapPick(corners, new Vector3(SNAP_PX.corner - 1, 0.5, 0), up, screen),
    ).toEqual(corner(0, 0, 0));
    const onEdge = snapPick(
      corners,
      new Vector3(50, SNAP_PX.edge - 1, 0),
      up,
      screen,
    );
    expect(onEdge.kind).toBe('edge');
    expect(onEdge.point).toEqual([50, 0, 0]);
    const inside = snapPick(corners, new Vector3(30, 30, 0), up, screen);
    expect(inside).toEqual(face([30, 30, 0], [0, 0, 1]));
  });
});

describe('the picks', () => {
  it('keeps two picks of one plate, starts again on a third, and has none once the plate changed', () => {
    const measure = new Measure();
    expect(measure.picksAt(3)).toEqual([]);
    measure.pick(corner(0, 0, 0), 3);
    expect(measure.resultsAt(3)).toEqual([]);
    measure.pick(corner(0, 0, 10), 3);
    expect(measure.resultsAt(3)).toEqual([
      { kind: 'distance', value: 10, unit: 'mm' },
    ]);
    measure.pick(corner(1, 1, 1), 3);
    expect(measure.picksAt(3)).toHaveLength(1);
    // A change of the plate leaves no picks, and a pick then starts again.
    expect(measure.picksAt(4)).toEqual([]);
    measure.pick(corner(2, 2, 2), 4);
    expect(measure.picksAt(4)).toEqual([corner(2, 2, 2)]);
    measure.clear();
    expect(measure.picksAt(4)).toEqual([]);
  });
});
