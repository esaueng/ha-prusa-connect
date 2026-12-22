import {
  BoxGeometry,
  BufferGeometry,
  Float32BufferAttribute,
  Matrix4,
  Vector3,
} from 'three';
import { describe, expect, it, vi } from 'vitest';

import type { STLBed } from '../api';
import { ARRANGE_GAP_MM } from './arrange';
import { coplanarFaces, faceNormal, layFlatRotation } from './lay-flat';
import { boxOf } from './modifiers';
import { footprintOf, type Part, worldMatrix } from './part';
import { Plate, UNDO_STEPS } from './plate.svelte';

const bed: STLBed = { min_x: 0, min_y: 0, max_x: 250, max_y: 210, height: 220 };

/** A box mesh as an STL reader answers it: triangles, no index. */
const box = (x: number, y: number, z: number): BufferGeometry =>
  new BoxGeometry(x, y, z).toNonIndexed();

const plateOf = (bedOf: () => STLBed | undefined = () => bed): Plate =>
  new Plate(bedOf);

/** Adds one box where the file put it, centred on `at`. */
const placed = (
  plate: Plate,
  at: [number, number],
  size: [number, number, number] = [10, 20, 30],
): Part => {
  const geometry = box(...size);
  geometry.translate(at[0], at[1], size[2] / 2);
  expect(
    plate.add({ parts: [{ geometry }], preservePlacement: true }, 'box.stl'),
  ).toBeUndefined();
  const part = plate.parts.at(-1);
  if (!part) throw new Error('no part was added');
  return part;
};

const corner = (part: Part): number[] => {
  const point = new Vector3();
  const corners: number[][] = [];
  const position = part.geometry.getAttribute('position');
  const matrix = worldMatrix(part);
  for (let i = 0; i < position.count; i += 1) {
    point.fromBufferAttribute(position, i).applyMatrix4(matrix);
    corners.push([point.x, point.y, point.z]);
  }
  return [
    Math.min(...corners.map((c) => c[0] ?? 0)),
    Math.min(...corners.map((c) => c[1] ?? 0)),
    Math.min(...corners.map((c) => c[2] ?? 0)),
  ].map((value) => Math.round(value * 1000) / 1000);
};

describe('the parts on the plate', () => {
  it('starts empty and adds each part of a file as a part of its own', () => {
    const plate = plateOf();
    expect(plate.parts).toEqual([]);
    expect(plate.printable).toBe(false);

    const a = box(10, 10, 10);
    const b = box(20, 20, 20);
    b.translate(40, 0, 0);
    plate.add(
      { parts: [{ geometry: a }, { geometry: b }], preservePlacement: false },
      'two.3mf',
    );

    expect(plate.parts).toHaveLength(2);
    expect([...plate.selected]).toEqual(plate.parts.map((part) => part.id));
    // Two parts with no placement go to free spots clear of each other.
    const [first, second] = plate.parts.map(footprintOf);
    if (!first || !second) throw new Error('two parts were added');
    const apart =
      first.maxX + ARRANGE_GAP_MM <= second.minX ||
      second.maxX + ARRANGE_GAP_MM <= first.minX ||
      first.maxY + ARRANGE_GAP_MM <= second.minY ||
      second.maxY + ARRANGE_GAP_MM <= first.minY;
    expect(apart).toBe(true);
    expect(plate.printable).toBe(true);
    plate.dispose();
  });

  it('keeps a part where the file put it, lifting one that is below the bed', () => {
    const plate = plateOf();
    const above = box(10, 20, 30);
    above.translate(50, 75, 40);
    const below = box(10, 20, 30);
    below.translate(150, 75, -5);
    plate.add(
      {
        parts: [{ geometry: above }, { geometry: below }],
        preservePlacement: true,
      },
      'a.3mf',
    );

    const [up, sunk] = plate.parts;
    if (!up || !sunk) throw new Error('no parts');
    expect([up.x, up.y, up.z]).toEqual([50, 75, 25]);
    expect(corner(up)).toEqual([45, 65, 25]);
    expect(corner(sunk)).toEqual([145, 65, 0]);

    // A turn about Z keeps the part's height, and a turn about X puts it
    // down on the bed.
    plate.press(up.id, false);
    plate.rotate();
    expect(plate.parts[0]?.z).toBe(25);
    plate.turn('x', 90);
    expect(plate.parts[0]?.z).toBe(0);
    plate.dispose();
  });

  it('applies the transform a reader gives a part', () => {
    const plate = plateOf();
    plate.add(
      {
        parts: [
          {
            geometry: box(10, 20, 30),
            transform: new Matrix4().makeTranslation(100, 100, 15),
          },
        ],
        preservePlacement: true,
      },
      'placed.3mf',
    );
    expect(plate.parts[0]?.x).toBe(100);
    expect(plate.parts[0]?.y).toBe(100);
    plate.dispose();
  });

  it('refuses a file that would take the plate over 2,500,000 triangles', () => {
    const plate = plateOf();
    const huge = new BufferGeometry().setAttribute(
      'position',
      new Float32BufferAttribute(new Float32Array(2_500_001 * 9), 3),
    );
    expect(
      plate.add(
        { parts: [{ geometry: huge }], preservePlacement: false },
        'x',
      ) === 'tooManyTriangles',
    ).toBe(true);
    expect(plate.parts).toEqual([]);
    plate.dispose();
  });

  it('starts anew as one step, which Undo takes back', () => {
    const plate = plateOf();
    const old = placed(plate, [60, 60]);
    plate.addModifier(old.id, 'ParameterModifier', 'box');
    const { triangles } = plate;
    plate.add(
      { parts: [{ geometry: box(20, 20, 20) }], preservePlacement: false },
      'new.stl',
      true,
    );
    expect(plate.parts.map((part) => part.name)).toEqual(['new.stl']);
    // The bed is free, so the new part stands in its middle.
    expect([plate.parts[0]?.x, plate.parts[0]?.y]).toEqual([125, 105]);
    expect(plate.selected).toEqual([plate.parts[0]?.id]);
    expect(plate.modifier).toBeUndefined();
    plate.undo();
    expect(plate.parts.map((part) => part.id)).toEqual([old.id]);
    expect(plate.triangles).toBe(triangles);
    plate.dispose();
  });

  it('keeps the plate, its Undo and its Redo when it refuses to start anew', () => {
    const plate = plateOf();
    const part = placed(plate, [60, 60]);
    plate.place(part.id, { x: 70 });
    plate.place(part.id, { x: 80 });
    plate.undo();
    const { parts, revision } = plate;
    const huge = new BufferGeometry().setAttribute(
      'position',
      new Float32BufferAttribute(new Float32Array(2_500_001 * 9), 3),
    );
    expect(
      plate.add(
        { parts: [{ geometry: huge }], preservePlacement: false },
        'x',
        true,
      ),
    ).toBe('tooManyTriangles');
    expect(plate.parts).toBe(parts);
    expect(plate.revision).toBe(revision);
    plate.redo();
    expect(plate.parts[0]?.x).toBe(80);
    plate.undo();
    plate.undo();
    expect(plate.parts[0]?.x).toBe(60);
    plate.dispose();
  });
});

