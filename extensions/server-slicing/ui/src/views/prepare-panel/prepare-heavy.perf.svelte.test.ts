// The plate with a model of two million triangles, and with 24 parts, driven
// as a person drives it. Every pointer move over the plate asks which
// triangle is under it; a stroke of the brush asks for each step; a slice
// writes every triangle into the project. Each must leave the page
// answering. The budgets hold on a CI runner with software WebGL, which is
// why frame times are not among them: the 3D view draws on the GPU.
import { describe, expect, it, vi } from 'vitest';
import { page } from 'vitest/browser';
import { render } from 'vitest-browser-svelte';

import { t } from '../../test/fakes';
import { OwnPresetServer } from '../../test/presets';
import type { Job } from '../../api';
import type { PrepareApi } from './prepare-api';
import {
  charlie,
  henry,
  memory,
  placedJob,
  testPrepare,
  xl,
} from './prepare-fixtures';
import PreparePanel from './prepare-panel.svelte';

/** The slowest a pointer move over the plate may answer, in ms, at the median. */
const HOVER_MS = 5;
/** The slowest a step of a brush stroke may answer, in ms, at the median. */
const STROKE_STEP_MS = 10;
/**
 * How often, at the least, a timer of 10 ms runs while a slice writes the
 * project: once in every 100 ms on average. Test files share one page here,
 * so the longest single stall depends on what else runs; how often the
 * writer lets a timer through does not. Writing in one task let a few
 * through in three seconds.
 */
const TICK_EVERY_MS = 100;

/** A binary STL of a UV sphere of about `triangles` triangles. */
const sphere = (triangles: number, radius: number, name: string): File => {
  const segments = Math.round(Math.sqrt(triangles / 2));
  const count = segments * segments * 2;
  const view = new DataView(new ArrayBuffer(84 + count * 50));
  view.setUint32(80, count, true);
  const at = (i: number, j: number): number[] => {
    const theta = (i / segments) * Math.PI;
    const phi = (j / segments) * Math.PI * 2;
    return [
      radius * Math.sin(theta) * Math.cos(phi),
      radius * Math.sin(theta) * Math.sin(phi),
      radius + radius * Math.cos(theta),
    ];
  };
  let offset = 84;
  const put = (...corners: number[][]): void => {
    offset += 12;
    for (const value of corners.flat()) {
      view.setFloat32(offset, value, true);
      offset += 4;
    }
    offset += 2;
  };
  for (let i = 0; i < segments; i += 1)
    for (let j = 0; j < segments; j += 1) {
      put(at(i, j), at(i + 1, j), at(i + 1, j + 1));
      put(at(i, j), at(i + 1, j + 1), at(i, j + 1));
    }
  return new File([view.buffer], name);
};

const canvas = (): HTMLCanvasElement => {
  const found = page.getByLabelText('3D build plate view').element();
  if (!(found instanceof HTMLCanvasElement)) throw new Error('no canvas');
  return found;
};

/** A pointer event at a place given as fractions of the canvas. */
const pointer = (type: string, x: number, y: number, buttons = 0): void => {
  const box = canvas().getBoundingClientRect();
  canvas().dispatchEvent(
    new PointerEvent(type, {
      clientX: box.left + x * box.width,
      clientY: box.top + y * box.height,
      bubbles: true,
      isPrimary: true,
      pointerId: 1,
      buttons,
    }),
  );
  if (type === 'pointerup')
    canvas().dispatchEvent(
      new PointerEvent('lostpointercapture', { bubbles: true, pointerId: 1 }),
    );
};

/** A place over a part, found the way a person finds one: by hovering. */
const overPart = (want: string): { x: number; y: number } => {
  for (let ring = 0; ring <= 0.4; ring += 0.01)
    for (let turn = 0; turn < 8; turn += 1) {
      const x = 0.5 + ring * Math.cos((turn * Math.PI) / 4);
      const y = 0.5 + ring * Math.sin((turn * Math.PI) / 4);
      pointer('pointermove', x, y);
      if (canvas().dataset.hover === want) return { x, y };
    }
  throw new Error(`the pointer found no part to ${want}`);
};

const median = (values: number[]): number =>
  [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)] ?? 0;

