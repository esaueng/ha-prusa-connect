// Mirror, cut and split on the plate: where the pieces stand, what they keep
// of the part's painting, modifiers and volumes, Undo, and the meshes the
// writer gets.
import {
  BoxGeometry,
  type BufferGeometry,
  ExtrudeGeometry,
  Path,
  Shape,
  Vector3,
} from 'three';
import { mergeVertices } from 'three/addons/utils/BufferGeometryUtils.js';
import { commands } from 'vitest/browser';
import { describe, expect, it } from 'vitest';

import { paintAt } from '../test/plates';
import { cornersOf, geometryOf, isClosed, volumeOf, weld } from './mesh-cut';
import { type Part, worldMatrix } from './part';
import { Plate } from './plate.svelte';
import { makeProject } from './project-3mf';
import { ThreeMFArchive } from '../views/prepare-panel/three-mf-archive';
import { isMirrored } from './transforms';

const bed = { min_x: 0, min_y: 0, max_x: 250, max_y: 210, height: 220 };

const boxAt = (
  size: [number, number, number],
  at: [number, number, number],
): BufferGeometry => new BoxGeometry(...size).toNonIndexed().translate(...at);

/** A plate of one box 20 by 30 by 40 standing at (100, 100). */
const onePart = (): { plate: Plate; id: string } => {
  const plate = new Plate(() => bed);
  plate.add(
    {
      parts: [{ geometry: boxAt([20, 30, 40], [100, 100, 20]) }],
      preservePlacement: true,
    },
    'box.stl',
  );
  const id = plate.parts[0]?.id ?? '';
  plate.press(id, false);
  return { plate, id };
};

/** The part's box on the bed, from its mesh's corners. */
const bounds = (part: Part | undefined): { min: Vector3; max: Vector3 } => {
  if (!part) throw new Error('no part');
  const position = part.geometry.getAttribute('position');
  const matrix = worldMatrix(part);
  const min = new Vector3(Infinity, Infinity, Infinity);
  const max = new Vector3(-Infinity, -Infinity, -Infinity);
  const point = new Vector3();
  for (let i = 0; i < position.count; i += 1) {
    point.fromBufferAttribute(position, i).applyMatrix4(matrix);
    min.min(point);
    max.max(point);
  }
  return { min, max };
};

const volume = (part: Part | undefined): number => {
  if (!part) throw new Error('no part');
  const scale = Math.abs(part.rotation.determinant());
  return volumeOf(cornersOf(part.geometry)) * scale;
};

const modelOf = async (blob: Blob): Promise<string> => {
  const archive = new ThreeMFArchive(new Uint8Array(await blob.arrayBuffer()));
  return new TextDecoder().decode(await archive.read('3D/3dmodel.model'));
};

const LEVEL = { point: [0, 0, 15], normal: [0, 0, 1] } as const;

describe('a mirror', () => {
  it('flips the placement and keeps the mesh and its painting', () => {
    const { plate, id } = onePart();
    paintAt(plate, id, 'supports', [110, 100, 20], 5);
    const before = plate.parts[0];
    const was = bounds(before);
    plate.mirror('x');
    const after = plate.parts[0];
    expect(after?.geometry).toBe(before?.geometry);
    expect(after?.paint).toBe(before?.paint);
    if (!after || !before) throw new Error('no part');
    expect(isMirrored(after)).toBe(true);
    const now = bounds(after);
    // The box is where it was; a mirror of a box changes nothing you see.
    expect(now.min.x).toBeCloseTo(was.min.x, 9);
    expect(now.max.z).toBeCloseTo(was.max.z, 9);
    // The painted side at X 110 is now at X 90.
    const painted = [...(after.paint?.supports.keys() ?? [])];
    expect(painted.length).toBeGreaterThan(0);
    const corner = new Vector3()
      .fromArray(cornersOf(after.geometry), (painted[0] ?? 0) * 9)
      .applyMatrix4(worldMatrix(after));
    expect(corner.x).toBeCloseTo(90, 6);

    plate.mirror('x');
    expect(plate.parts[0] && isMirrored(plate.parts[0])).toBe(false);
    plate.undo();
    plate.undo();
    expect(plate.parts[0]).toBe(before);
  });

  it('writes the mirrored placement and the same painting into the project', async () => {
    const { plate, id } = onePart();
    paintAt(plate, id, 'seam', [110, 100, 20], 4);
    const plain = await modelOf(await makeProject(plate.parts));
    plate.mirror('y');
    const mirrored = await modelOf(await makeProject(plate.parts));
    // The mesh and its painting are written the same; the build item's
    // transform carries the mirror, -1 on the axis of Y.
    const mesh = (model: string): string =>
      model.slice(model.indexOf('<mesh>'), model.indexOf('</mesh>'));
    expect(mesh(mirrored)).toBe(mesh(plain));
    expect(mesh(plain)).toContain('slic3rpe:custom_seam=');
    expect(mirrored).toMatch(
      /<item objectid="1" transform="1 0 0 0 -1 0 0 0 1 /u,
    );
  });
});