describe('selecting', () => {
  it('selects one part on a press and several with Shift', () => {
    const plate = plateOf();
    const a = placed(plate, [30, 30]);
    const b = placed(plate, [100, 30]);
    const c = placed(plate, [170, 30]);

    plate.press(a.id, false);
    expect([...plate.selected]).toEqual([a.id]);
    plate.press(b.id, true);
    plate.press(c.id, true);
    expect([...plate.selected]).toEqual([a.id, b.id, c.id]);
    // A plain press on a selected part keeps the selection, so a drag moves all.
    plate.press(b.id, false);
    expect(plate.selected.length).toBe(3);
    plate.press(b.id, true);
    expect([...plate.selected]).toEqual([a.id, c.id]);
    plate.press(undefined, true);
    expect(plate.selected.length).toBe(2);
    plate.press(undefined, false);
    expect(plate.selected.length).toBe(0);
    plate.press('not-a-part', false);
    expect(plate.selected.length).toBe(0);
    plate.dispose();
  });

  // A press on a part of a selection kept the selection and left no part to
  // edit, so a person cleared the selection before editing another object.
  it('edits the part pressed last, even inside a selection of several', () => {
    const plate = plateOf();
    const a = placed(plate, [30, 30]);
    const b = placed(plate, [100, 30]);

    plate.selectAll();
    expect(plate.editing).toBeUndefined();
    plate.press(b.id, false);
    expect(plate.selected.length).toBe(2);
    expect(plate.editing).toBe(b.id);
    plate.press(a.id, false);
    expect(plate.editing).toBe(a.id);
    // Shift takes the part pressed out, and the one left is edited.
    plate.press(a.id, true);
    expect([...plate.selected]).toEqual([b.id]);
    expect(plate.editing).toBe(b.id);
    // A row of the object list selects its object alone.
    plate.selectAll();
    plate.choose(a.id);
    expect([...plate.selected]).toEqual([a.id]);
    expect(plate.editing).toBe(a.id);
    plate.dispose();
  });
});

describe('moving, turning and removing', () => {
  it('drags the whole selection and takes the drag back in one Undo', () => {
    const plate = plateOf();
    const a = placed(plate, [30, 30]);
    const b = placed(plate, [100, 30]);
    plate.press(a.id, false);
    plate.press(b.id, true);
    const steps = plate.canUndo;

    plate.beginMove();
    plate.moveBy(5, 5);
    plate.moveBy(20, 10);
    plate.endMove();
    expect(plate.parts.map((part) => [part.x, part.y])).toEqual([
      [50, 40],
      [120, 40],
    ]);
    expect(steps).toBe(true);

    plate.undo();
    expect(plate.parts.map((part) => [part.x, part.y])).toEqual([
      [30, 30],
      [100, 30],
    ]);
    plate.dispose();
  });

  it('records no step for a press that did not move', () => {
    const plate = plateOf();
    placed(plate, [30, 30]);
    plate.undo();
    expect(plate.canUndo).toBe(false);
    placed(plate, [30, 30]);
    plate.beginMove();
    plate.moveBy(0, 0);
    plate.endMove();
    plate.undo();
    expect(plate.parts).toEqual([]);
    plate.dispose();
  });

  it('turns a part 90° about Z around its own centre', () => {
    const plate = plateOf();
    const part = placed(plate, [100, 100], [10, 40, 5]);
    plate.press(part.id, false);
    plate.rotate();

    const turned = plate.parts[0];
    if (!turned) throw new Error('no part');
    expect([turned.x, turned.y]).toEqual([100, 100]);
    expect(turned.size.halfX).toBeCloseTo(20);
    expect(turned.size.halfY).toBeCloseTo(5);
    expect(corner(turned)).toEqual([80, 95, 0]);
    plate.dispose();
  });

  it('scales the selection the same on every axis, and refuses a scale out of range', () => {
    const plate = plateOf();
    const part = placed(plate, [100, 100], [10, 20, 30]);
    plate.press(part.id, false);
    expect(plate.selectionScale).toBe(100);

    plate.scale(200);
    const big = plate.parts[0];
    if (!big) throw new Error('no part');
    expect([big.x, big.y, big.z, ...big.scales]).toEqual([
      100, 100, 0, 200, 200, 200,
    ]);
    expect(big.size.halfX).toBeCloseTo(10);
    expect(big.size.halfY).toBeCloseTo(20);
    expect(big.size.height).toBeCloseTo(60);
    expect(corner(big)).toEqual([90, 80, 0]);

    // A scale is set against the size in the file, not against the last one.
    plate.scale(50);
    expect(plate.parts[0]?.size.height).toBeCloseTo(15);

    for (const refused of [0, 0.5, 1001, Number.NaN]) {
      const before = plate.parts;
      plate.scale(refused);
      expect(plate.parts).toBe(before);
    }

    // Too large for the volume: the part turns red and blocks the plate.
    plate.scale(1000);
    expect(plate.outside).toEqual([part.id]);
    expect(plate.printable).toBe(false);

    plate.undo();
    plate.undo();
    expect(plate.parts[0]?.scales).toEqual([200, 200, 200]);
    plate.dispose();
  });

  it('answers no shared scale for a selection of different scales', () => {
    const plate = plateOf();
    const a = placed(plate, [50, 50]);
    const b = placed(plate, [150, 50]);
    plate.press(a.id, false);
    plate.scale(150);
    plate.press(b.id, true);
    expect(plate.selectionScale).toBeUndefined();
    plate.scale(120);
    expect(plate.parts.map((part) => part.scales[0])).toEqual([120, 120]);
    plate.dispose();
  });

  it('removes the selection, and Undo brings it back', () => {
    const plate = plateOf();
    const a = placed(plate, [30, 30]);
    placed(plate, [100, 30]);
    plate.press(a.id, false);
    plate.remove();
    expect(plate.parts).toHaveLength(1);
    expect(plate.selected.length).toBe(0);
    plate.undo();
    expect(plate.parts.map((part) => part.id)).toContain(a.id);
    plate.dispose();
  });

  it(`keeps the last ${String(UNDO_STEPS)} steps`, () => {
    const plate = plateOf();
    const part = placed(plate, [100, 100]);
    plate.press(part.id, false);
    for (let i = 0; i < UNDO_STEPS + 10; i += 1) plate.rotate();
    let undone = 0;
    while (plate.canUndo) {
      plate.undo();
      undone += 1;
    }
    expect(undone).toBe(UNDO_STEPS);
    plate.dispose();
  });
});

