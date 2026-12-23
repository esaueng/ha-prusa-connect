import { expect, onTestFinished } from 'vitest';
import { page } from 'vitest/browser';

/** Windows from a small phone, less the margins of the app, to a laptop. */
const WINDOWS = [280, 320, 360, 390, 430, 480, 560, 620, 700, 820, 960, 1200];

/** The usual size of text, and text enlarged by half. */
const TEXT = ['', '150%'];

/**
 * No table in the container is wider than its pane in any of the windows, with
 * enlarged text too, and no cell runs over the row under it. A pane inside a box that scrolls by itself grows with its
 * table, so that box is measured too.
 */
export const expectTablesFit = async (container: Element): Promise<void> => {
  const root = document.documentElement;
  onTestFinished(() => {
    root.style.fontSize = '';
  });

  for (const size of TEXT) {
    root.style.fontSize = size;
    for (const width of WINDOWS) {
      await page.viewport(width, 900);

      const tables = [...container.querySelectorAll('table')];
      expect(tables.length).toBeGreaterThan(0);
      const boxes = tables.flatMap((table) => [
        table.parentElement!,
        ...container.querySelectorAll('[data-slot="scroll-area-viewport"]'),
      ]);
      for (const box of boxes)
        expect
          .soft(
            box.scrollWidth,
            `a table in a window of ${String(width)}, text ${size || '100%'}`,
          )
          .toBeLessThanOrEqual(box.clientWidth);
      const spilt = [...container.querySelectorAll('th, td')].filter(
        (cell) => cell.scrollHeight > cell.clientHeight,
      );
      expect
        .soft(
          spilt.map((cell) => cell.textContent.trim()),
          `cells that run over in a window of ${String(width)}, text ${size || '100%'}`,
        )
        .toEqual([]);
    }
  }
};

/**
 * The elements on screen with this text. A table keeps a fact in two places,
 * its own column and under the name of the row, and shows one of them.
 */
export const shown = (text: string | RegExp): Element[] =>
  page
    .getByText(text)
    .elements()
    .filter((element) => element.checkVisibility());