describe('a cut', () => {
  it('keeps both sides, closed, each on the bed, the part above moved clear', () => {
    const { plate, id } = onePart();
    const whole = volume(plate.parts[0]);
    const outcome = plate.cut(id, LEVEL, 'both');
    expect(outcome.kind).toBe('cut');
    expect(plate.parts).toHaveLength(2);
    const [above, below] = plate.parts;
    expect(plate.selected).toEqual([above?.id, below?.id]);
    for (const piece of [above, below]) {
      if (!piece) throw new Error('a piece is missing');
      expect(isClosed(weld(cornersOf(piece.geometry)).triangles)).toBe(true);
      expect(bounds(piece).min.z).toBeCloseTo(0, 6);
    }
    expect(above?.size.height).toBeCloseTo(25, 4);
    expect(below?.size.height).toBeCloseTo(15, 4);
    // The part below stays where the part was.
    expect(bounds(below).min.x).toBeCloseTo(90, 6);
    expect(bounds(below).min.y).toBeCloseTo(85, 6);
    expect(volume(above) + volume(below)).toBeCloseTo(whole, 1);
    expect(plate.overlapping).toEqual([]);

    plate.undo();
    expect(plate.parts).toHaveLength(1);
    expect(plate.parts[0]?.id).toBe(id);
    plate.redo();
    expect(plate.parts).toHaveLength(2);
  });

  it('keeps one side alone', () => {
    for (const keep of ['above', 'below'] as const) {
      const { plate, id } = onePart();
      plate.cut(id, LEVEL, keep);
      expect(plate.parts).toHaveLength(1);
      expect(plate.parts[0]?.size.height).toBeCloseTo(
        keep === 'above' ? 25 : 15,
        4,
      );
    }
  });

  it('cuts a part in the coordinates of its own mesh, turned and scaled', () => {
    const { plate, id } = onePart();
    plate.turn('x', 90);
    plate.stretch(id, [100, 200, 50]);
    const turned = plate.parts[0];
    // Turned about X, the mesh's Y is up, so the box is 30 tall; scaled, 60.
    expect(turned?.size.height).toBeCloseTo(60, 6);
    const outcome = plate.cut(
      id,
      { point: [0, 0, 5], normal: [0, 0, 1] },
      'both',
      false,
    );
    expect(outcome.kind).toBe('cut');
    const [above, below] = plate.parts;
    expect(below?.size.height).toBeCloseTo(5, 4);
    expect(above?.size.height).toBeCloseTo(55, 4);
    expect(above?.scales).toEqual([100, 200, 50]);
  });

  it('lays the part above a tilted cut on its cut face', () => {
    const { plate, id } = onePart();
    const tilt = Math.SQRT1_2;
    plate.cut(id, { point: [100, 100, 20], normal: [tilt, 0, tilt] }, 'above');
    const [above] = plate.parts;
    // Laid on its cut face, the wedge's lowest face is the cut.
    const { min } = bounds(above);
    expect(min.z).toBeCloseTo(0, 6);
    expect(above?.size.height).toBeLessThan(30);
  });

  it('keeps the painting of the triangles the plane misses and counts those it split', () => {
    const { plate, id } = onePart();
    // A box's triangles come side by side: 0 and 1 face +X, which the plane
    // splits, and 8 and 9 are the top, which it does not. One leaf painted
    // to enforce is the digit 4.
    plate.paint(id, 'seam', new Map([[0, '4']]));
    plate.paint(id, 'supports', new Map([[8, '4']]));
    const outcome = plate.cut(id, LEVEL, 'both');
    if (outcome.kind !== 'cut') throw new Error(outcome.reason);
    // The seam brush was on a side face the plane split, and the top was
    // never touched by it.
    expect(outcome.unpainted).toBe(1);
    const [above, below] = plate.parts;
    expect([...(above?.paint?.supports.values() ?? [])]).toEqual(['4']);
    expect(above?.paint?.seam.size ?? 0).toBe(0);
    expect(below?.paint).toBeUndefined();
  });

  it('keeps the painting of every triangle when the cut runs along their edges', () => {
    // A box made of two layers of triangles, which meet at Z 20.
    const plate = new Plate(() => bed);
    plate.add(
      {
        parts: [
          {
            geometry: new BoxGeometry(20, 30, 40, 1, 1, 2)
              .toNonIndexed()
              .translate(100, 100, 20),
          },
        ],
        preservePlacement: true,
      },
      'layers.stl',
    );
    const id = plate.parts[0]?.id ?? '';
    const count =
      (plate.parts[0]?.geometry.getAttribute('position').count ?? 0) / 3;
    const everywhere = new Map(
      Array.from({ length: count }, (_, at) => [at, '4'] as const),
    );
    plate.paint(id, 'supports', everywhere);
    const outcome = plate.cut(
      id,
      { point: [0, 0, 20], normal: [0, 0, 1] },
      'both',
    );
    if (outcome.kind !== 'cut') throw new Error(outcome.reason);
    expect(outcome.unpainted).toBe(0);
    const kept = plate.parts.reduce(
      (total, part) => total + (part.paint?.supports.size ?? 0),
      0,
    );
    // Every triangle of the box is on one side, painted; only the two caps
    // the cut made are new.
    expect(kept).toBe(count);
  });

  it('sends a modifier with the side its middle is on', () => {
    const { plate, id } = onePart();
    const modifier = plate.addModifier(id, 'ParameterModifier', 'box');
    if (!modifier) throw new Error('no modifier');
    plate.placeModifier(
      { part: id, modifier },
      {
        x: 100,
        y: 100,
        z: 35,
        width: 5,
        depth: 5,
        height: 5,
      },
    );
    plate.cut(id, LEVEL, 'both');
    const [above, below] = plate.parts;
    expect(above?.modifiers).toHaveLength(1);
    expect(below?.modifiers).toHaveLength(0);
  });

  it('refuses a plane that misses the part and a mesh that is not closed', () => {
    const { plate, id } = onePart();
    const before = plate.parts;
    expect(
      plate.cut(id, { point: [0, 0, 60], normal: [0, 0, 1] }, 'both'),
    ).toEqual({
      kind: 'refused',
      reason: 'missed',
    });
    expect(
      plate.cut(id, { point: [0, 0, 10], normal: [0, 0, 0] }, 'both').kind,
    ).toBe('refused');
    expect(plate.cut('none', LEVEL, 'both')).toEqual({
      kind: 'refused',
      reason: 'noPart',
    });
    expect(plate.parts).toBe(before);

    // A box with one triangle missing has no inside to cap.
    const open = new Plate(() => bed);
    const box = cornersOf(boxAt([10, 10, 10], [50, 50, 5]));
    open.add(
      {
        parts: [{ geometry: geometryOf(box.slice(9)) }],
        preservePlacement: true,
      },
      'open.stl',
    );
    expect(
      open.cut(
        open.parts[0]?.id ?? '',
        { point: [0, 0, 5], normal: [0, 0, 1] },
        'both',
      ),
    ).toEqual({
      kind: 'refused',
      reason: 'open',
    });
  });
});

