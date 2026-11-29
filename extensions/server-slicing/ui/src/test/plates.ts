// Plates in the states the object list and its settings draw, for the
// stories and the browser tests.
import { BoxGeometry } from 'three';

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
