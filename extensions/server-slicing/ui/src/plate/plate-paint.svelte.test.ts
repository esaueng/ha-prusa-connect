// The painting of a part on the plate: Undo, the transforms that leave it in
// the part's own coordinates, a copy, and the project the plate is sliced as.
import {
  BoxGeometry,
  BufferGeometry,
  Float32BufferAttribute,
  Matrix4,
  Vector3,
} from 'three';
import { commands } from 'vitest/browser';
import { describe, expect, it } from 'vitest';

import { paintAt, paintedPlate } from '../test/plates';
import { readMeshFile } from '../views/prepare-panel/mesh-import';
import { ThreeMFArchive } from '../views/prepare-panel/three-mf-archive';
import { PAINT_STATES, decodePaint } from './paint-codec';
import { reorderMap } from './paint';
import { PaintStroke, type StrokeBrush } from './paint-stroke';
import { worldMatrix } from './part';
import { Plate } from './plate.svelte';
import { makeProject } from './project-3mf';

const bed = { min_x: 0, min_y: 0, max_x: 250, max_y: 210, height: 220 };

const onePart = (): { plate: Plate; id: string } => {
  const plate = new Plate(() => bed);
  plate.add(
    {
      parts: [{ geometry: new BoxGeometry(20, 20, 20).toNonIndexed() }],
      preservePlacement: false,
    },
    'cube.stl',
  );
  const id = plate.parts[0]?.id ?? '';
  return { plate, id };
};

/** A box between two corners, its triangles listed with no index. */
const boxBetween = (
  min: [number, number, number],
  max: [number, number, number],
): BufferGeometry =>
  new BoxGeometry(max[0] - min[0], max[1] - min[1], max[2] - min[2])
    .toNonIndexed()
    .translate(
      (min[0] + max[0]) / 2,
      (min[1] + max[1]) / 2,
      (min[2] + max[2]) / 2,
    );

/** Meshes with no index as one. */
const merged = (...meshes: BufferGeometry[]): BufferGeometry => {
  const points = meshes.flatMap((mesh) => [
    ...mesh.getAttribute('position').array,
  ]);
  for (const mesh of meshes) mesh.dispose();
  return new BufferGeometry().setAttribute(
    'position',
    new Float32BufferAttribute(points, 3),
  );
};

/**
 * The painted plate the Go tests slice with a real PrusaSlicer: two tees with
 * support on enforcers alone, one brushed with a support enforcer under its
 * right arm, and two blocks, one brushed with a seam enforcer on the middle of
 * its side at X 160. Every place is on the bed, in millimetres, and inside
 * the 200 mm bed of PrusaSlicer's own default profile.
 */
const paintedFixture = (): Plate => {
  const plate = new Plate(() => bed);
  const add = (geometry: BufferGeometry, name: string): string => {
    plate.add({ parts: [{ geometry }], preservePlacement: true }, name);
    const id = plate.parts.at(-1)?.id;
    if (!id) throw new Error('no part was added');
    return id;
  };
  const tee = (x: number): BufferGeometry =>
    merged(
      boxBetween([x - 5, 95, 0], [x + 5, 105, 20]),
      boxBetween([x - 20, 95, 20], [x + 20, 105, 25]),
    );
  const painted = add(tee(40), 'Painted');
  const unpainted = add(tee(100), 'Unpainted');
  for (const id of [painted, unpainted])
    plate.setSetting({ part: id }, 'supports', 'enforcers');
  // The right arm reaches from X 45 to 60; the brush is under its middle.
  paintAt(plate, painted, 'supports', [53, 100, 20], 6);

  const seamed = add(boxBetween([140, 85, 0], [160, 115, 10]), 'Seamed');
  add(boxBetween([170, 85, 0], [190, 115, 10]), 'Unseamed');
  paintAt(plate, seamed, 'seam', [160, 100, 5], 4);
  return plate;
};

const FIXTURE = './testdata/plate-paint.3mf';
const FIXTURE_FILE = 'src/plate/testdata/plate-paint.3mf';

const modelOf = async (blob: Blob): Promise<string> => {
  const archive = new ThreeMFArchive(new Uint8Array(await blob.arrayBuffer()));
  return new TextDecoder().decode(await archive.read('3D/3dmodel.model'));
};