describe('a split', () => {
  /** One mesh of two boxes apart: 10 mm at X 50, and 20 by 10 by 30 at X 100. */
  const twoBoxes = (): { plate: Plate; id: string } => {
    const plate = new Plate(() => bed);
    const one = cornersOf(boxAt([10, 10, 10], [50, 50, 5]));
    const two = cornersOf(boxAt([20, 10, 30], [100, 50, 15]));
    plate.add(
      {
        parts: [{ geometry: geometryOf(new Float32Array([...one, ...two])) }],
        preservePlacement: true,
      },
      'two.stl',
    );
    const id = plate.parts[0]?.id ?? '';
    plate.press(id, false);
    return { plate, id };
  };

  it('splits into objects that stand where their pieces stood', () => {
    const { plate, id } = twoBoxes();
    expect(plate.split(id, 'objects')).toBe(2);
    const [one, two] = plate.parts;
    expect(plate.parts).toHaveLength(2);
    expect(bounds(one).min.x).toBeCloseTo(45, 6);
    expect(bounds(two).min.x).toBeCloseTo(90, 6);
    expect(two?.size.height).toBeCloseTo(30, 6);
    expect(plate.selected).toEqual([one?.id, two?.id]);
    plate.undo();
    expect(plate.parts).toHaveLength(1);
  });

  it.each([
    [[5, 0, 0]],
    [[-5, 0, 0]],
    [[0, 5, 0]],
    [[0, -5, 0]],
    [[0, 0, 5]],
    [[0, 0, -5]],
  ] as const)(
    'keeps a cavity flush with a side of its solid with that solid, moved %j',
    (shift) => {
      // The cavity reaches one side of the solid, so some of its triangles
      // lie on the solid's own face.
      const plate = new Plate(() => bed);
      const outer = cornersOf(boxAt([20, 20, 20], [100, 100, 10]));
      const cavity = cornersOf(
        boxAt([10, 10, 10], [100 + shift[0], 100 + shift[1], 10 + shift[2]]),
      );
      for (let at = 0; at < cavity.length; at += 9)
        for (let k = 0; k < 3; k += 1) {
          const second = cavity[at + 3 + k] ?? 0;
          cavity[at + 3 + k] = cavity[at + 6 + k] ?? 0;
          cavity[at + 6 + k] = second;
        }
      // The cavity's triangles first, so its first triangle may be the
      // flush one.
      const apart = cornersOf(boxAt([10, 10, 10], [150, 100, 5]));
      plate.add(
        {
          parts: [
            {
              geometry: geometryOf(
                new Float32Array([...cavity, ...outer, ...apart]),
              ),
            },
          ],
          preservePlacement: true,
        },
        'flush.stl',
      );
      expect(plate.split(plate.parts[0]?.id ?? '', 'objects')).toBe(2);
      expect(
        plate.parts
          .map((part) => Math.round(volume(part)))
          .sort((a, b) => b - a),
      ).toEqual([7000, 1000]);
    },
  );

  it('splits into parts of one object', () => {
    const { plate, id } = twoBoxes();
    expect(plate.split(id, 'parts')).toBe(2);
    const [part] = plate.parts;
    expect(plate.parts).toHaveLength(1);
    expect(part?.solids?.map((solid) => [solid.first, solid.last])).toEqual([
      [0, 11],
      [12, 23],
    ]);
  });

  /** A cube of 20 mm with a sealed cavity of 10 mm: its inner shell faces in. */
  const hollow = (): Float32Array => {
    const outer = cornersOf(boxAt([20, 20, 20], [100, 100, 10]));
    const inner = cornersOf(boxAt([10, 10, 10], [100, 100, 10]));
    // The inner shell turned inside out: each triangle's corners reversed.
    for (let at = 0; at < inner.length; at += 9)
      for (let k = 0; k < 3; k += 1) {
        const second = inner[at + 3 + k] ?? 0;
        inner[at + 3 + k] = inner[at + 6 + k] ?? 0;
        inner[at + 6 + k] = second;
      }
    return new Float32Array([...outer, ...inner]);
  };

  it.each(['objects', 'parts'] as const)(
    'keeps a sealed cavity with the solid around it when splitting into %s',
    (into) => {
      const plate = new Plate(() => bed);
      const apart = cornersOf(boxAt([10, 10, 10], [150, 100, 5]));
      plate.add(
        {
          parts: [
            { geometry: geometryOf(new Float32Array([...hollow(), ...apart])) },
          ],
          preservePlacement: true,
        },
        'hollow.stl',
      );
      const id = plate.parts[0]?.id ?? '';
      expect(plate.split(id, into)).toBe(2);
      const volumes =
        into === 'objects'
          ? plate.parts.map((part) => volume(part))
          : (plate.parts[0]?.solids ?? []).map((solid) => {
              const [whole] = plate.parts;
              if (!whole) throw new Error('no part');
              const corners = cornersOf(whole.geometry);
              return volumeOf(
                corners.subarray(solid.first * 9, (solid.last + 1) * 9),
              );
            });
      // The hollow cube is 8000 less 1000 mm³; no piece is a cavity alone.
      expect(volumes.map((one) => Math.round(one))).toEqual([7000, 1000]);
    },
  );

  it('keeps the order of volumes, a negative volume where it was', () => {
    const plate = new Plate(() => bed);
    const one = cornersOf(boxAt([10, 10, 10], [50, 50, 5]));
    const two = cornersOf(boxAt([10, 10, 10], [80, 50, 5]));
    const three = cornersOf(boxAt([10, 10, 10], [110, 50, 5]));
    plate.add(
      {
        parts: [
          {
            geometry: geometryOf(new Float32Array([...one, ...two, ...three])),
            // A solid of two pieces, then a negative volume that cuts it,
            // then a solid it was written before and does not cut.
            solids: [
              { name: 'pair', settings: {}, triangles: 24 },
              { name: 'last', settings: {}, triangles: 12 },
            ],
            modifiers: [
              {
                name: 'hole',
                type: 'NegativeVolume',
                geometry: new BoxGeometry(2, 2, 20)
                  .toNonIndexed()
                  .translate(110, 50, 5),
                settings: {},
              },
            ],
            order: [
              { kind: 'solid', index: 0 },
              { kind: 'modifier', index: 0 },
              { kind: 'solid', index: 1 },
            ],
          },
        ],
        preservePlacement: true,
      },
      'ordered.3mf',
    );
    const id = plate.parts[0]?.id ?? '';
    const hole = plate.parts[0]?.modifiers[0]?.id ?? '';
    expect(plate.split(id, 'parts')).toBe(3);
    const part = plate.parts[0];
    expect(part?.solids?.map((solid) => solid.name)).toEqual([
      'pair-1',
      'pair-2',
      'last',
    ]);
    // The two pieces of the first solid stand where it stood, before the
    // negative volume; the last solid stays after it.
    expect(part?.order).toEqual([
      { kind: 'solid', index: 0 },
      { kind: 'solid', index: 1 },
      { kind: 'modifier', id: hole },
      { kind: 'solid', index: 2 },
    ]);
  });

  it('leaves a part of one piece as it is', () => {
    const { plate, id } = onePart();
    const before = plate.parts;
    expect(plate.split(id, 'objects')).toBe(1);
    expect(plate.parts).toBe(before);
  });
});

