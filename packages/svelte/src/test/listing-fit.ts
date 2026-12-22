import { expect } from 'vitest';
import { page } from 'vitest/browser';

/**
 * Windows from a large phone to a small laptop. A list of files can be under
 * its upload card in the narrower ones and beside it in the wider ones, so the
 * width of its pane goes up, falls back and goes up again. A list alone on its
 * page only gets wider.
 */
const WINDOWS = [420, 470, 520, 580, 620, 680, 720, 1040, 1160, 1280];

/** The narrowest a long name may get: room for some twelve letters on a line. */
const NAME_FLOOR = 105;

/** The list's table fits its pane in each window, and the long name is legible. */
export const expectListingFits = async (
  container: Element,
  longName: string,
): Promise<void> => {
  for (const width of WINDOWS) {
    await page.viewport(width, 900);

    const scroller = container.querySelector('table')!.parentElement!;
    expect
      .soft(scroller.scrollWidth, `the table in a window of ${String(width)}`)
      .toBeLessThanOrEqual(scroller.clientWidth);

    const name = [
      ...container.querySelectorAll('tbody [data-slot="clipped-name"]'),
    ].find((each) => each.textContent === longName)!;
    expect
      .soft(
        name.getBoundingClientRect().width,
        `the name in a window of ${String(width)}`,
      )
      .toBeGreaterThanOrEqual(NAME_FLOOR);
  }
};
