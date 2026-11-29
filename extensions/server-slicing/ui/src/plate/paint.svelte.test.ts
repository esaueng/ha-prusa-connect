// The painting PrusaSlicer writes, read and written back, and the brush
// against PrusaSlicer's own. The projects under testdata/paint were painted by
// the TriangleSelector of PrusaSlicer 2.9.2 and saved again by PrusaSlicer
// 2.9.2 (extensions/threemf/threemf/testdata/paint/make.sh); the JSON beside
// each holds the strokes and the leaf triangles PrusaSlicer ended with.
import { BufferGeometry, Float32BufferAttribute } from 'three';
import { describe, expect, it } from 'vitest';

import { ThreeMFArchive } from '../views/prepare-panel/three-mf-archive';
import { readMeshFile } from '../views/prepare-panel/mesh-import';
import boxStrokes from './testdata/paint/paint-box.json';
import ballStrokes from './testdata/paint/paint-ball.json';
import {
  decodePaint,
  encodePaint,
  MAX_PAINT_TEXT,
  PAINT_STATES,
  type PaintState,
} from './paint-codec';
import { PaintSelector, paintMeshOf } from './paint-selector';
import { reorderPaint } from './paint';

interface Strokes {
  readonly layers: readonly {
    readonly name: string;
    readonly ops: readonly {
      readonly kind: string;
      readonly cursor: string;
      readonly center: readonly number[];
      readonly camera: readonly number[];
      readonly radius: number;
      readonly angle: number;
      readonly state: number;
      readonly highlight: number;
      readonly facet: number;
    }[];
    readonly leaves: Readonly<Record<string, readonly number[][][]>>;
  }[];
}

const GOLDEN: Readonly<Record<string, Strokes>> = {
  box: boxStrokes satisfies Strokes,
  ball: ballStrokes satisfies Strokes,
};

const toolOf = (name: string): 'supports' | 'seam' =>
  name === 'seam' ? 'seam' : 'supports';

const STATES: readonly PaintState[] = [
  PAINT_STATES.none,
  PAINT_STATES.enforce,
  PAINT_STATES.block,
];

const stateOf = (state: number): PaintState =>
  STATES[state] ?? PAINT_STATES.none;

const fileOf = async (name: string): Promise<File> => {
  const url = new URL(
    `./testdata/paint/prusaslicer-2.9.2-paint-${name}.3mf`,
    import.meta.url,
  );
  // eslint-disable-next-line no-restricted-globals -- The fixture is a bundled asset and calls no core API.
  const response = await fetch(url);
  return new File([await response.blob()], `${name}.3mf`);
};

/** The painting of each triangle as the file spells it, by attribute. */
const attributesOf = async (
  name: string,
): Promise<Record<'supports' | 'seam', Map<number, string>>> => {
  const file = await fileOf(name);
  const archive = new ThreeMFArchive(new Uint8Array(await file.arrayBuffer()));
  const bytes = await archive.read('3D/3dmodel.model');
  const text = new TextDecoder().decode(bytes);
  const out = {
    supports: new Map<number, string>(),
    seam: new Map<number, string>(),
  };
  [...text.matchAll(/<triangle [^>]*\/>/gu)].forEach((match, facet) => {
    for (const tool of ['supports', 'seam'] as const) {
      const found = new RegExp(`slic3rpe:custom_${tool}="([^"]*)"`, 'u').exec(
        match[0],
      );
      if (found?.[1]) out[tool].set(facet, found[1]);
    }
  });
  return out;
};

/**
 * How far PrusaSlicer moved the mesh to centre it when it saved the project
 * again, which it records as source_offset_x, _y and _z. The strokes and the
 * leaves are in the coordinates before.
 */
const offsetOf = async (name: string): Promise<[number, number, number]> => {
  const file = await fileOf(name);
  const archive = new ThreeMFArchive(new Uint8Array(await file.arrayBuffer()));
  const config = new TextDecoder().decode(
    await archive.read('Metadata/Slic3r_PE_model.config'),
  );
  const axis = (letter: string): number =>
    Number(
      new RegExp(`key="source_offset_${letter}" value="([^"]+)"`, 'u').exec(
        config,
      )?.[1] ?? 0,
    );
  return [axis('x'), axis('y'), axis('z')];
};

const moved = (
  point: readonly number[],
  by: readonly [number, number, number],
): [number, number, number] => [
  (point[0] ?? 0) - by[0],
  (point[1] ?? 0) - by[1],
  (point[2] ?? 0) - by[2],
];

const key = (corners: readonly number[]): string =>
  [0, 1, 2]
    .map((corner) =>
      corners
        .slice(corner * 3, corner * 3 + 3)
        .map((value) => value.toFixed(4))
        .join(','),
    )
    .sort()
    .join('|');