describe('the print volume', () => {
  it('marks a part outside the bed and blocks the plate', () => {
    let current = $state<STLBed>(bed);
    const plate = plateOf(() => current);
    placed(plate, [100, 100]);
    expect(plate.outside.length).toBe(0);

    const edge = placed(plate, [245, 100]);
    expect(plate.outside.includes(edge.id)).toBe(false);
    expect(footprintOf(edge).maxX).toBe(250);

    const over = placed(plate, [248, 100]);
    expect([...plate.outside]).toEqual([over.id]);
    expect(plate.printable).toBe(false);

    const tall = placed(plate, [60, 60], [10, 10, 230]);
    expect(plate.outside.includes(tall.id)).toBe(true);

    // A printer with a smaller bed turns the part near the edge red too.
    current = { ...bed, max_x: 200 };
    expect(plate.outside.includes(edge.id)).toBe(true);
    plate.dispose();
  });
});

describe('arranging', () => {
  it('arranges every part clear of the others inside the bed', () => {
    const plate = plateOf();
    for (let i = 0; i < 6; i += 1) placed(plate, [10, 10], [40, 30, 10]);
    expect(plate.outside.length).toBeGreaterThan(0);

    expect(plate.arrange('all')).toBe(0);
    expect(plate.outside.length).toBe(0);
    const rects = plate.parts.map(footprintOf);
    for (const [i, a] of rects.entries()) {
      for (const b of rects.slice(i + 1)) {
        const clear =
          a.maxX + ARRANGE_GAP_MM <= b.minX + 1e-9 ||
          b.maxX + ARRANGE_GAP_MM <= a.minX + 1e-9 ||
          a.maxY + ARRANGE_GAP_MM <= b.minY + 1e-9 ||
          b.maxY + ARRANGE_GAP_MM <= a.minY + 1e-9;
        expect(clear).toBe(true);
      }
    }
    plate.dispose();
  });

  it('arranges the selection around the parts that stay', () => {
    const plate = plateOf();
    const stays = placed(plate, [125, 105], [60, 60, 10]);
    const a = placed(plate, [125, 105]);
    const b = placed(plate, [125, 105]);
    plate.press(a.id, false);
    plate.press(b.id, true);

    plate.arrange('selection');
    const kept = plate.parts.find((part) => part.id === stays.id);
    expect([kept?.x, kept?.y]).toEqual([125, 105]);
    const keptRect = footprintOf(stays);
    for (const part of plate.parts.filter((one) => one.id !== stays.id)) {
      const rect = footprintOf(part);
      const clear =
        rect.maxX + ARRANGE_GAP_MM <= keptRect.minX + 1e-9 ||
        keptRect.maxX + ARRANGE_GAP_MM <= rect.minX + 1e-9 ||
        rect.maxY + ARRANGE_GAP_MM <= keptRect.minY + 1e-9 ||
        keptRect.maxY + ARRANGE_GAP_MM <= rect.minY + 1e-9;
      expect(clear).toBe(true);
    }
    plate.dispose();
  });

  it('answers how many parts found no room, and leaves them where they were', () => {
    const plate = plateOf();
    placed(plate, [60, 105], [110, 200, 10]);
    placed(plate, [190, 105], [110, 200, 10]);
    const third = placed(plate, [125, 105], [110, 200, 10]);
    expect(plate.arrange('all')).toBe(1);
    const kept = plate.parts.find((part) => part.id === third.id);
    expect([kept?.x, kept?.y]).toEqual([125, 105]);
    plate.dispose();
  });

  it('adds a copy of the selection in free space and selects it', () => {
    const plate = plateOf();
    const part = placed(plate, [100, 100]);
    plate.press(part.id, false);

    expect(plate.copy()).toBe(1);
    expect(plate.parts).toHaveLength(2);
    const copy = plate.parts[1];
    if (!copy) throw new Error('no copy');
    expect([...plate.selected]).toEqual([copy.id]);
    expect(copy.geometry).toBe(part.geometry);
    expect(plate.outside.length).toBe(0);
    const a = footprintOf(part);
    const b = footprintOf(copy);
    expect(
      a.maxX + ARRANGE_GAP_MM <= b.minX ||
        b.maxX + ARRANGE_GAP_MM <= a.minX ||
        a.maxY + ARRANGE_GAP_MM <= b.minY ||
        b.maxY + ARRANGE_GAP_MM <= a.minY,
    ).toBe(true);
    plate.dispose();
  });
});

