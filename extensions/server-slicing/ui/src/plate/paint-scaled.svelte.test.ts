// A brush on a part scaled more on one axis than another paints the round
// patch the view shows, measured on the bed, not an oval stretched along the
// part's longer axis.
import { BoxGeometry, Vector3 } from 'three';
import { describe, expect, it } from 'vitest';

import { PAINT_STATES } from './paint-codec';
import { PaintSelector } from './paint-selector';
import { PaintStroke, paintMeshOfPart } from './paint-stroke';
import { worldMatrix } from './part';
import { Plate } from './plate.svelte';

const bed = { min_x: 0, min_y: 0, max_x: 250, max_y: 210, height: 220 };

/** The box on the bed that the painted triangles of the part cover. */
const paintedExtent = (plate: Plate): Vector3 => {
  const [part] = plate.parts;
  if (!part?.paint) throw new Error('nothing was painted');
  const selector = new PaintSelector(
    paintMeshOfPart(part),
    part.paint.supports,
  );
  const world = worldMatrix(part);
  const min = new Vector3(Infinity, Infinity, Infinity);
  const max = new Vector3(-Infinity, -Infinity, -Infinity);
  const point = new Vector3();
  selector.leaves((_facet, _state, corners) => {
    for (let corner = 0; corner < 3; corner += 1) {
      point.fromArray(corners, corner * 3).applyMatrix4(world);
      min.min(point);
      max.max(point);
    }
  });
  return max.sub(min);
};

describe('a brush on a part scaled unevenly', () => {
  it.each([[[500, 50, 100]], [[1000, 10, 100]], [[100, 100, 100]]] as const)(
    'paints a patch as round as the brush on a part scaled %j',
    (scales) => {
      const plate = new Plate(() => bed);
      plate.add(
        {
          parts: [{ geometry: new BoxGeometry(20, 20, 20).toNonIndexed() }],
          preservePlacement: false,
        },
        'box.stl',
      );
      const id = plate.parts[0]?.id ?? '';
      plate.stretch(id, [...scales]);
      const [part] = plate.parts;
      if (!part) throw new Error('no part');
      // The middle of the top face, and the eye straight above it.
      const top = new Vector3(part.x, part.y, part.size.height);
      // The top face of a box is its triangles 8 and 9.
      const stroke = new PaintStroke(part, {
        tool: 'supports',
        cursor: 'sphere',
        state: PAINT_STATES.enforce,
        radius: 2,
        angle: 30,
      });
      expect(
        stroke.at({ face: 8, point: top, eye: top.clone().setZ(top.z + 50) }),
      ).toBe(true);
      expect(stroke.finish(plate)).toBe('kept');
      const extent = paintedExtent(plate);
      // A sphere of 2 mm covers 4 mm across, or the whole face where the
      // face is narrower; the triangles a patch is cut into reach a little
      // past its edge.
      const face = [(20 * scales[0]) / 100, (20 * scales[1]) / 100];
      [extent.x, extent.y].forEach((across, axis) => {
        expect(across).toBeGreaterThan(Math.min(3, (face[axis] ?? 0) - 0.01));
        expect(across).toBeLessThan(7);
      });
    },
  );
});