describe('the support and seam painting of PrusaSlicer', () => {
  for (const name of ['box', 'ball']) {
    it(`reads the ${name} PrusaSlicer saved and writes every triangle back the same`, async () => {
      const attributes = await attributesOf(name);
      const read = await readMeshFile(await fileOf(name));
      const [part] = read.parts;
      expect(part?.paint?.supports).toEqual(attributes.supports);
      expect(part?.paint?.seam).toEqual(attributes.seam);
      for (const map of [attributes.supports, attributes.seam]) {
        expect(map.size).toBeGreaterThan(0);
        for (const text of map.values()) {
          const node = decodePaint(text);
          expect(node).toBeDefined();
          if (node) expect(encodePaint(node)).toBe(text);
        }
      }
    });

    it(`paints the ${name} as PrusaSlicer's own brush did, digit for digit`, async () => {
      const attributes = await attributesOf(name);
      const offset = await offsetOf(name);
      const read = await readMeshFile(await fileOf(name));
      const geometry = read.parts[0]?.geometry;
      expect(geometry).toBeDefined();
      if (!geometry) return;
      for (const layer of GOLDEN[name]?.layers ?? []) {
        const selector = new PaintSelector(paintMeshOf(geometry));
        for (const op of layer.ops) {
          const highlight =
            op.highlight > 0
              ? { degrees: op.highlight, down: [0, 0, -1] as const }
              : undefined;
          if (op.kind === 'fill')
            selector.smartFill(
              op.facet,
              op.angle,
              stateOf(op.state),
              highlight,
            );
          else
            selector.selectPatch(
              op.facet,
              {
                kind: op.cursor === 'sphere' ? 'sphere' : 'circle',
                center: moved(op.center, offset),
                source: moved(op.camera, offset),
                radius: op.radius,
              },
              stateOf(op.state),
              highlight,
            );
        }
        expect(selector.serialize()).toEqual(attributes[toolOf(layer.name)]);
      }
    });

    it(`puts the ${name}'s painted triangles where PrusaSlicer has them`, async () => {
      const attributes = await attributesOf(name);
      const offset = await offsetOf(name);
      const read = await readMeshFile(await fileOf(name));
      const geometry = read.parts[0]?.geometry;
      if (!geometry) throw new Error('no mesh');
      for (const layer of GOLDEN[name]?.layers ?? []) {
        const selector = new PaintSelector(
          paintMeshOf(geometry),
          attributes[toolOf(layer.name)],
        );
        const shown: Record<string, string[]> = { '1': [], '2': [] };
        selector.leaves((_facet, state, corners) => {
          shown[String(state)]?.push(key([...corners]));
        });
        for (const state of ['1', '2']) {
          const want = (layer.leaves[state] ?? []).map((triangle) =>
            key(
              triangle.flatMap((corner) =>
                moved([corner[0] ?? 0, corner[1] ?? 0, corner[2] ?? 0], offset),
              ),
            ),
          );
          expect(shown[state]?.sort()).toEqual(want.sort());
        }
      }
    });
  }

  it('refuses painting PrusaSlicer would misread', () => {
    for (const text of [
      '',
      '00a',
      '4 ',
      '00D',
      '00007',
      'C',
      '1',
      '41',
      '44',
      '0'.repeat(MAX_PAINT_TEXT) + '1',
    ])
      expect(decodePaint(text), text.slice(0, 12)).toBeUndefined();
    // 65 splits inside each other, which PrusaSlicer 2.9.6 saves again.
    const deepest = '0'.repeat(66) + '1'.repeat(65);
    for (const text of [
      '4',
      '8',
      '481',
      '405',
      '4086',
      '480A',
      '84483',
      deepest,
    ])
      expect(
        encodePaint(decodePaint(text) ?? { sides: 0, side: 0, state: 0 }),
      ).toBe(text);
  });

  it('keeps a split of one or three sides exactly when the corners change order', () => {
    // A split of one side on side 0, and of three sides, with leaves of
    // both states: the same triangles in either order of corners.
    for (const text of ['481', '405', '84483']) {
      const node = decodePaint(text);
      expect(node, text).toBeDefined();
      const back = reorderPaint(reorderPaint(text, [0, 2, 1]) ?? '', [0, 2, 1]);
      expect(back).toBe(text);
    }
    // Side 0 of corners 0, 1, 2 is the side across from corner 0, which
    // stays corner 0 when 1 and 2 swap.
    expect(reorderPaint('481', [0, 2, 1])).toBe('841');
  });

  it('samples a split of two sides again where the order changes its diagonal', () => {
    // Two sides split, keeping side 1: a corner triangle of state 1 and a
    // four-sided rest cut by a diagonal. With the rest of one state the
    // result is exact: the corner keeps its state and the rest its own.
    expect(reorderPaint('4886', [0, 2, 1])).toBe('488A');
    // A rest of two states is followed by smaller triangles of each.
    const mixed = decodePaint(reorderPaint('4486', [0, 2, 1]) ?? '');
    expect(mixed?.sides).toBe(2);
    const states = new Set<number>();
    const walk = (node: typeof mixed): void => {
      if (!node) return;
      if (node.children) node.children.forEach(walk);
      else states.add(node.state);
    };
    walk(mixed);
    expect([...states].sort()).toEqual([1, 2]);
  });

  it('reads what the server takes: no bound on the depth, and 1,398,101 digits', () => {
    // A triangle split on three sides at every level down to depth 10 is
    // 1,398,101 digits, a painting PrusaSlicer 2.9.6 saves again as it read
    // it.
    const full = (depth: number): string => {
      const nibbles: string[] = [];
      const pending = [0];
      for (
        let level = pending.pop();
        level !== undefined;
        level = pending.pop()
      ) {
        if (level === depth) nibbles.push('4');
        else {
          nibbles.push('3');
          pending.push(level + 1, level + 1, level + 1, level + 1);
        }
      }
      return nibbles.reverse().join('');
    };
    const long = full(10);
    expect(long.length).toBe(1_398_101);
    const node = decodePaint(long);
    expect(node).toBeDefined();
    if (node) expect(encodePaint(node)).toBe(long);
    const deep = '0'.repeat(2001) + '1'.repeat(2000);
    expect(decodePaint(deep)).toBeDefined();
    expect(
      encodePaint(decodePaint(deep) ?? { sides: 0, side: 0, state: 0 }),
    ).toBe(deep);
  });

  it('keeps a small dab on a long, thin triangle when a mirror reorders its corners', () => {
    // A triangle 100 mm long and 0.05 mm wide, dabbed with a brush of 0.3
    // mm. Its short side is below the brush's edge limit, so its splits are
    // of two sides, and a dab lies in a four-sided rest. The rest is cut by
    // another diagonal once the corners swap, and no dab may be lost.
    const LONG = 100;
    const WIDE = 0.05;
    const triangle = (swapped: boolean) =>
      new BufferGeometry().setAttribute(
        'position',
        new Float32BufferAttribute(
          swapped
            ? [0, 0, 0, 0, WIDE, 0, LONG, 0, 0]
            : [0, 0, 0, LONG, 0, 0, 0, WIDE, 0],
          3,
        ),
      );
    const paintedArea = (paint: string, swapped: boolean): number => {
      let area = 0;
      new PaintSelector(
        paintMeshOf(triangle(swapped)),
        new Map([[0, paint]]),
      ).leaves((_facet, _state, p) => {
        const ux = (p[3] ?? 0) - (p[0] ?? 0);
        const uy = (p[4] ?? 0) - (p[1] ?? 0);
        const vx = (p[6] ?? 0) - (p[0] ?? 0);
        const vy = (p[7] ?? 0) - (p[1] ?? 0);
        area += Math.abs(ux * vy - uy * vx) / 2;
      });
      return area;
    };
    const lost: string[] = [];
    for (let x = 2; x < LONG; x += 4)
      for (const across of [0.25, 0.5, 0.75]) {
        const y = WIDE * across * (1 - x / LONG);
        const selector = new PaintSelector(paintMeshOf(triangle(false)));
        selector.selectPatch(
          0,
          {
            kind: 'sphere',
            center: [x, y, 0],
            source: [x, y, 10],
            radius: 0.3,
          },
          PAINT_STATES.enforce,
        );
        const text = selector.serialize().get(0) ?? '';
        if (paintedArea(text, false) === 0) continue;
        if (paintedArea(reorderPaint(text, [0, 2, 1]) ?? '', true) === 0)
          lost.push(`${String(x)},${String(across)}`);
      }
    expect(lost).toEqual([]);
  });

  it('finds neighbours within a volume, never across one that touches a side', () => {
    // Volume one is a triangle standing on the diagonal of volume two's
    // square. Read first, it would take the diagonal's neighbour from the
    // square's other half, and a sphere could not cross the diagonal.
    const geometry = new BufferGeometry().setAttribute(
      'position',
      new Float32BufferAttribute(
        [
          0, 0, 0, 10, 10, 0, 5, 5, 10, 0, 0, 0, 10, 0, 0, 10, 10, 0, 0, 0, 0,
          10, 10, 0, 0, 10, 0,
        ],
        3,
      ),
    );
    const selector = new PaintSelector(
      paintMeshOf(geometry, [
        [0, 0],
        [1, 2],
      ]),
    );
    const touched = selector.selectPatch(
      1,
      { kind: 'sphere', center: [6, 5, 0], source: [6, 5, -10], radius: 3 },
      PAINT_STATES.enforce,
    );
    expect([...touched].sort()).toEqual([1, 2]);
  });
});