describe('no room', () => {
  const small: STLBed = {
    min_x: 0,
    min_y: 0,
    max_x: 100,
    max_y: 100,
    height: 100,
  };

  it('moves nothing when Arrange finds no room for every part', () => {
    const plate = new Plate(() => small);
    const a = placed(plate, [25, 50], [50, 90, 10]);
    const b = placed(plate, [75, 50], [48, 90, 10]);
    expect(plate.overlapping).toEqual([]);

    // Gaps of 6 mm leave room for one of the two, so neither moves.
    expect(plate.arrange('all')).toBe(1);
    expect(plate.parts.map((part) => [part.x, part.y])).toEqual([
      [a.x, a.y],
      [b.x, b.y],
    ]);
    expect(plate.overlapping).toEqual([]);
    expect(plate.canUndo).toBe(true);
    plate.undo();
    plate.undo();
    expect(plate.canUndo).toBe(false);
    plate.dispose();
  });

  it('adds no copy when the bed has no free space for it', () => {
    const plate = new Plate(() => small);
    const part = placed(plate, [50, 50], [70, 70, 10]);
    plate.press(part.id, false);
    const before = plate.parts;

    expect(plate.copy()).toBe('noRoom');
    expect(plate.parts).toBe(before);
    expect(plate.selected).toEqual([part.id]);
    plate.dispose();
  });

  it('flags parts whose boxes overlap at the same height', () => {
    const plate = plateOf();
    const a = placed(plate, [50, 50], [20, 20, 10]);
    const b = placed(plate, [60, 50], [20, 20, 10]);
    expect(plate.overlapping).toEqual([a.id, b.id]);
    // A part standing above another, as in a 3MF assembly, does not overlap it.
    const above = box(20, 20, 10);
    above.translate(150, 50, 15);
    const under = box(20, 20, 10);
    under.translate(150, 50, 5);
    plate.add(
      {
        parts: [{ geometry: under }, { geometry: above }],
        preservePlacement: true,
      },
      'stack.3mf',
    );
    expect(plate.overlapping).toEqual([a.id, b.id]);
    expect(plate.printable).toBe(true);
    plate.dispose();
  });
});

describe('the plate and the bed under it', () => {
  const small: STLBed = {
    min_x: 0,
    min_y: 0,
    max_x: 180,
    max_y: 180,
    height: 180,
  };
  const free = (plate: Plate, size: [number, number, number]): void => {
    plate.add(
      { parts: [{ geometry: box(...size) }], preservePlacement: false },
      'box.stl',
    );
  };
  const places = (plate: Plate): number[][] =>
    plate.parts.map((part) => [part.x, part.y]);

  it('puts a part added before the bed was known on the middle of the bed', () => {
    let known = $state<STLBed>();
    const plate = plateOf(() => known);
    free(plate, [20, 20, 20]);
    expect(plate.outside).toHaveLength(1);

    known = bed;
    plate.settle();
    expect(places(plate)).toEqual([[125, 105]]);
    expect(plate.outside).toEqual([]);
    // The plate before the part is still one step of Undo away.
    plate.undo();
    expect(plate.parts).toEqual([]);
    plate.redo();
    expect(places(plate)).toEqual([[125, 105]]);
  });

  it('keeps the place a file gives its parts, whenever the bed is known', () => {
    let known = $state<STLBed>();
    const plate = plateOf(() => known);
    placed(plate, [30, 40]);
    known = bed;
    plate.settle();
    expect(places(plate)).toEqual([[30, 40]]);
  });

  it('moves the parts together when only the middle of the new bed holds them', () => {
    let known = $state<STLBed>(bed);
    const plate = plateOf(() => known);
    plate.settle();
    placed(plate, [100, 105]);
    placed(plate, [190, 105]);
    known = small;
    expect(plate.outside).toHaveLength(1);
    plate.settle();
    expect(places(plate)).toEqual([
      [65, 90],
      [155, 90],
    ]);
    expect(plate.outside).toEqual([]);
  });

  it('leaves the parts where they are when they fit, or cannot fit', () => {
    let known = $state<STLBed>(bed);
    const plate = plateOf(() => known);
    plate.settle();
    placed(plate, [60, 60]);
    known = small;
    plate.settle();
    expect(places(plate)).toEqual([[60, 60]]);

    known = bed;
    plate.settle();
    placed(plate, [125, 105], [200, 20, 20]);
    known = small;
    plate.settle();
    expect(places(plate)).toEqual([
      [60, 60],
      [125, 105],
    ]);
  });

  it('puts parts a full bed has no room for beside it, apart from each other', () => {
    const plate = plateOf(() => small);
    for (let part = 0; part < 3; part += 1) free(plate, [150, 150, 10]);
    expect(plate.outside).toHaveLength(2);
    expect(plate.overlapping).toEqual([]);
    const [, second, third] = plate.parts.map(footprintOf);
    expect(second?.minX).toBeGreaterThanOrEqual(small.max_x);
    expect(third?.minX).toBeGreaterThanOrEqual(second?.maxX ?? Infinity);
  });
});

describe('the plate revision', () => {
  it('gives a plate its own number again when Undo or Redo puts it back', () => {
    const plate = plateOf();
    const part = placed(plate, [50, 50]);
    const first = plate.revision;
    plate.place(part.id, { x: 80 });
    const second = plate.revision;
    expect(second).not.toBe(first);

    plate.undo();
    expect(plate.revision).toBe(first);
    plate.redo();
    expect(plate.revision).toBe(second);
    plate.undo();
    plate.place(part.id, { x: 90 });
    // A new plate never takes the number of one that Redo could bring back.
    expect([first, second]).not.toContain(plate.revision);
  });

  it('moves on with every change, however small, and on nothing else', () => {
    const plate = plateOf();
    const part = placed(plate, [100, 100]);
    plate.press(part.id, false);
    let seen = plate.revision;
    const moved = (): boolean => {
      const changed = plate.revision !== seen;
      seen = plate.revision;
      return changed;
    };

    // A change the old rounded matrices could not tell apart.
    plate.scale(100.004);
    expect(moved()).toBe(true);
    plate.press(part.id, false);
    plate.selectAll();
    expect(moved()).toBe(false);
    plate.beginMove();
    plate.moveBy(0.001, 0);
    expect(moved()).toBe(true);
    plate.endMove();
    plate.rotate();
    expect(moved()).toBe(true);
    plate.undo();
    expect(moved()).toBe(true);
    plate.scale(Number.NaN);
    expect(moved()).toBe(false);
    plate.dispose();
  });
});

