// The Measure tool and Arrange by outline on the build plate, driven as a
// person drives them: two presses on the model in the 3D view, and the
// Arrange menu with parts allowed to turn.
import { page, userEvent } from 'vitest/browser';
import { describe, expect, it } from 'vitest';
import { render } from 'vitest-browser-svelte';

import { t } from '../../test/fakes';
import { OwnPresetServer } from '../../test/presets';
import type { PrepareApi } from './prepare-api';
import { charlie, henry, memory, testPrepare, xl } from './prepare-fixtures';
import PreparePanel from './prepare-panel.svelte';

const view = () => page.getByLabelText('3D build plate view');
const canvas = () => view().element() as HTMLCanvasElement;

const open = async () => {
  await page.viewport(1440, 900);
  await render(PreparePanel, {
    props: {
      api: { ...testPrepare, ownPresets: new OwnPresetServer() } as PrepareApi,
      hasSlicer: true,
      devices: [henry, charlie, xl],
      remember: memory(),
      source: 'local:parts/bracket.stl',
      t,
    },
  });
  await expect
    .element(page.getByTestId('plate-status'))
    .toMatchTextContent('1 part');
};

/**
 * Places on the canvas over the model where a press makes a pick of `kind`,
 * or of any kind.
 */
const overModel = (kind?: string): { x: number; y: number }[] => {
  const element = canvas();
  const box = element.getBoundingClientRect();
  const found: { x: number; y: number }[] = [];
  for (let row = 0.2; row <= 0.8; row += 0.01)
    for (let column = 0.2; column <= 0.8; column += 0.01) {
      const place = { x: box.width * column, y: box.height * row };
      element.dispatchEvent(
        new PointerEvent('pointermove', {
          clientX: box.left + place.x,
          clientY: box.top + place.y,
          bubbles: true,
          isPrimary: true,
        }),
      );
      if (
        element.dataset.hover === 'measure' &&
        (kind === undefined || element.dataset.pick === kind)
      )
        found.push(place);
    }
  return found;
};

describe('the Measure tool and Arrange on the plate', () => {
  it('measures between two presses on the model', async () => {
    await open();
    await page.getByRole('radio', { name: 'Measure' }).click();
    await expect.element(page.getByTestId('measure-panel')).toBeVisible();
    // The model is small in the view, so most presses snap to a corner or
    // an edge; any two picks far apart will do.
    const places = overModel();
    const first = places[0];
    const last = places.at(-1);
    if (!first || !last) throw new Error('the pointer found no model');
    await view().click({ position: first });
    await expect.element(page.getByText(/^1\. /u)).toBeVisible();
    await view().click({ position: last });
    await expect.element(page.getByText(/^2\. /u)).toBeVisible();
    await expect.element(page.getByTestId('measure-distance')).toBeVisible();
    // Picks change nothing on the plate: one Undo removes the model.
    await userEvent.keyboard('{Control>}z{/Control}');
    await expect
      .element(page.getByTestId('plate-status'))
      .toMatchTextContent('0 parts');
  });

  it('snaps a press near a corner to the corner', async () => {
    await open();
    await page.getByRole('radio', { name: 'Measure' }).click();
    const [place] = overModel('point');
    if (!place) throw new Error('the pointer found no corner');
    await view().click({ position: place });
    await expect.element(page.getByText('1. Corner')).toBeVisible();
  });

  it('arranges with parts allowed to turn from the menu', async () => {
    await open();
    await page.getByRole('button', { name: 'Arrange' }).click();
    const turn = page.getByRole('menuitemcheckbox', {
      name: 'Turn parts to fit',
    });
    await turn.click();
    await expect.element(turn).toHaveAttribute('aria-checked', 'true');
    await page.getByRole('menuitem', { name: 'Arrange all parts' }).click();
    await expect.element(page.getByText('Arranged 1 part')).toBeVisible();
  });
});
