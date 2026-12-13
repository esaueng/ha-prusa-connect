// Plates in the states the object list and its settings draw, for the
// stories and the browser tests.
import { BoxGeometry } from 'three';

import { PAINT_STATES, type PaintState } from '../plate/paint-codec';
import { PaintSelector } from '../plate/paint-selector';
import { paintMeshOfPart } from '../plate/paint-stroke';
import type { PaintTool } from '../plate/paint';
import { Plate } from '../plate/plate.svelte';
import { bed } from '../views/prepare-panel/prepare-fixtures';

const add = (plate: Plate, name: string, size: number): string => {
  plate.add(
    {
      parts: [{ geometry: new BoxGeometry(size, size, size).toNonIndexed() }],
      preservePlacement: false,
    },
    name,
  );
  const id = plate.parts.at(-1)?.id;
  if (!id) throw new Error('no part was added');
  return id;
};

/** A plate with no parts. */
export const emptyPlate = (): Plate => new Plate(() => bed);

/**
 * Three objects: a bracket with its own infill and a modifier with five
 * walls, a clip with a support blocker, and a spacer hidden in the view. The
 * bracket is selected, or its modifier when `modifier` is set.
 */
export const objectsPlate = (
  select: 'none' | 'object' | 'modifier' | 'blocker' = 'object',
): Plate => {
  const plate = new Plate(() => bed);
  const bracket = add(plate, 'bracket.stl', 30);
  plate.setSetting({ part: bracket }, 'infill', 40);
  plate.setSetting({ part: bracket }, 'pattern', 'gyroid');
  plate.setSetting({ part: bracket }, 'supports', 'everywhere');
  const walls = plate.addModifier(bracket, 'ParameterModifier', 'box');
  if (walls) {
    plate.renameModifier({ part: bracket, modifier: walls }, 'Top walls');
    plate.setSetting({ part: bracket, modifier: walls }, 'walls', 5);
  }
  const clip = add(plate, 'clip.3mf', 20);
  const blocker = plate.addModifier(clip, 'SupportBlocker', 'cylinder');
  const spacer = add(plate, 'spacer.step', 10);
  plate.setHidden(spacer, true);

  if (select === 'none') plate.clearSelection();
  else if (select === 'object') plate.press(bracket, false);
  else if (select === 'modifier' && walls) plate.pressModifier(bracket, walls);
  else if (select === 'blocker' && blocker) plate.pressModifier(clip, blocker);
  return plate;
};

/**
 * One box of 20 mm selected, for the transform panel: as added, lifted and
 * turned, or scaled more on one axis than the others.
 */
export const transformPlate = (
  state: 'added' | 'moved' | 'stretched' = 'added',
): Plate => {
  const plate = new Plate(() => bed);
  const id = add(plate, 'block.stl', 20);
  plate.press(id, false);
  if (state === 'moved') {
    plate.place(id, { x: 60, y: 40, z: 5 });
    plate.turn('z', 30);
  }
  if (state === 'stretched') plate.stretch(id, [150, 100, 50]);
  return plate;
};

/**
 * Paints with a sphere of `radius` mm at a place in a part's own
 * coordinates, as a stroke there would.
 */
export const paintAt = (
  plate: Plate,
  id: string,
  tool: PaintTool,
  center: readonly [number, number, number],
  radius: number,
  state: PaintState = PAINT_STATES.enforce,
): void => {
  const part = plate.parts.find((one) => one.id === id);
  if (!part) throw new Error(`no part ${id}`);
  const mesh = paintMeshOfPart(part);
  const selector = new PaintSelector(mesh, part.paint?.[tool]);
  // The face nearest the place is where a press there would land.
  let face = 0;
  let best = Infinity;
  for (let at = 0; at < mesh.count; at += 1) {
    let distance = 0;
    for (let axis = 0; axis < 3; axis += 1) {
      const middle =
        ((mesh.corners[at * 9 + axis] ?? 0) +
          (mesh.corners[at * 9 + 3 + axis] ?? 0) +
          (mesh.corners[at * 9 + 6 + axis] ?? 0)) /
        3;
      distance += (middle - (center[axis] ?? 0)) ** 2;
    }
    if (distance < best) {
      best = distance;
      face = at;
    }
  }
  selector.selectPatch(
    face,
    {
      kind: 'sphere',
      center,
      source: [center[0], center[1], center[2] - 100],
      radius,
    },
    state,
  );
  plate.paint(id, tool, selector.serialize());
};

/**
 * The objects of `objectsPlate`, the bracket painted with a support enforcer
 * under it and a seam enforcer on one side, in paint mode.
 */
export const paintedPlate = (): Plate => {
  const plate = objectsPlate('object');
  const bracket = plate.parts[0]?.id;
  if (!bracket) throw new Error('no bracket');
  paintAt(plate, bracket, 'supports', [0, 0, -15], 8);
  paintAt(plate, bracket, 'seam', [15, 0, 0], 4);
  plate.mode = 'paint';
  return plate;
};