describe('a change that changes nothing', () => {
  it('moves the revision on and records Undo only when the plate changed', () => {
    const plate = plateOf();
    // Added with no placement, so it already stands where Arrange puts it.
    plate.add(
      { parts: [{ geometry: box(10, 20, 30) }], preservePlacement: false },
      'a.stl',
    );
    plate.selectAll();
    const before = plate.revision;

    plate.beginMove();
    plate.moveBy(0, 0);
    plate.endMove();
    expect(plate.revision).toBe(before);

    expect(plate.arrange('all')).toBe(0);
    expect(plate.revision).toBe(before);

    // Undo holds the adding and nothing after it.
    plate.undo();
    expect(plate.parts).toEqual([]);
    expect(plate.canUndo).toBe(false);
    plate.dispose();
  });
});

describe('a drag back to where it began', () => {
  it('records no Undo step', () => {
    const plate = plateOf();
    const part = placed(plate, [100, 100]);
    plate.press(part.id, false);
    plate.beginMove();
    plate.moveBy(30, 10);
    plate.moveBy(0, 0);
    plate.endMove();
    expect([plate.parts[0]?.x, plate.parts[0]?.y]).toEqual([100, 100]);

    // Undo holds the adding and nothing after it.
    plate.undo();
    expect(plate.parts).toEqual([]);
    expect(plate.canUndo).toBe(false);
    plate.dispose();
  });
});

describe('R while the button is still down', () => {
  it('records the turn once, and the release nothing', () => {
    const plate = plateOf();
    const part = placed(plate, [100, 100]);
    plate.press(part.id, false);
    plate.beginMove();
    plate.rotate();
    plate.endMove();

    plate.undo();
    expect(plate.parts[0]?.size.halfX).toBeCloseTo(5);
    // The step before the turn is the adding, and nothing else.
    plate.undo();
    expect(plate.parts).toEqual([]);
    expect(plate.canUndo).toBe(false);
    plate.dispose();
  });

  it('keeps a move made before the turn as a step of its own', () => {
    const plate = plateOf();
    const part = placed(plate, [100, 100]);
    plate.press(part.id, false);
    plate.beginMove();
    plate.moveBy(20, 0);
    plate.rotate();
    plate.moveBy(40, 0);
    plate.endMove();
    expect(plate.parts[0]?.x).toBe(120);

    plate.undo();
    expect([plate.parts[0]?.x, plate.parts[0]?.size.halfX]).toEqual([120, 5]);
    plate.undo();
    expect(plate.parts[0]?.x).toBe(100);
    plate.dispose();
  });
});

describe('Undo during a drag', () => {
  it('ends the drag, so the part Undo removed does not come back', () => {
    const plate = plateOf();
    const part = placed(plate, [100, 100]);
    const freed = vi.fn();
    part.geometry.addEventListener('dispose', freed);
    plate.press(part.id, false);
    plate.beginMove();
    plate.moveBy(5, 0);

    plate.undo();
    expect(plate.parts).toEqual([]);
    // Redo still holds the part, so its mesh is kept until a change ends Redo.
    expect(freed).not.toHaveBeenCalled();
    plate.moveBy(10, 0);
    plate.endMove();
    expect(plate.parts).toEqual([]);
    placed(plate, [50, 50]);
    expect(freed).toHaveBeenCalledTimes(1);
    plate.dispose();
  });
});

describe('the meshes the plate holds', () => {
  const watched = (plate: Plate, at: [number, number]) => {
    const part = placed(plate, at);
    const freed = vi.fn();
    part.geometry.addEventListener('dispose', freed);
    return { part, freed };
  };

  it('frees a removed part’s mesh once Undo no longer holds it', () => {
    const plate = plateOf();
    const { part, freed } = watched(plate, [50, 50]);
    const other = placed(plate, [150, 50]);
    plate.press(part.id, false);
    plate.remove();
    expect(freed).not.toHaveBeenCalled();

    plate.press(other.id, false);
    for (let i = 0; i < UNDO_STEPS; i += 1) plate.rotate();
    expect(freed).toHaveBeenCalledTimes(1);
    plate.dispose();
  });

  it('frees a part’s mesh when Undo takes back its adding', () => {
    const plate = plateOf();
    const { freed } = watched(plate, [50, 50]);
    plate.undo();
    expect(plate.parts).toEqual([]);
    expect(freed).not.toHaveBeenCalled();
    // A new change ends what Redo could bring back, and the mesh with it.
    placed(plate, [150, 50]);
    expect(freed).toHaveBeenCalledTimes(1);
    plate.dispose();
  });

  it('keeps a mesh a copy still uses', () => {
    const plate = plateOf();
    const { part, freed } = watched(plate, [50, 50]);
    plate.press(part.id, false);
    plate.copy();
    plate.press(part.id, false);
    plate.remove();
    plate.selectAll();
    for (let i = 0; i < UNDO_STEPS + 1; i += 1) plate.rotate();
    expect(freed).not.toHaveBeenCalled();
    plate.dispose();
  });
});

