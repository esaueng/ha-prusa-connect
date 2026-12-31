import { describe, expect, it } from 'vitest';

import { dashboardForFleet } from './dashboard';
import { rowsOf } from './dashboard-layout';

const printers = (count: number): string[] =>
  Array.from({ length: count }, (_, index) => `p${String(index + 1)}`);

const watched = (printer: string): string => `${printer}-cam`;
const unwatched = (): undefined => undefined;

const typesOf = (draft: ReturnType<typeof dashboardForFleet>): string[] =>
  draft.cards.map((card) => card.type);

describe('dashboardForFleet', () => {
  it('puts the cameras of a farm under every other card, as wide as the page', () => {
    const plain = dashboardForFleet(printers(3), unwatched, 'Overview');
    const draft = dashboardForFleet(printers(3), watched, 'Overview');

    expect(draft.cards.slice(0, -1)).toEqual(plain.cards);
    expect(draft.cards.at(-1)).toMatchObject({
      type: 'core/cameras',
      x: 0,
      y: rowsOf(plain.cards),
      w: draft.columns,
    });
    const ids = draft.cards.map((card) => card.id);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it('draws no camera wall for a farm without a camera', () => {
    expect(
      typesOf(dashboardForFleet(printers(3), unwatched, 'Overview')),
    ).not.toContain('core/cameras');
  });

  it('gives the wall a second row of pictures past four cameras', () => {
    const heightFor = (count: number): number | undefined =>
      dashboardForFleet(printers(count), watched, 'Overview').cards.at(-1)?.h;

    expect(heightFor(4)).toBe(heightFor(2));
    expect(heightFor(5)).toBeGreaterThan(heightFor(4) ?? 0);
  });

  it('counts only the printers that have a camera', () => {
    const one = (printer: string): string | undefined =>
      printer === 'p6' ? 'cam' : undefined;

    expect(
      dashboardForFleet(printers(6), one, 'Overview').cards.at(-1)?.h,
    ).toBe(dashboardForFleet(printers(2), watched, 'Overview').cards.at(-1)?.h);
  });

  it('gives one printer its own camera and no wall', () => {
    const draft = dashboardForFleet(['p1'], watched, 'Overview');

    expect(typesOf(draft)).not.toContain('core/cameras');
    expect(
      draft.cards.find((card) => card.type === 'core/camera')?.config,
    ).toEqual({ camera: 'p1-cam' });
  });
});
