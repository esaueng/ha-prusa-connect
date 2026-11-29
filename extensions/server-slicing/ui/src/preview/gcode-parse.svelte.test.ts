// The G-code reader against files PrusaSlicer 2.9.6 sliced, and one written
// by hand. The expected numbers were counted from the files with a separate
// script, never with this parser: the layer heights from the `;Z:` comments,
// and the filament from the slicer's own `filament used [mm]` line.
import { describe, expect, it } from 'vitest';

import { durationOf, GcodeParser } from './gcode-parse';
import { parseFixture } from './fixtures';
import { kindOf, segmentCount, TRAVEL, type Toolpath } from './toolpath';

const point = (path: Toolpath, at: number): [number, number, number] => [
  path.points[at * 3] ?? NaN,
  path.points[at * 3 + 1] ?? NaN,
  path.points[at * 3 + 2] ?? NaN,
];

const lengthOf = (path: Toolpath, segment: number): number => {
  const [x0, y0, z0] = point(path, segment);
  const [x1, y1, z1] = point(path, segment + 1);
  return Math.hypot(x1 - x0, y1 - y0, z1 - z0);
};

/** The filament the extrusions push, from their rate and their length. */
const filamentOf = (path: Toolpath): number => {
  let total = 0;
  for (let at = 0; at < segmentCount(path); at += 1)
    total += (path.filamentPerMM[at] ?? 0) * lengthOf(path, at);
  return total;
};

const kindsIn = (path: Toolpath): Set<number> => new Set(path.kinds);

const parse = (text: string): Toolpath => {
  const parser = new GcodeParser();
  parser.write(text);
  return parser.end();
};