describe('the painting of a part', () => {
  it('is one step of Undo, and moves the plate on to a new revision', () => {
    const { plate, id } = onePart();
    const revision = plate.revision;
    paintAt(plate, id, 'supports', [0, 0, -10], 4);
    const painted = plate.parts[0]?.paint;
    expect(painted?.supports.size).toBeGreaterThan(0);
    expect(painted?.seam.size).toBe(0);
    expect(plate.revision).toBe(revision + 1);
    expect(plate.canUndo).toBe(true);

    // The same painting again is no change and no step.
    plate.paint(id, 'supports', new Map(painted?.supports));
    expect(plate.revision).toBe(revision + 1);

    plate.undo();
    expect(plate.parts[0]?.paint).toBeUndefined();
    expect(plate.revision).toBe(revision + 2);
  });

  it('stays where it was painted when the part moves, turns, scales and lies flat', () => {
    const { plate, id } = onePart();
    paintAt(plate, id, 'seam', [10, 0, 0], 3);
    const paint = plate.parts[0]?.paint;
    expect(paint).toBeDefined();
    const before = { x: plate.parts[0]?.x, rotation: plate.parts[0]?.rotation };

    plate.beginMove();
    plate.moveBy(30, -12);
    plate.endMove();
    plate.rotate();
    plate.scale(150);
    plate.layFlat(id, 0);
    const part = plate.parts[0];
    expect(part?.x).not.toBe(before.x);
    expect(part?.rotation.equals(before.rotation ?? new Matrix4())).toBe(false);
    expect(part?.scale).toBe(150);
    // The painting is the same object: it is kept in the mesh's own
    // coordinates, which none of these change.
    expect(part?.paint).toBe(paint);
  });

  it('goes with a copy, and Clear takes one tool off the selection', () => {
    const plate = paintedPlate();
    const bracket = plate.parts[0];
    expect(plate.copy()).toBe(1);
    const copy = plate.parts.at(-1);
    expect(copy?.paint).toBe(bracket?.paint);

    expect(plate.hasPaint('seam')).toBe(true);
    plate.clearPaint('seam');
    expect(plate.parts.at(-1)?.paint?.seam.size).toBe(0);
    expect(plate.parts.at(-1)?.paint?.supports.size).toBeGreaterThan(0);
    expect(plate.parts[0]?.paint?.seam.size).toBeGreaterThan(0);
    plate.clearPaint('supports');
    expect(plate.parts.at(-1)?.paint).toBeUndefined();
    expect(plate.hasPaint('supports')).toBe(false);
  });

  it('is written into the project as PrusaSlicer writes it, and read back the same', async () => {
    const plate = paintedPlate();
    const blob = await makeProject(plate.parts);
    const model = await modelOf(blob);
    expect(model).toContain(
      '<metadata name="slic3rpe:FdmSupportsPaintingVersion">1</metadata>',
    );
    expect(model).toContain(
      '<metadata name="slic3rpe:SeamPaintingVersion">1</metadata>',
    );
    for (const found of model.matchAll(
      /slic3rpe:custom_(?:supports|seam)="([^"]*)"/gu,
    ))
      expect(decodePaint(found[1] ?? '')).toBeDefined();
    // Only the bracket's model part is painted, never its modifier.
    const [bracket] = plate.parts;
    const read = await readMeshFile(new File([blob], 'plate.3mf'));
    const back = read.parts[0];
    expect(back?.paint?.supports).toEqual(bracket?.paint?.supports);
    expect(back?.paint?.seam).toEqual(bracket?.paint?.seam);
    expect(read.parts[1]?.paint).toBeUndefined();
  });

  it('is written for no plate that has none', async () => {
    const { plate } = onePart();
    const model = await modelOf(await makeProject(plate.parts));
    expect(model).not.toContain('slic3rpe:custom_');
    expect(model).not.toContain('PaintingVersion');
  });

  it('is reordered for a part read through a mirroring transform', () => {
    const geometry = new BoxGeometry(20, 20, 20).toNonIndexed();
    const supports = new Map([
      [0, '481'],
      [3, '4'],
    ]);
    const plate = new Plate(() => bed);
    plate.add(
      {
        parts: [
          {
            geometry,
            transform: new Matrix4().makeScale(-1, 1, 1),
            paint: { supports, seam: new Map() },
          },
        ],
        preservePlacement: false,
      },
      'mirrored.3mf',
    );
    expect(plate.parts[0]?.paint?.supports).toEqual(
      reorderMap(supports, [0, 2, 1]),
    );
    expect(plate.parts[0]?.paint?.supports.get(0)).toBe('841');
  });

  it('is kept from a stroke only on the painting the stroke started from', () => {
    const { plate, id } = onePart();
    paintAt(plate, id, 'supports', [0, 0, -10], 4);
    const brush: StrokeBrush = {
      tool: 'supports',
      cursor: 'sphere',
      state: PAINT_STATES.enforce,
      radius: 4,
      angle: 30,
    };
    const part = plate.parts[0];
    if (!part) throw new Error('no part');
    const world = worldMatrix(part);
    // A dab on the side at +X, from an eye in front of it.
    const where = {
      face: 0,
      point: new Vector3(10, 3, 2).applyMatrix4(world),
      eye: new Vector3(30, 3, 2).applyMatrix4(world),
    };

    // Undo in the middle of the stroke leaves it nothing to keep.
    const undone = new PaintStroke(part, brush);
    expect(undone.at(where)).toBe(true);
    plate.undo();
    expect(undone.current(plate.parts)).toBe(false);
    expect(undone.finish(plate)).toBe('superseded');
    expect(plate.parts[0]?.paint).toBeUndefined();

    // A stroke that would leave a painting longer than the cap is refused,
    // and the plate keeps what it had.
    const fresh = plate.parts[0];
    if (!fresh) throw new Error('no part');
    const long = new PaintStroke(fresh, brush, 4);
    expect(long.at(where)).toBe(true);
    const revision = plate.revision;
    expect(long.finish(plate)).toBe('tooLong');
    expect(plate.revision).toBe(revision);
    expect(plate.parts[0]?.paint).toBeUndefined();

    const kept = new PaintStroke(fresh, brush);
    expect(kept.at(where)).toBe(true);
    expect(kept.finish(plate)).toBe('kept');
    expect(plate.parts[0]?.paint?.supports.size).toBeGreaterThan(0);
  });

  it('is left out of a mirrored part, and counted, where no subdivision follows the mirror', () => {
    const plate = new Plate(() => bed);
    plate.add(
      {
        parts: [
          {
            geometry: new BoxGeometry(20, 20, 20).toNonIndexed(),
            transform: new Matrix4().makeScale(-1, 1, 1),
            // A split of two sides whose rest is painted two ways, and a
            // seam on a whole triangle.
            paint: {
              supports: new Map([[0, '4486']]),
              seam: new Map([[3, '4']]),
            },
          },
        ],
        preservePlacement: false,
      },
      'mirrored.3mf',
    );
    expect(plate.mirrorDropped).toBe(1);
    expect(plate.parts[0]?.paint?.supports.size).toBe(0);
    expect(plate.parts[0]?.paint?.seam).toEqual(new Map([[3, '4']]));

    const { plate: other } = onePart();
    expect(other.mirrorDropped).toBe(0);
  });

  it('takes a painting 24,001 digits deep through Smart Fill, the brush and Undo', () => {
    // A chain of 12,000 splits of one side, deeper than a call stack goes.
    const deep = '0'.repeat(12_001) + '1'.repeat(12_000);
    const { plate, id } = onePart();
    plate.paint(id, 'supports', new Map([[0, deep]]));
    const part = plate.parts[0];
    if (!part) throw new Error('no part');
    const world = worldMatrix(part);
    const corners = part.geometry.getAttribute('position');
    const middle = new Vector3();
    for (let corner = 0; corner < 3; corner += 1)
      middle.add(new Vector3().fromBufferAttribute(corners, corner));
    middle.divideScalar(3);
    const where = {
      face: 0,
      point: middle.clone().applyMatrix4(world),
      eye: middle.clone().setX(30).applyMatrix4(world),
    };
    const brush = (cursor: StrokeBrush['cursor']): StrokeBrush => ({
      tool: 'supports',
      cursor,
      state: PAINT_STATES.block,
      radius: 2,
      angle: 30,
    });

    const brushed = new PaintStroke(part, brush('sphere'));
    expect(brushed.at(where)).toBe(true);
    expect(brushed.finish(plate)).toBe('kept');
    expect(plate.parts[0]?.paint?.supports.get(0)).not.toBe(deep);
    plate.undo();
    expect(plate.parts[0]?.paint?.supports.get(0)).toBe(deep);

    const again = plate.parts[0];
    if (!again) throw new Error('no part');
    const filled = new PaintStroke(again, brush('fill'));
    expect(filled.at(where)).toBe(true);
    expect(filled.finish(plate)).toBe('kept');
    // The fill paints the whole face, and the chain is one leaf again.
    expect(plate.parts[0]?.paint?.supports.get(0)).toBe('8');
    plate.undo();
    expect(plate.parts[0]?.paint?.supports.get(0)).toBe(deep);
  });

  it('is the painted project the Go tests slice', async () => {
    const written = await modelOf(await makeProject(paintedFixture().parts));
    expect(written).toContain('slic3rpe:custom_supports=');
    expect(written).toContain('slic3rpe:custom_seam=');
    // eslint-disable-next-line no-restricted-globals -- The fixture is a bundled asset and calls no core API.
    const response = await fetch(
      new URL('./testdata/plate-paint.3mf', import.meta.url),
    );
    if (!response.ok) {
      // A missing fixture is written, so a run with the writer changed on
      // purpose makes the file to commit. The test fails until it is there.
      const bytes = new Uint8Array(
        await (await makeProject(paintedFixture().parts)).arrayBuffer(),
      );
      await commands.writeFile(
        FIXTURE_FILE,
        btoa(String.fromCharCode(...bytes)),
        'base64',
      );
      throw new Error(`${FIXTURE} was missing and is written now; commit it`);
    }
    expect(await modelOf(await response.blob())).toBe(written);
  });
});