describe('lay flat', () => {
  it('finds every triangle of the flat face under the pointer', () => {
    // A box's 12 triangles: each side is two of them.
    const geometry = box(10, 20, 30);
    for (let face = 0; face < 12; face += 1) {
      const faces = coplanarFaces(geometry, face);
      expect(faces).toHaveLength(2);
      expect(faces).toContain(face);
    }
    geometry.dispose();
  });

  it('takes two coplanar islands as one face', () => {
    const left = box(10, 10, 10);
    const right = box(10, 10, 10).translate(30, 0, 0);
    const joined = new BufferGeometry().setAttribute(
      'position',
      new Float32BufferAttribute(
        [
          ...left.getAttribute('position').array,
          ...right.getAttribute('position').array,
        ],
        3,
      ),
    );
    // A three.js box lists its sides as +X, -X, +Y, -Y, +Z, -Z, two
    // triangles each, so triangles 6 and 7 are the -Y side of the first box.
    const normal = faceNormal(joined, 6);
    expect(normal.y).toBeCloseTo(-1);
    const faces = coplanarFaces(joined, 6);
    expect(faces).toEqual([6, 7, 18, 19]);
    for (const one of [left, right, joined]) one.dispose();
  });

  it('turns the chosen face to point straight down', () => {
    for (const normal of [
      new Vector3(1, 0, 0),
      new Vector3(0, 0, 1),
      new Vector3(0, 0, -1),
      new Vector3(1, 1, 1).normalize(),
    ]) {
      const rotation = layFlatRotation(new Matrix4(), normal);
      const down = normal.clone().transformDirection(rotation);
      expect(down.x).toBeCloseTo(0);
      expect(down.y).toBeCloseTo(0);
      expect(down.z).toBeCloseTo(-1);
    }
  });

  it('lays a part on the face pressed and drops it onto the bed', () => {
    const plate = plateOf();
    const part = placed(plate, [100, 100], [10, 20, 30]);
    // Face 0 of a three.js box is on its +X side.
    const side = faceNormal(part.geometry, 0);
    expect(side.x).toBeCloseTo(1);

    plate.layFlat(part.id, 0);
    const laid = plate.parts[0];
    if (!laid) throw new Error('no part');
    expect([laid.x, laid.y]).toEqual([100, 100]);
    expect(laid.size.height).toBeCloseTo(10);
    expect(corner(laid)[2]).toBe(0);
    const down = side.transformDirection(laid.rotation);
    expect(down.z).toBeCloseTo(-1);

    plate.undo();
    expect(plate.parts[0]?.size.height).toBeCloseTo(30);
    plate.dispose();
  });
});

describe('write behaviour', () => {
  it('replaces the parts once per change and not on a press that selects nothing new', () => {
    const plate = plateOf();
    const part = placed(plate, [50, 50]);
    const before = plate.parts;
    plate.press(part.id, false);
    plate.press(part.id, false);
    expect(plate.parts).toBe(before);
    const selected = plate.selected;
    plate.press(part.id, false);
    expect(plate.selected).toBe(selected);
    plate.dispose();
  });
});

