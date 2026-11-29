// Cut, split and mirror on the build plate, driven as a person drives them:
// the Cut tool's panel and a drag of its plane in the 3D view, the split in
// the menu, the mirror in the transform panel, and the project the plate is
// sliced as.
import { BoxGeometry, Matrix4 } from 'three';
import { page, userEvent } from 'vitest/browser';
import { describe, expect, it, vi } from 'vitest';
import { render } from 'vitest-browser-svelte';

import { t } from '../../test/fakes';
import { OwnPresetServer } from '../../test/presets';
import { makeSTL } from './model';
import type { PrepareApi } from './prepare-api';
import { charlie, henry, memory, testPrepare, xl } from './prepare-fixtures';
import PreparePanel from './prepare-panel.svelte';
import { ThreeMFArchive } from './three-mf-archive';

const recording = (more: Partial<PrepareApi> = {}) => ({
  ...testPrepare,
  ownPresets: new OwnPresetServer(),
  ...more,
  save: vi.fn(testPrepare.save),
  submit: vi.fn(testPrepare.submit),
});

const status = () => page.getByTestId('plate-status');
const view = () => page.getByLabelText('3D build plate view');
const canvas = () => view().element() as HTMLCanvasElement;

const open = async (api = recording()) => {
  await page.viewport(1440, 900);
  await render(PreparePanel, {
    props: {
      api: api as PrepareApi,
      hasSlicer: true,
      devices: [henry, charlie, xl],
      remember: memory(),
      source: 'local:parts/bracket.stl',
      t,
    },
  });
  await expect.element(status()).toMatchTextContent('1 part');
  return api;
};

/** A place on the canvas over the cut plane, from the middle out. */
const overPlane = (): { x: number; y: number } => {
  const element = canvas();
  const box = element.getBoundingClientRect();
  const places: { x: number; y: number }[] = [];
  for (let row = 0.1; row <= 0.9; row += 0.02)
    for (let column = 0.1; column <= 0.9; column += 0.02)
      places.push({ x: box.width * column, y: box.height * row });
  places.sort(
    (a, b) =>
      Math.hypot(a.x - box.width / 2, a.y - box.height / 2) -
      Math.hypot(b.x - box.width / 2, b.y - box.height / 2),
  );
  for (const place of places) {
    element.dispatchEvent(
      new PointerEvent('pointermove', {
        clientX: box.left + place.x,
        clientY: box.top + place.y,
        bubbles: true,
        isPrimary: true,
      }),
    );
    if (element.dataset.hover === 'plane') return place;
  }
  throw new Error('the pointer found no cut plane on the canvas');
};

const modelOf = async (blob: Blob): Promise<string> => {
  const archive = new ThreeMFArchive(new Uint8Array(await blob.arrayBuffer()));
  return new TextDecoder().decode(await archive.read('3D/3dmodel.model'));
};

describe('cut, split and mirror on the plate', () => {
  it('cuts the part at the typed height into two, and Undo and Redo walk it back and forth', async () => {
    await open();
    await page.getByRole('radio', { name: 'Cut' }).click();
    const height = page.getByLabelText('Height over the bed (mm)');
    await expect.element(height).toBeVisible();
    await height.fill('7');
    await userEvent.keyboard('{Enter}');
    await page.getByRole('button', { name: 'Cut', exact: true }).click();
    await expect.element(status()).toMatchTextContent('2 parts');
    await expect.element(page.getByText('Cut into 2 parts')).toBeVisible();
    // The two pieces are selected, so the panel waits for one of them.
    await expect.element(page.getByTestId('cut-panel')).not.toBeInTheDocument();

    await userEvent.keyboard('{Control>}z{/Control}');
    await expect.element(status()).toMatchTextContent('1 part');
    await userEvent.keyboard('{Control>}y{/Control}');
    await expect.element(status()).toMatchTextContent('2 parts');
  });

  it('moves the cut plane with a drag in the view', async () => {
    await open();
    await page.getByRole('radio', { name: 'Cut' }).click();
    const height = page.getByLabelText('Height over the bed (mm)');
    await expect.element(height).toBeVisible();
    const before = Number((height.element() as HTMLInputElement).value);
    const from = overPlane();
    await userEvent.dragAndDrop(view(), view(), {
      sourcePosition: from,
      targetPosition: { x: from.x, y: from.y - 40 },
    });
    await expect
      .poll(() => Number((height.element() as HTMLInputElement).value))
      .toBeGreaterThan(before);
    // A drag of the plane changes nothing on the plate: the one step of Undo
    // is still the adding of the model.
    await userEvent.keyboard('{Control>}z{/Control}');
    await expect.element(status()).toMatchTextContent('0 parts');
  });

  it('splits a part of two pieces into two objects from the menu', async () => {
    const one = new BoxGeometry(10, 10, 10);
    const two = new BoxGeometry(10, 10, 10);
    const file = new File(
      [
        makeSTL([
          { geometry: one, matrix: new Matrix4().makeTranslation(60, 60, 5) },
          { geometry: two, matrix: new Matrix4().makeTranslation(120, 60, 5) },
        ]),
      ],
      'pair.stl',
    );
    one.dispose();
    two.dispose();
    await open(recording({ read: () => Promise.resolve(file) }));
    await page.getByRole('button', { name: 'Arrange' }).click();
    await page.getByRole('menuitem', { name: 'Split into objects' }).click();
    await expect.element(status()).toMatchTextContent('2 parts');
    await expect.element(page.getByText('Split into 2 objects')).toBeVisible();
  });

  it('says a part of one piece is not split', async () => {
    await open();
    await page.getByRole('button', { name: 'Arrange' }).click();
    await page.getByRole('menuitem', { name: 'Split into parts' }).click();
    await expect
      .element(page.getByText('The object is one piece, so nothing was split.'))
      .toBeVisible();
    await expect.element(status()).toMatchTextContent('1 part');
  });

  it('mirrors the part and slices it with the mirror in its placement', async () => {
    const api = await open();
    await page.getByRole('button', { name: 'Mirror along X' }).click();
    await expect
      .element(page.getByRole('button', { name: 'Undo' }))
      .toBeEnabled();
    await page
      .getByRole('button', { name: 'More ways to finish the plate' })
      .click();
    await page.getByRole('menuitem', { name: 'Slice only' }).click();
    await expect.poll(() => api.save.mock.calls.length).toBe(1);
    const body = api.save.mock.calls[0]?.[2];
    if (!body) throw new Error('No project was saved');
    expect(await modelOf(body)).toMatch(
      /<item objectid="1" transform="-1 0 0 0 1 0 0 0 1 /u,
    );
  });
});