/** A tee standing at X `x`: a stem 10 mm across, an arm 40 mm long on it. */
const tee = (x: number): BufferGeometry => {
  const stem = cornersOf(boxAt([10, 10, 20], [x, 100, 10]));
  const arm = cornersOf(boxAt([40, 10, 5], [x, 100, 22.5]));
  return geometryOf(new Float32Array([...stem, ...arm]));
};

/** A square frame 40 mm across with a hole of 20, 20 mm tall, its corner at `x`, `y`. */
const frame = (x: number, y: number): BufferGeometry => {
  const outline = new Shape()
    .moveTo(x, y)
    .lineTo(x + 40, y)
    .lineTo(x + 40, y + 40)
    .lineTo(x, y + 40)
    .lineTo(x, y);
  outline.holes.push(
    new Path()
      .moveTo(x + 10, y + 10)
      .lineTo(x + 10, y + 30)
      .lineTo(x + 30, y + 30)
      .lineTo(x + 30, y + 10),
  );
  const solid = new ExtrudeGeometry(outline, {
    depth: 20,
    bevelEnabled: false,
  });
  for (const name of Object.keys(solid.attributes))
    if (name !== 'position') solid.deleteAttribute(name);
  const merged = mergeVertices(solid, 1e-5);
  const corners = cornersOf(merged.toNonIndexed());
  solid.dispose();
  merged.dispose();
  return geometryOf(corners);
};

