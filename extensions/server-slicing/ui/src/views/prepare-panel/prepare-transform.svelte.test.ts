// The transform tools on the build plate, driven as a person drives them: a
// drag of the move arrow and of a rotation ring in the 3D view, a typed
// place, then Undo and Redo from the keyboard and from the toolbar.
import { page, userEvent } from 'vitest/browser';
import { describe, expect, it, vi } from 'vitest';
import { render } from 'vitest-browser-svelte';

import { t } from '../../test/fakes';
import { mouseDrag } from '../../test/real-input';
import { OwnPresetServer } from '../../test/presets';
import type { PrepareApi } from './prepare-api';
import { charlie, henry, memory, testPrepare, xl } from './prepare-fixtures';
import PreparePanel from './prepare-panel.svelte';

const api = (): PrepareApi => ({
  ...testPrepare,
  ownPresets: new OwnPresetServer(),
  save: vi.fn(testPrepare.save),
  submit: vi.fn(testPrepare.submit),
});

const canvas = () =>
  page.getByLabelText('3D build plate view').element() as HTMLCanvasElement;

/**
 * A place on the canvas over one handle: the view marks the canvas with
 * `data-hover` and the handle's axis while the pointer is over it. The
 * places are tried on a grid, from the middle out.
 */
const overHandle = (axis: string): { x: number; y: number } => {
  const view = canvas();
  const box = view.getBoundingClientRect();
  const places: { x: number; y: number }[] = [];
  for (let row = 0.05; row <= 0.95; row += 0.01)
    for (let column = 0.05; column <= 0.95; column += 0.01)
      places.push({ x: box.width * column, y: box.height * row });
  places.sort(
    (a, b) =>
      Math.hypot(a.x - box.width / 2, a.y - box.height / 2) -
      Math.hypot(b.x - box.width / 2, b.y - box.height / 2),
  );
  for (const place of places) {
    view.dispatchEvent(
      new PointerEvent('pointermove', {
        clientX: box.left + place.x,
        clientY: box.top + place.y,
        bubbles: true,
        isPrimary: true,
      }),
    );
    if (view.dataset.hover === 'gizmo' && view.dataset.axis === axis)
      return place;
  }
  throw new Error(`the pointer found no ${axis} handle on the canvas`);
};

const field = (label: string) => page.getByLabelText(label);

const valueOf = (label: string): number =>
  Number((field(label).element() as HTMLInputElement).value);

const open = async (): Promise<void> => {
  await page.viewport(1440, 900);
  await render(PreparePanel, {
    props: {
      api: api(),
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
  await expect.element(page.getByTestId('transform-panel')).toBeVisible();
};

describe('the transform tools on the plate', () => {
  it('moves the part with the X arrow, snapped to the millimetre, and Undo and Redo walk it back and forth', async () => {
    await open();
    const startX = valueOf('Position X (mm)');
    const startY = valueOf('Position Y (mm)');
    const from = overHandle('X');
    await userEvent.dragAndDrop(
      page.getByLabelText('3D build plate view'),
      page.getByLabelText('3D build plate view'),
      { sourcePosition: from, targetPosition: { x: from.x + 80, y: from.y } },
    );
    await expect
      .poll(() => valueOf('Position X (mm)'))
      .toBeGreaterThan(startX + 5);
    const movedX = valueOf('Position X (mm)');
    // The arrow moves along X alone, and the middle snaps to whole mm.
    expect(valueOf('Position Y (mm)')).toBe(startY);
    expect(Number.isInteger(movedX)).toBe(true);

    await userEvent.keyboard('{Control>}z{/Control}');
    await expect.poll(() => valueOf('Position X (mm)')).toBe(startX);
    await userEvent.keyboard('{Control>}{Shift>}z{/Shift}{/Control}');
    await expect.poll(() => valueOf('Position X (mm)')).toBe(movedX);
    await userEvent.keyboard('{Control>}z{/Control}');
    await userEvent.keyboard('{Control>}y{/Control}');
    await expect.poll(() => valueOf('Position X (mm)')).toBe(movedX);

    const redo = page.getByRole('button', { name: 'Redo' });
    await expect.element(redo).toBeDisabled();
    await page.getByRole('button', { name: 'Undo' }).click();
    await expect.element(redo).toBeEnabled();
    await redo.click();
    await expect.poll(() => valueOf('Position X (mm)')).toBe(movedX);
  });

  it('turns the part with a ring of the Rotate tool and keeps it on the bed', async () => {
    await open();
    await page.getByRole('radio', { name: 'Rotate' }).click();
    const from = overHandle('X');
    await userEvent.dragAndDrop(
      page.getByLabelText('3D build plate view'),
      page.getByLabelText('3D build plate view'),
      { sourcePosition: from, targetPosition: { x: from.x, y: from.y - 90 } },
    );
    // A turn about X stands the part on the bed again.
    await page.getByRole('radio', { name: 'Move' }).click();
    await expect.element(field('Height above the bed (mm)')).toHaveValue(0);
    await expect
      .element(page.getByRole('button', { name: 'Undo' }))
      .toBeEnabled();
  });

  it('scales the part along one axis with a handle of the Scale tool', async () => {
    await open();
    await page.getByRole('radio', { name: 'Scale', exact: true }).click();
    const from = overHandle('X');
    const view = canvas().getBoundingClientRect();
    // Away from the middle of the view, where the handles stand.
    const out = from.x > view.width / 2 ? 50 : -50;
    await userEvent.dragAndDrop(
      page.getByLabelText('3D build plate view'),
      page.getByLabelText('3D build plate view'),
      { sourcePosition: from, targetPosition: { x: from.x + out, y: from.y } },
    );
    await expect.poll(() => valueOf('Scale X (%)')).toBeGreaterThan(100);
    // The other axes keep their scale, and the handle snaps to steps of 5 %.
    expect(valueOf('Scale Y (%)')).toBe(100);
    expect(valueOf('Scale Z (%)')).toBe(100);
    expect(valueOf('Scale X (%)') % 5).toBe(0);
  });

  it('places the part where it is typed, as one step of Undo', async () => {
    await open();
    await field('Position X (mm)').fill('80');
    await userEvent.keyboard('{Enter}');
    await expect.element(field('Position X (mm)')).toHaveValue(80);
    await page.getByLabelText('3D build plate view').click({
      position: { x: 5, y: 5 },
    });
    // With nothing selected the panel goes.
    await expect
      .element(page.getByTestId('transform-panel'))
      .not.toBeInTheDocument();
    await userEvent.keyboard('{Control>}z{/Control}');
    await expect
      .element(page.getByRole('button', { name: 'Redo' }))
      .toBeEnabled();
  });
});

describe('a real press on a part that is not selected', () => {
  it('drags the part, and the move handles that appear under it do not take the press', async () => {
    await open();
    const view = canvas();
    const box = view.getBoundingClientRect();
    const middle = { x: box.left + box.width / 2, y: box.top + box.height / 2 };
    const startX = valueOf('Position X (mm)');
    // A press on the empty bed clears the selection, and the handles go.
    await mouseDrag(
      { x: box.left + box.width * 0.1, y: box.top + box.height * 0.9 },
      { x: box.left + box.width * 0.1, y: box.top + box.height * 0.9 },
      1,
    );
    await expect
      .element(page.getByTestId('transform-panel'))
      .not.toBeInTheDocument();
    await mouseDrag(middle, { x: middle.x + 80, y: middle.y });
    await expect
      .poll(() => valueOf('Position X (mm)'))
      .toBeGreaterThan(startX + 5);
  });
});