describe('objects: names, settings and modifiers', () => {
  it('renames an object, refuses an empty name, and Undo takes it back', () => {
    const plate = plateOf();
    const part = placed(plate, [50, 50]);
    const before = plate.revision;
    plate.rename(part.id, '  Bracket  ');
    expect(plate.parts[0]?.name).toBe('Bracket');
    expect(plate.revision).toBe(before + 1);
    plate.rename(part.id, '   ');
    expect(plate.parts[0]?.name).toBe('Bracket');
    expect(plate.revision).toBe(before + 1);
    plate.undo();
    expect(plate.parts[0]?.name).toBe('box.stl');
  });

  it('writes PrusaSlicer’s keys for a setting and refuses a value out of bounds', () => {
    const plate = plateOf();
    const part = placed(plate, [50, 50]);
    const target = { part: part.id };
    plate.setSetting(target, 'infill', 40);
    plate.setSetting(target, 'supports', 'enforcers');
    plate.setSetting(target, 'brim', 0);
    expect(plate.parts[0]?.settings).toEqual({
      fill_density: '40%',
      support_material: '1',
      support_material_auto: '0',
      brim_width: '0',
      brim_type: 'no_brim',
    });

    const revision = plate.revision;
    plate.setSetting(target, 'infill', 140);
    plate.setSetting(target, 'walls', 2.5);
    plate.setSetting(target, 'pattern', 'spiral');
    plate.setSetting(target, 'infill', 40);
    expect(plate.revision).toBe(revision);

    plate.setSetting(target, 'supports', 'off');
    expect(plate.parts[0]?.settings).toMatchObject({ support_material: '0' });
    expect(plate.parts[0]?.settings).not.toHaveProperty(
      'support_material_auto',
    );

    plate.removeSettings(target, ['fill_density']);
    expect(plate.parts[0]?.settings).not.toHaveProperty('fill_density');
    plate.undo();
    expect(plate.parts[0]?.settings).toHaveProperty('fill_density', '40%');
  });

  it('adds a modifier in the middle of the object and selects it', () => {
    const plate = plateOf();
    const part = placed(plate, [50, 50], [20, 20, 10]);
    const id = plate.addModifier(part.id, 'ParameterModifier', 'box');
    if (!id) throw new Error('no modifier was added');
    const [modifier] = plate.parts[0]?.modifiers ?? [];
    expect(modifier?.type).toBe('ParameterModifier');
    expect(plate.modifier).toEqual({ part: part.id, modifier: id });
    expect(plate.selected).toEqual([part.id]);
    const own = plate.parts[0];
    if (!own || !modifier) throw new Error('the modifier is missing');
    expect(boxOf(own, modifier.matrix, modifier.geometry)).toEqual({
      x: 0,
      y: 0,
      z: 5,
      width: 10,
      depth: 10,
      height: 5,
    });
  });

  it('gives only a modifier a setting a modifier may change', () => {
    const plate = plateOf();
    const part = placed(plate, [50, 50]);
    const id = plate.addModifier(part.id, 'ParameterModifier', 'cylinder');
    if (!id) throw new Error('no modifier was added');
    const ref = { part: part.id, modifier: id };
    plate.setSetting(ref, 'layerHeight', 0.1);
    plate.setSetting(ref, 'walls', 5);
    expect(plate.parts[0]?.modifiers[0]?.settings).toEqual({ perimeters: '5' });
    expect(plate.parts[0]?.settings).toEqual({});

    // A support blocker changes no setting, so its settings go.
    plate.retypeModifier(ref, 'SupportBlocker');
    expect(plate.parts[0]?.modifiers[0]?.settings).toEqual({});
    plate.setSetting(ref, 'walls', 4);
    expect(plate.parts[0]?.modifiers[0]?.settings).toEqual({});
  });

  it('places a modifier at a box, and refuses a box with no size', () => {
    const plate = plateOf();
    const part = placed(plate, [50, 50], [20, 20, 10]);
    const id = plate.addModifier(part.id, 'SupportEnforcer', 'sphere');
    if (!id) throw new Error('no modifier was added');
    const ref = { part: part.id, modifier: id };
    const box = { x: 3, y: -2, z: 8, width: 4, depth: 6, height: 2 };
    plate.placeModifier(ref, box);
    const read = (): unknown => {
      const own = plate.parts[0];
      const modifier = own?.modifiers[0];
      return own && modifier
        ? boxOf(own, modifier.matrix, modifier.geometry)
        : undefined;
    };
    expect(read()).toEqual(box);
    const revision = plate.revision;
    plate.placeModifier(ref, { ...box, width: 0 });
    plate.placeModifier(ref, { ...box, x: Number.NaN });
    expect(plate.revision).toBe(revision);
    expect(read()).toEqual(box);
  });

  it('moves and turns a modifier with its object', () => {
    const plate = plateOf();
    const part = placed(plate, [50, 50], [20, 10, 10]);
    const id = plate.addModifier(part.id, 'NegativeVolume', 'box');
    if (!id) throw new Error('no modifier was added');
    plate.placeModifier(
      { part: part.id, modifier: id },
      { x: 6, y: 0, z: 5, width: 4, depth: 4, height: 4 },
    );
    plate.press(part.id, false);
    plate.beginMove();
    plate.moveBy(30, 10);
    plate.endMove();
    plate.rotate();
    const own = plate.parts[0];
    const modifier = own?.modifiers[0];
    if (!own || !modifier) throw new Error('the modifier is missing');
    // A quarter turn about Z takes +X to +Y, around the object's centre.
    expect(boxOf(own, modifier.matrix, modifier.geometry)).toEqual({
      x: 0,
      y: 6,
      z: 5,
      width: 4,
      depth: 4,
      height: 4,
    });
    expect([own.x, own.y]).toEqual([80, 60]);
  });

  it('drags the selected modifier alone, and Undo takes the drag back in one step', () => {
    const plate = plateOf();
    const part = placed(plate, [50, 50], [20, 20, 10]);
    const id = plate.addModifier(part.id, 'ParameterModifier', 'box');
    if (!id) throw new Error('no modifier was added');
    const ref = { part: part.id, modifier: id };
    plate.beginMove(ref);
    plate.moveBy(2, 1);
    plate.moveBy(4, 3);
    plate.endMove();
    const own = plate.parts[0];
    const modifier = own?.modifiers[0];
    if (!own || !modifier) throw new Error('the modifier is missing');
    expect(boxOf(own, modifier.matrix, modifier.geometry)).toMatchObject({
      x: 4,
      y: 3,
    });
    expect([own.x, own.y]).toEqual([50, 50]);
    plate.undo();
    const back = plate.parts[0]?.modifiers[0];
    if (!back) throw new Error('the modifier is missing');
    expect(boxOf(own, back.matrix, back.geometry)).toMatchObject({
      x: 0,
      y: 0,
    });
  });

  it('deletes the selected modifier and keeps its object, and Undo brings it back', () => {
    const plate = plateOf();
    const part = placed(plate, [50, 50]);
    plate.addModifier(part.id, 'SupportBlocker', 'box');
    plate.remove();
    expect(plate.parts).toHaveLength(1);
    expect(plate.parts[0]?.modifiers).toEqual([]);
    expect(plate.modifier).toBeUndefined();
    plate.undo();
    expect(plate.parts[0]?.modifiers).toHaveLength(1);
    plate.removePart(part.id);
    expect(plate.parts).toEqual([]);
  });

  it('hides a part in the view without changing the plate or Undo', () => {
    const plate = plateOf();
    const part = placed(plate, [50, 50]);
    const revision = plate.revision;
    const undoable = plate.canUndo;
    plate.setHidden(part.id, true);
    expect(plate.hidden).toEqual([part.id]);
    plate.setHidden(part.id, true);
    expect(plate.hidden).toEqual([part.id]);
    plate.setHidden(part.id, false);
    expect(plate.hidden).toEqual([]);
    expect(plate.revision).toBe(revision);
    expect(plate.canUndo).toBe(undoable);
  });

  it('copies an object with its settings and modifiers', () => {
    const plate = plateOf();
    const part = placed(plate, [50, 50]);
    plate.setSetting({ part: part.id }, 'walls', 4);
    plate.addModifier(part.id, 'ParameterModifier', 'box');
    expect(plate.copy()).toBe(1);
    const copy = plate.parts[1];
    expect(copy?.settings).toEqual({ perimeters: '4' });
    expect(copy?.modifiers).toHaveLength(1);
    expect(plate.modifier).toBeUndefined();
  });

  it('selects the object again on a press on it while its modifier is selected', () => {
    const plate = plateOf();
    const part = placed(plate, [50, 50]);
    plate.addModifier(part.id, 'ParameterModifier', 'box');
    expect(plate.modifier).toBeDefined();
    plate.press(part.id, false);
    expect(plate.modifier).toBeUndefined();
    expect(plate.selected).toEqual([part.id]);
  });
});

