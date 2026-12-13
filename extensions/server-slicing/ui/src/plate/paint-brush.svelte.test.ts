import { describe, expect, it } from 'vitest';

import { PAINT_STATES } from './paint-codec';
import { BRUSH_RADIUS, FILL_ANGLE, PaintBrush } from './paint-brush.svelte';

describe('the brush of the paint tools', () => {
  it('starts as PrusaSlicer does: a circle of 2 mm that enforces support', () => {
    const brush = new PaintBrush();
    expect([brush.tool, brush.cursor, brush.action]).toEqual([
      'supports',
      'circle',
      'enforce',
    ]);
    expect(brush.state).toBe(PAINT_STATES.enforce);
    expect([brush.radius, brush.angle, brush.overhangs]).toEqual([
      2,
      30,
      false,
    ]);
  });

  it('paints the state of its action', () => {
    const brush = new PaintBrush();
    brush.action = 'block';
    expect(brush.state).toBe(PAINT_STATES.block);
    brush.action = 'erase';
    expect(brush.state).toBe(PAINT_STATES.none);
  });

  it('keeps its size and angle within PrusaSlicer bounds', () => {
    const brush = new PaintBrush();
    for (const refused of [BRUSH_RADIUS.min - 0.1, BRUSH_RADIUS.max + 1, NaN])
      brush.radius = refused;
    expect(brush.radius).toBe(2);
    brush.radius = BRUSH_RADIUS.max;
    expect(brush.radius).toBe(BRUSH_RADIUS.max);
    for (const refused of [FILL_ANGLE.min - 1, FILL_ANGLE.max + 1, Infinity])
      brush.angle = refused;
    expect(brush.angle).toBe(30);
  });

  it('has no smart fill for the seam, as PrusaSlicer has none', () => {
    const brush = new PaintBrush();
    brush.cursor = 'fill';
    expect(brush.cursor).toBe('fill');
    brush.tool = 'seam';
    expect(brush.cursor).toBe('circle');
    brush.cursor = 'fill';
    expect(brush.cursor).toBe('circle');
    brush.cursor = 'sphere';
    expect(brush.cursor).toBe('sphere');
  });
});