describe('the G-code reader', () => {
  it('reads the layers, the features and the summary of a sliced file', async () => {
    const path = await parseFixture('cube.gcode');

    expect(Array.from(path.layerZ, (z) => Number(z.toFixed(3)))).toEqual([
      0.2, 0.4, 0.6, 0.8, 1, 1.2, 1.4, 1.6, 1.8, 2,
    ]);
    expect(path.layerStarts).toHaveLength(11);
    expect(path.layerStarts[0]).toBe(0);
    expect(path.layerStarts[10]).toBe(segmentCount(path));
    expect(kindsIn(path)).toEqual(
      new Set([
        TRAVEL,
        kindOf('perimeter'),
        kindOf('externalPerimeter'),
        kindOf('internalInfill'),
        kindOf('solidInfill'),
        kindOf('topSolidInfill'),
        kindOf('bridgeInfill'),
        kindOf('custom'),
      ]),
    );
    expect(filamentOf(path)).toBeCloseTo(90.46, 2);
    expect(path.summary).toEqual({
      estimatedSeconds: 100,
      filamentGrams: 0.27,
      filamentMM: 90.46,
      cost: 0.01,
      filamentDiameterMM: 1.75,
      colours: ['#FF8000'],
    });
  });

  it('counts every retraction, wipes included, and every push back', async () => {
    const path = await parseFixture('cube.gcode');
    expect(path.retractions).toHaveLength(39);
    expect(path.unretractions).toHaveLength(38);
    // A retraction marks the point the nozzle stood at, which exists.
    for (const at of path.retractions)
      expect(at).toBeLessThanOrEqual(segmentCount(path));
  });

  it('keeps every move of the first layer, the purge line among them, in it', async () => {
    const path = await parseFixture('cube.gcode');
    const first = path.layerStarts[1] ?? 0;
    const custom = kindOf('custom');
    let purge = 0;
    for (let at = 0; at < first; at += 1)
      if (path.kinds[at] === custom) purge += 1;
    expect(purge).toBeGreaterThan(0);
    // The purge line carries no ;WIDTH: or ;HEIGHT:, so its width is the
    // one that holds the filament it pushes at a layer of 0.2 mm.
    for (let at = 0; at < first; at += 1) {
      if (path.kinds[at] !== custom) continue;
      const width = path.widths[at] ?? 0;
      const area = Math.PI * 0.875 ** 2;
      const expected = ((path.filamentPerMM[at] ?? 0) * area) / 0.2;
      expect(path.heights[at]).toBeCloseTo(0.2, 6);
      expect(width).toBeCloseTo(Math.min(2, Math.max(0.1, expected)), 5);
    }
    for (let at = first; at < segmentCount(path); at += 1)
      expect(point(path, at + 1)[2]).toBeGreaterThan(0.15);
  });

  it('cuts arcs into pieces that lie on their circle and share the filament', async () => {
    const path = await parseFixture('cube.gcode');
    // 25 G2 and G3 lines become more segments than lines, and the filament
    // still adds up to the slicer's own figure (checked above).
    const hand = parse(
      [
        'M83',
        ';TYPE:Perimeter',
        ';WIDTH:0.45',
        ';HEIGHT:0.2',
        'G1 X10 Y0 Z0.2 F600',
        'G3 X0 Y10 I-10 J0 E1.5',
      ].join('\n'),
    );
    const pieces = segmentCount(hand) - 1;
    expect(pieces).toBeGreaterThan(8);
    for (let at = 1; at <= pieces + 1; at += 1) {
      const [x, y] = point(hand, at);
      expect(Math.hypot(x, y)).toBeCloseTo(10, 4);
    }
    // Counter-clockwise from (10, 0) to (0, 10): the first piece goes up.
    expect(point(hand, 2)[1]).toBeGreaterThan(0);
    expect(filamentOf(hand)).toBeCloseTo(1.5, 6);
    expect(segmentCount(path)).toBeGreaterThan(0);
  });

  it('reads absolute extrusion with G92 resets, and the skirt', async () => {
    const path = await parseFixture('cube-absolute-e.gcode');
    expect(filamentOf(path)).toBeCloseTo(94.48, 2);
    expect(kindsIn(path)).toContain(kindOf('skirt'));
    expect(path.retractions).toHaveLength(40);
    expect(path.unretractions).toHaveLength(39);
    expect(path.layerZ).toHaveLength(10);
  });

  it('reads the same toolpath from binary G-code as from text', async () => {
    const text = await parseFixture('cube.gcode');
    const binary = await parseFixture('cube.bgcode');
    expect(segmentCount(binary)).toBe(segmentCount(text));
    expect(binary.points).toEqual(text.points);
    expect(binary.kinds).toEqual(text.kinds);
    expect(binary.widths).toEqual(text.widths);
    expect(binary.layerStarts).toEqual(text.layerStarts);
    expect(binary.layerZ).toEqual(text.layerZ);
    expect(binary.summary).toEqual(text.summary);
  });

  it('reads support material from binary G-code in pieces of any size', async () => {
    const small = await parseFixture('tee-supports.bgcode', 777);
    const large = await parseFixture('tee-supports.bgcode', 1 << 20);
    expect(small.points).toEqual(large.points);
    expect(kindsIn(small)).toContain(kindOf('supportMaterial'));
    expect(kindsIn(small)).toContain(kindOf('supportMaterialInterface'));
    expect(kindsIn(small)).toContain(kindOf('overhangPerimeter'));
    expect(small.layerZ.length).toBeGreaterThan(100);
  });

  it('finds a line that ends in the next piece of text', async () => {
    const whole = await parseFixture('cube.gcode', 1 << 20);
    const cut = await parseFixture('cube.gcode', 7);
    expect(cut.points).toEqual(whole.points);
    expect(cut.speeds).toEqual(whole.speeds);
    expect(cut.summary).toEqual(whole.summary);
  });

  it('reads relative moves, firmware retraction, a tool change and an arc by radius', async () => {
    const path = await parseFixture('hand-written.gcode');
    // No ;LAYER_CHANGE: a rise in height starts a layer.
    expect(Array.from(path.layerZ, (z) => Number(z.toFixed(3)))).toEqual([
      0.2, 0.4,
    ]);
    expect(path.toolCount).toBe(2);
    expect(path.retractions).toHaveLength(1);
    expect(path.unretractions).toHaveLength(1);
    expect(kindsIn(path)).toEqual(
      new Set([
        TRAVEL,
        kindOf('wipeTower'),
        kindOf('gapFill'),
        kindOf('ironing'),
      ]),
    );

    const ironing = kindOf('ironing');
    const ironed = [...path.kinds.keys()].filter(
      (at) => path.kinds[at] === ironing,
    );
    expect(ironed).toHaveLength(2);
    // G91 moves by 5 mm from where the arc ended, at (40, 30).
    const [last] = ironed.slice(-1);
    expect(point(path, (last ?? 0) + 1)).toEqual([
      45,
      35,
      expect.closeTo(0.4, 5),
    ]);
    expect(path.tools[last ?? 0]).toBe(1);
    expect(path.temperatures[last ?? 0]).toBe(240);
    expect(path.temperatures[0]).toBe(215);
    expect(path.fans[0]).toBe(128);
    expect(path.fans[segmentCount(path) - 1]).toBe(0);
    expect(path.speeds[ironed[0] ?? 0]).toBe(20);

    // The arc from (30, 20) to (40, 30) with R10 turns clockwise about (40, 20).
    const gap = kindOf('gapFill');
    const arc = [...path.kinds.keys()].filter((at) => path.kinds[at] === gap);
    expect(arc.length).toBeGreaterThan(2);
    for (const at of arc.slice(1)) {
      const [x, y] = point(path, at + 1);
      expect(Math.hypot(x - 40, y - 20)).toBeCloseTo(10, 4);
    }
    expect(path.widths[arc[0] ?? 0]).toBeCloseTo(0.5, 6);
  });

  it('marks a seam where an outer wall starts after another move', async () => {
    const path = await parseFixture('cube.gcode');
    const outer = kindOf('externalPerimeter');
    expect(path.seams.length).toBeGreaterThanOrEqual(10);
    for (const at of path.seams) {
      expect(path.kinds[at]).toBe(outer);
      expect(path.kinds[at - 1]).not.toBe(outer);
    }
  });

  it('adds up the time of each feature at its feed rate', async () => {
    const path = await parseFixture('cube.gcode');
    const total = path.kindSeconds.reduce((sum, value) => sum + value, 0);
    // Acceleration is not modelled, so the figure is below the slicer's.
    expect(total).toBeGreaterThan(30);
    expect(total).toBeLessThan(100);
    expect(path.kindSeconds[kindOf('perimeter')]).toBeGreaterThan(0);
    expect(path.kindSeconds[kindOf('ironing')]).toBe(0);
  });

  it('reads PrusaSlicer durations', () => {
    expect(durationOf('1d 2h 3m 4s')).toBe(93_784);
    expect(durationOf('1m 40s')).toBe(100);
    expect(durationOf('soon')).toBeUndefined();
  });

  it('reads an empty file as one empty layer', () => {
    const path = parse('');
    expect(segmentCount(path)).toBe(0);
    expect(path.layerZ).toHaveLength(1);
    expect(Array.from(path.layerStarts)).toEqual([0, 0]);
  });

  it('gives a profile with no price no cost', () => {
    const path = parse('; filament_cost = 0\n; total filament cost = 0.00\n');
    expect(path.summary.cost).toBeUndefined();
  });

  it('draws a move after G92 where the nozzle really goes', () => {
    const path = parse(
      ['M83', ';TYPE:Perimeter', 'G1 X100 F600', 'G92 X0', 'G1 X10 E1'].join(
        '\n',
      ),
    );
    // 100 to 110 on the machine: G92 X0 named 100 as 0, and X10 is 10 past it.
    expect(point(path, 1)[0]).toBe(100);
    expect(point(path, 2)[0]).toBe(110);
    expect(filamentOf(path)).toBeCloseTo(1, 6);
  });

  it('keeps the G92 shift for relative moves and drops it at home', () => {
    const path = parse(
      [
        'G1 X50 Y20 F600',
        'G92 X0 Y0',
        'G91',
        'G1 X5',
        'G90',
        'G1 Y5',
        'G28 X',
        'G1 X1',
      ].join('\n'),
    );
    expect(point(path, 2).slice(0, 2)).toEqual([55, 20]);
    expect(point(path, 3).slice(0, 2)).toEqual([55, 25]);
    // G28 X puts X at 0 and drops its shift; Y keeps its own.
    expect(point(path, 4).slice(0, 2)).toEqual([1, 25]);
  });

  it('reads G20 coordinates, arcs and feed rates in inches', () => {
    const path = parse(
      [
        'G20',
        'M83',
        ';TYPE:Perimeter',
        'G1 X1 F60',
        'G2 X2 Y0 I0.5 J0 E0.1',
        'G21',
        'G1 X60 F600',
      ].join('\n'),
    );
    expect(point(path, 1)[0]).toBeCloseTo(25.4, 4);
    // 60 inches a minute is 25.4 mm a second.
    expect(path.speeds[0]).toBeCloseTo(25.4, 4);
    const arcEnd = segmentCount(path) - 1;
    expect(point(path, arcEnd)[0]).toBeCloseTo(50.8, 4);
    for (let at = 2; at < arcEnd; at += 1) {
      const [x, y] = point(path, at);
      // The centre is 0.5 in past the start, and the radius 0.5 in.
      expect(Math.hypot(x - 38.1, y)).toBeCloseTo(12.7, 3);
    }
    expect(filamentOf(path)).toBeCloseTo(2.54, 4);
    expect(point(path, arcEnd + 1)[0]).toBe(60);
    expect(path.speeds[arcEnd]).toBe(10);
  });
});