describe('Redo', () => {
  it('makes each change Undo took back again, in order', () => {
    const plate = plateOf();
    const part = placed(plate, [100, 100]);
    plate.press(part.id, false);
    plate.place(part.id, { x: 120 });
    plate.turn('z', 90);
    expect(plate.canRedo).toBe(false);

    plate.undo();
    plate.undo();
    expect(plate.parts[0]?.x).toBe(100);
    expect(plate.canRedo).toBe(true);
    const revision = plate.revision;

    plate.redo();
    expect(plate.parts[0]?.x).toBe(120);
    expect(plate.parts[0]?.size.halfX).toBe(5);
    plate.redo();
    expect(plate.parts[0]?.size.halfX).toBeCloseTo(10, 9);
    expect(plate.canRedo).toBe(false);
    expect(plate.revision).toBe(revision + 2);
    plate.redo();
    expect(plate.revision).toBe(revision + 2);

    // Undo and Redo walk the same steps both ways.
    plate.undo();
    plate.undo();
    plate.undo();
    expect(plate.parts).toEqual([]);
    plate.redo();
    expect(plate.parts[0]?.id).toBe(part.id);
    plate.dispose();
  });

  it('ends once a new change is made', () => {
    const plate = plateOf();
    const part = placed(plate, [100, 100]);
    plate.press(part.id, false);
    plate.place(part.id, { y: 80 });
    plate.undo();
    expect(plate.canRedo).toBe(true);
    plate.place(part.id, { x: 90 });
    expect(plate.canRedo).toBe(false);
    plate.redo();
    expect([plate.parts[0]?.x, plate.parts[0]?.y]).toEqual([90, 100]);
    plate.dispose();
  });

  it('brings back the plate a drag began from when Undo came in the middle of it', () => {
    const plate = plateOf();
    const part = placed(plate, [100, 100]);
    plate.press(part.id, false);
    plate.place(part.id, { x: 110 });
    plate.beginMove();
    plate.moveBy(30, 0);
    plate.undo();
    expect(plate.parts[0]?.x).toBe(100);
    plate.moveBy(40, 0);
    plate.endMove();
    plate.redo();
    expect(plate.parts[0]?.x).toBe(110);
    plate.dispose();
  });

  it('keeps a drag open while Redo is asked as a step of its own', () => {
    const plate = plateOf();
    const part = placed(plate, [100, 100]);
    plate.press(part.id, false);
    plate.place(part.id, { x: 110 });
    plate.undo();
    plate.beginMove();
    plate.moveBy(5, 0);
    plate.redo();
    // The drag was a change, so it is the step and Redo has nothing left.
    expect(plate.parts[0]?.x).toBe(105);
    expect(plate.canRedo).toBe(false);
    plate.undo();
    expect(plate.parts[0]?.x).toBe(100);
    plate.dispose();
  });
});

describe('the transform tools', () => {
  it('places a part where it is typed and refuses a place it cannot take', () => {
    const plate = plateOf();
    const part = placed(plate, [100, 100]);
    plate.place(part.id, { x: 50, z: 10 });
    expect([plate.parts[0]?.x, plate.parts[0]?.y, plate.parts[0]?.z]).toEqual([
      50, 100, 10,
    ]);
    const before = plate.parts;
    for (const refused of [
      { z: -1 },
      { x: Number.NaN },
      { y: Number.POSITIVE_INFINITY },
      { x: 20_000 },
    ]) {
      plate.place(part.id, refused);
      expect(plate.parts).toBe(before);
    }
    plate.dispose();
  });

  it('scales one axis, and says no shared scale once the axes differ', () => {
    const plate = plateOf();
    const part = placed(plate, [100, 100]);
    plate.press(part.id, false);
    expect(plate.selectionScale).toBe(100);
    plate.stretch(part.id, [100, 100, 50]);
    expect(plate.parts[0]?.size.height).toBeCloseTo(15, 9);
    expect(plate.parts[0]?.scales).toEqual([100, 100, 50]);
    expect(plate.selectionScale).toBeUndefined();
    const before = plate.parts;
    plate.stretch(part.id, [100, 0.5, 50]);
    plate.stretch(part.id, [100, 100, 50]);
    expect(plate.parts).toBe(before);
    // A uniform scale makes the axes the same again.
    plate.scale(200);
    expect(plate.parts[0]?.scales).toEqual([200, 200, 200]);
    expect(plate.parts[0]?.size.height).toBeCloseTo(60, 9);
    plate.dispose();
  });

  it('turns about an axis of the bed and drops the part after a turn about X', () => {
    const plate = plateOf();
    const part = placed(plate, [100, 100]);
    plate.place(part.id, { z: 20 });
    plate.press(part.id, false);
    plate.turn('x', 90);
    const turned = plate.parts[0];
    expect(turned?.z).toBe(0);
    // The box is 20 deep and 30 tall, so it now stands 20 tall.
    expect(turned?.size.height).toBeCloseTo(20, 9);
    expect(turned?.size.halfY).toBeCloseTo(15, 9);
    const before = plate.parts;
    plate.turn('y', 360);
    plate.turn('y', Number.NaN);
    expect(plate.parts).toBe(before);
    plate.dispose();
  });

  it('applies a drag of the handles from where it began, as one step of Undo', () => {
    const plate = plateOf();
    const part = placed(plate, [100, 100]);
    plate.press(part.id, false);
    plate.beginMove();
    plate.transformBy({ kind: 'move', by: [5, 0, 3] });
    plate.transformBy({ kind: 'move', by: [10, -2, -7] });
    expect([plate.parts[0]?.x, plate.parts[0]?.y, plate.parts[0]?.z]).toEqual([
      110, 98, 0,
    ]);
    plate.endMove();

    plate.beginMove();
    plate.transformBy({ kind: 'stretch', by: [2, 1, 0.5] });
    plate.transformBy({ kind: 'stretch', by: [50, 1, 1] });
    expect(plate.parts[0]?.scales).toEqual([1000, 100, 100]);
    plate.endMove();

    plate.beginMove();
    plate.transformBy({
      kind: 'turn',
      by: new Matrix4().makeRotationY(Math.PI / 2),
    });
    plate.endMove();
    expect(plate.parts[0]?.z).toBe(0);
    expect(plate.parts[0]?.size.height).toBeCloseTo(100, 6);

    plate.undo();
    expect(plate.parts[0]?.scales).toEqual([1000, 100, 100]);
    plate.undo();
    expect(plate.parts[0]?.scales).toEqual([100, 100, 100]);
    plate.undo();
    expect([plate.parts[0]?.x, plate.parts[0]?.z]).toEqual([100, 0]);
    plate.dispose();
  });

  it('takes no step of the handles without a drag, or while a modifier is dragged', () => {
    const plate = plateOf();
    const part = placed(plate, [100, 100]);
    plate.press(part.id, false);
    const before = plate.parts;
    plate.transformBy({ kind: 'move', by: [5, 0, 0] });
    expect(plate.parts).toBe(before);
    const modifier = plate.addModifier(part.id, 'ParameterModifier', 'box');
    if (!modifier) throw new Error('no modifier');
    const withModifier = plate.parts;
    plate.beginMove({ part: part.id, modifier });
    plate.transformBy({ kind: 'move', by: [5, 0, 0] });
    plate.endMove();
    expect(plate.parts).toBe(withModifier);
    plate.dispose();
  });
});