const timed = (act: () => void): number => {
  const start = performance.now();
  act();
  return performance.now() - start;
};

const open = async (file: File, more: Partial<PrepareApi> = {}) => {
  const api = {
    ...testPrepare,
    ownPresets: new OwnPresetServer(),
    read: vi.fn(() => Promise.resolve(file)),
    ...more,
  } satisfies PrepareApi;
  await page.viewport(1440, 900);
  const shown = await render(PreparePanel, {
    props: {
      api,
      hasSlicer: true,
      devices: [henry, charlie, xl],
      remember: memory(),
      source: `local:parts/${file.name}`,
      t,
    },
  });
  await expect
    .element(page.getByTestId('plate-status'), { timeout: 60_000 })
    .toMatchTextContent('1 part');
  return shown;
};

describe('a plate of two million triangles', () => {
  it(
    'answers the pointer, the brush and a slice without holding the page',
    {
      timeout: 240_000,
    },
    async () => {
      let submitted = false;
      const shown = await open(sphere(2_000_000, 60, 'dense.stl'), {
        submit: vi.fn(() => {
          submitted = true;
          return Promise.resolve(placedJob);
        }),
        job: () => new Promise<Job>(() => undefined),
      });

      // Hovering over the part: each move finds the triangle under it.
      const on = overPart('move');
      const hovers = Array.from({ length: 30 }, (_, k) =>
        timed(() => {
          pointer('pointermove', on.x + (k % 6) * 0.002, on.y);
        }),
      );
      expect(median(hovers)).toBeLessThan(HOVER_MS);

      // A stroke of the brush, after the press that prepares the mesh.
      await page.getByRole('radio', { name: 'Paint' }).click();
      const brush = overPart('paint');
      pointer('pointerdown', brush.x, brush.y, 1);
      const steps = Array.from({ length: 20 }, (_, k) =>
        timed(() => {
          pointer('pointermove', brush.x + k * 0.002, brush.y, 1);
        }),
      );
      pointer('pointerup', brush.x + 0.04, brush.y);
      expect(median(steps)).toBeLessThan(STROKE_STEP_MS);
      await page.getByRole('radio', { name: 'Move' }).click();

      // Slice only writes every triangle into the project. A timer keeps
      // running while it does.
      let ticks = 0;
      const timer = setInterval(() => {
        ticks += 1;
      }, 10);
      await page
        .getByRole('button', { name: 'More ways to finish the plate' })
        .click();
      const pressed = performance.now();
      await page.getByRole('menuitem', { name: 'Slice only' }).click();
      await expect.poll(() => submitted, { timeout: 120_000 }).toBe(true);
      const took = performance.now() - pressed;
      clearInterval(timer);
      expect(ticks).toBeGreaterThan(took / TICK_EVERY_MS);

      await shown.unmount();
    },
  );
});

describe('a plate of 24 parts', () => {
  it(
    'arranges them, and answers the pointer over them',
    {
      timeout: 120_000,
    },
    async () => {
      const shown = await open(sphere(50_000, 8, 'first.stl'));
      const files = new DataTransfer();
      for (let k = 0; k < 23; k += 1)
        files.items.add(sphere(50_000, 8, `part-${String(k)}.stl`));
      canvas().dispatchEvent(
        new DragEvent('drop', { bubbles: true, dataTransfer: files }),
      );
      await expect
        .element(page.getByTestId('plate-status'), { timeout: 60_000 })
        .toMatchTextContent('24 parts');

      const started = performance.now();
      await page.getByRole('button', { name: 'Arrange' }).click();
      await page.getByRole('menuitem', { name: 'Arrange all parts' }).click();
      await expect
        .element(page.getByText('Arranged 24 parts'), { timeout: 30_000 })
        .toBeVisible();
      expect(performance.now() - started).toBeLessThan(5000);

      const on = overPart('move');
      const hovers = Array.from({ length: 30 }, (_, k) =>
        timed(() => {
          pointer('pointermove', on.x + (k % 6) * 0.002, on.y);
        }),
      );
      expect(median(hovers)).toBeLessThan(HOVER_MS);
      await shown.unmount();
    },
  );
});