/**
 * The plate the Go tests slice with a real PrusaSlicer. Two tees with
 * support on enforcers alone, each painted with a support enforcer under its
 * right arm, and the one at X 40 then mirrored, so its painting is under its
 * left arm. A frame with a hole cut level at Z 8 into two parts, the upper
 * one laid on its cut face, and the same frame whole, all three at 100 %
 * infill. A cube of 20 mm cut through its middle by a plane tilted 45° about
 * Y, the part above laid on its cut face. Everything stands inside the
 * 200 mm bed of PrusaSlicer's own default profile.
 */
const editedFixture = (): Plate => {
  const plate = new Plate(() => ({ ...bed, max_x: 200, max_y: 200 }));
  const add = (geometry: BufferGeometry, name: string): string => {
    plate.add({ parts: [{ geometry }], preservePlacement: true }, name);
    const id = plate.parts.at(-1)?.id;
    if (!id) throw new Error('no part was added');
    return id;
  };
  const mirrored = add(tee(40), 'Mirrored');
  const plain = add(tee(100), 'Unmirrored');
  for (const [id, x] of [
    [mirrored, 40],
    [plain, 100],
  ] as const) {
    plate.setSetting({ part: id }, 'supports', 'enforcers');
    paintAt(plate, id, 'supports', [x + 13, 100, 20], 6);
  }
  plate.press(mirrored, false);
  plate.mirror('x');

  const solid = (id: string): void => {
    plate.setSetting({ part: id }, 'infill', 100);
    plate.setSetting({ part: id }, 'pattern', 'rectilinear');
  };
  const cut = add(frame(20, 130), 'Frame');
  solid(cut);
  const whole = add(frame(140, 130), 'Whole frame');
  solid(whole);
  const halves = plate.cut(
    cut,
    { point: [0, 0, 8], normal: [0, 0, 1] },
    'both',
  );
  if (halves.kind !== 'cut') throw new Error(halves.reason);
  const [upper, lower] = halves.parts;
  plate.rename(upper ?? '', 'Frame upper');
  plate.rename(lower ?? '', 'Frame lower');

  const cube = add(boxAt([20, 20, 20], [160, 40, 10]), 'Cube');
  const tilt = Math.SQRT1_2;
  const wedge = plate.cut(
    cube,
    { point: [160, 40, 10], normal: [tilt, 0, tilt] },
    'above',
  );
  if (wedge.kind !== 'cut') throw new Error(wedge.reason);
  plate.rename(wedge.parts[0] ?? '', 'Wedge');
  return plate;
};

