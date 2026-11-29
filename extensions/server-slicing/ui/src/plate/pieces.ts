// The pieces a cut or a split makes of a part: where each stands, what it
// keeps of the part's painting, and its volumes. Plain functions; the plate
// store applies what they answer.
import type { BufferGeometry } from 'three';

import type { CutPiece } from './mesh-cut';
import { painted, type PartPaint } from './paint';
import {
  type Modifier,
  orient,
  type Part,
  type Solid,
  type VolumeKey,
} from './part';

/**
 * The painting of a new mesh's triangles, from the triangle of the old mesh
 * each one was. A triangle the old mesh did not have is left unpainted.
 */
export const paintFrom = (
  paint: PartPaint | undefined,
  sources: ArrayLike<number>,
): PartPaint | undefined => {
  if (!painted(paint) || !paint) return undefined;
  const supports = new Map<number, string>();
  const seam = new Map<number, string>();
  for (let at = 0; at < sources.length; at += 1) {
    const source = sources[at] ?? -1;
    if (source < 0) continue;
    const support = paint.supports.get(source);
    const seamed = paint.seam.get(source);
    if (support) supports.set(at, support);
    if (seamed) seam.set(at, seamed);
  }
  const next = { supports, seam };
  return painted(next) ? next : undefined;
};

/**
 * Where a new mesh in a part's own coordinates stands so it is exactly where
 * those triangles stood in the part: the part's turn, its footprint and lift
 * worked out for the new mesh.
 */
export const standingLike = (
  part: Part,
  geometry: BufferGeometry,
): Pick<Part, 'local' | 'size' | 'x' | 'y' | 'z'> => {
  const was = orient(part.geometry, part.rotation);
  const now = orient(geometry, part.rotation);
  return {
    local: now.local,
    size: now.size,
    x: part.x - was.centre[0] + now.centre[0],
    y: part.y - was.centre[1] + now.centre[1],
    z: part.z - was.floor + now.floor,
  };
};

/**
 * The solids a part's new mesh is made of: each run of its triangles that
 * came from one solid of the part, in order, with that solid's name and
 * settings. `solidOf` names the solid of each new triangle.
 */
export const solidsFrom = (
  part: Part,
  solidOf: readonly number[],
): { solids?: readonly Solid[] } => {
  const solids = part.solids;
  if (!solids) return {};
  const out: Solid[] = [];
  solidOf.forEach((solid, at) => {
    const last = out.at(-1);
    const from = solids[solid];
    if (!from) return;
    if (last && solidOf[at - 1] === solid) {
      out[out.length - 1] = { ...last, last: at };
      return;
    }
    out.push({ name: from.name, settings: from.settings, first: at, last: at });
  });
  return out.length > 0 ? { solids: out } : {};
};

/** The solid each triangle of a part's mesh belongs to. */
export const solidIndex = (part: Part): ((triangle: number) => number) => {
  const solids = part.solids ?? [];
  return (triangle) => {
    const at = solids.findIndex(
      (solid) => triangle >= solid.first && triangle <= solid.last,
    );
    return Math.max(0, at);
  };
};

/**
 * The solids and the order of volumes of one side of a cut: each volume of
 * the part that kept triangles on that side, then the modifiers it kept.
 */
export const volumesOfPiece = (
  part: Part,
  piece: CutPiece,
  modifiers: readonly Modifier[],
): { solids?: readonly Solid[]; order?: readonly VolumeKey[] } => {
  const ids = new Set(modifiers.map((modifier) => modifier.id));
  if (!part.solids) {
    const order = part.order?.filter(
      (key) => key.kind === 'solid' || ids.has(key.id),
    );
    return order ? { order } : {};
  }
  const kept: number[] = [];
  const solids: Solid[] = [];
  piece.volumes.forEach((range, at) => {
    const solid = part.solids?.[at];
    if (!range || !solid) return;
    kept.push(at);
    solids.push({ ...solid, first: range[0], last: range[1] });
  });
  const order = part.order
    ?.map((key): VolumeKey | undefined => {
      if (key.kind === 'modifier') return ids.has(key.id) ? key : undefined;
      const index = kept.indexOf(key.index);
      return index < 0 ? undefined : { kind: 'solid', index };
    })
    .filter((key) => key !== undefined);
  return { solids, ...(order ? { order } : {}) };
};