const FIXTURE_FILE = 'src/plate/testdata/plate-edit.3mf';

describe('the edited plate the Go tests slice', () => {
  it('stands on the bed as the Go tests expect', () => {
    const plate = editedFixture();
    const named = (name: string): Part | undefined =>
      plate.parts.find((part) => part.name === name);
    expect(plate.parts.map((part) => part.name)).toEqual([
      'Mirrored',
      'Unmirrored',
      'Frame upper',
      'Frame lower',
      'Whole frame',
      'Wedge',
    ]);
    expect(plate.outside).toEqual([]);
    expect(plate.overlapping).toEqual([]);
    expect(named('Frame lower')?.size.height).toBeCloseTo(8, 6);
    expect(named('Frame upper')?.size.height).toBeCloseTo(12, 6);
    // A cube cut through its middle on the diagonal, laid on the cut, is a
    // wedge as tall as half the cube's diagonal.
    // The plane runs along two of its edges, so the cut moves it a tenth of a
    // micrometre off their corners.
    expect(named('Wedge')?.size.height).toBeCloseTo(10 * Math.SQRT2, 3);
    expect(named('Mirrored')?.paint?.supports.size).toBeGreaterThan(0);
    expect(named('Frame upper')?.settings.fill_density).toBe('100%');
  });

  it('is the project the Go tests slice', async () => {
    const written = await modelOf(await makeProject(editedFixture().parts));
    // eslint-disable-next-line no-restricted-globals -- The fixture is a bundled asset and calls no core API.
    const response = await fetch(
      new URL('./testdata/plate-edit.3mf', import.meta.url),
    );
    if (!response.ok) {
      // A missing fixture is written, so a run with the writer changed on
      // purpose makes the file to commit. The test fails until it is there.
      const bytes = new Uint8Array(
        await (await makeProject(editedFixture().parts)).arrayBuffer(),
      );
      await commands.writeFile(
        FIXTURE_FILE,
        btoa(String.fromCharCode(...bytes)),
        'base64',
      );
      throw new Error(
        `${FIXTURE_FILE} was missing and is written now; commit it`,
      );
    }
    expect(await modelOf(await response.blob())).toBe(written);
  });
});
