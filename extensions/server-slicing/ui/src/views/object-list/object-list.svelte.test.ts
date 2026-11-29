// The object list: what it shows of each object, and how its rows select,
// rename, hide and delete, kept in step with the plate the 3D view draws.
import { BoxGeometry } from 'three';
import { flushSync } from 'svelte';
import { page, userEvent } from 'vitest/browser';
import { describe, expect, it, vi } from 'vitest';
import { render } from 'vitest-browser-svelte';

import { t } from '../../test/fakes';
import type { Plate } from '../../plate/plate.svelte';
import { emptyPlate, objectsPlate } from '../../test/plates';
import ObjectList from './object-list.svelte';

const objectButton = (name: string) =>
  page.getByTestId('object-select').filter({ hasText: name });
const modifierButton = (name: string) =>
  page.getByTestId('modifier-select').filter({ hasText: name });

describe('the object list', () => {
  it('lists each object with its model part, its modifiers and a badge for its own settings', async () => {
    const plate = objectsPlate('none');
    await render(ObjectList, { props: { plate, t } });

    await expect
      .element(page.getByRole('heading', { name: 'Objects' }))
      .toBeVisible();
    await expect.element(page.getByText('3 parts')).toBeVisible();
    const rows = page.getByTestId('object-row');
    await expect.element(rows.nth(0).getByText('bracket.stl')).toBeVisible();
    // The bracket's infill, pattern and supports are three settings; its
    // modifier changes one.
    await expect
      .element(rows.nth(0).getByText('3 settings'))
      .toBeInTheDocument();
    await expect
      .element(rows.nth(0).getByText('1 setting'))
      .toBeInTheDocument();
    expect(modifierButton('Top walls').element().textContent).toContain(
      'Modifier',
    );
    expect(modifierButton('cylinder-1').element().textContent).toContain(
      'Support blocker',
    );
    expect(page.getByText('Model part').elements()).toHaveLength(3);
  });

  it('selects an object or a modifier as a press in the 3D view does', async () => {
    const plate = objectsPlate('none');
    await render(ObjectList, { props: { plate, t } });

    await objectButton('clip.3mf').click();
    expect(plate.selected).toEqual([plate.parts[1]?.id]);
    await expect
      .element(objectButton('clip.3mf'))
      .toHaveAttribute('aria-pressed', 'true');

    await userEvent.keyboard('{Shift>}');
    await objectButton('bracket.stl').click();
    await userEvent.keyboard('{/Shift}');
    expect(plate.selected).toHaveLength(2);

    await modifierButton('Top walls').click();
    expect(plate.modifier).toEqual({
      part: plate.parts[0]?.id,
      modifier: plate.parts[0]?.modifiers[0]?.id,
    });
    expect(plate.selected).toEqual([plate.parts[0]?.id]);
    await expect
      .element(modifierButton('Top walls'))
      .toHaveAttribute('aria-pressed', 'true');
    // The object's own row is not drawn as chosen while its modifier is.
    await expect
      .element(objectButton('bracket.stl'))
      .toHaveAttribute('aria-pressed', 'false');

    // A selection made in the 3D view shows here.
    plate.press(plate.parts[2]?.id, false);
    flushSync();
    await expect
      .element(objectButton('spacer.step'))
      .toHaveAttribute('aria-pressed', 'true');
  });

  it('renames an object with Enter, keeps the name on Escape, and Undo takes it back', async () => {
    const plate = objectsPlate('none');
    await render(ObjectList, { props: { plate, t } });

    await page.getByRole('button', { name: 'Rename' }).first().click();
    const field = page.getByRole('textbox', { name: 'Name' });
    await expect.element(field).toHaveFocus();
    await field.fill('Wall bracket');
    await userEvent.keyboard('{Enter}');
    expect(plate.parts[0]?.name).toBe('Wall bracket');
    await expect.element(objectButton('Wall bracket')).toBeVisible();

    await page.getByRole('button', { name: 'Rename' }).first().click();
    await page.getByRole('textbox', { name: 'Name' }).fill('Nothing');
    await userEvent.keyboard('{Escape}');
    expect(plate.parts[0]?.name).toBe('Wall bracket');

    plate.undo();
    flushSync();
    await expect.element(objectButton('bracket.stl')).toBeVisible();
  });

  it('hides an object in the view and shows it again', async () => {
    const plate = objectsPlate('none');
    await render(ObjectList, { props: { plate, t } });

    const spacer = page.getByTestId('object-row').nth(2);
    const show = spacer.getByRole('button', { name: 'Show in the view' });
    await expect.element(show).toHaveAttribute('aria-pressed', 'true');
    await show.click();
    expect(plate.hidden).toEqual([]);
    await page
      .getByTestId('object-row')
      .nth(0)
      .getByRole('button', { name: 'Hide in the view' })
      .click();
    expect(plate.hidden).toEqual([plate.parts[0]?.id]);
  });

  it('deletes a modifier or an object, and Undo brings each back', async () => {
    const plate = objectsPlate('none');
    await render(ObjectList, { props: { plate, t } });

    await page.getByRole('button', { name: 'Delete modifier' }).first().click();
    expect(plate.parts[0]?.modifiers).toEqual([]);
    await page.getByRole('button', { name: 'Delete object' }).nth(1).click();
    expect(plate.parts.map((part) => part.name)).toEqual([
      'bracket.stl',
      'spacer.step',
    ]);

    plate.undo();
    plate.undo();
    flushSync();
    await expect.element(modifierButton('Top walls')).toBeVisible();
    await expect.element(objectButton('clip.3mf')).toBeVisible();
  });

  it('says so when the plate holds nothing', async () => {
    await render(ObjectList, { props: { plate: emptyPlate(), t } });
    await expect.element(page.getByText('No objects')).toBeVisible();
  });

  it('leaves no listener behind that grows with the objects it lists', async () => {
    // The shared primitives keep a few listeners on the document for each
    // mount, the toolbar's buttons too. What this list adds for its rows
    // must go with it, so a list of many objects leaves no more behind than
    // a list of none.
    const leftover = async (plate: Plate): Promise<number> => {
      const added = vi.spyOn(EventTarget.prototype, 'addEventListener');
      const removed = vi.spyOn(EventTarget.prototype, 'removeEventListener');
      const screen = await render(ObjectList, { props: { plate, t } });
      await screen.unmount();
      const outside = (spy: typeof added): number =>
        spy.mock.calls.filter((_, at) => {
          const target: unknown = spy.mock.contexts[at];
          return target === window || target === document;
        }).length;
      const left = outside(added) - outside(removed);
      vi.restoreAllMocks();
      return left;
    };
    await leftover(emptyPlate());
    const none = await leftover(emptyPlate());
    const many = objectsPlate('none');
    for (let round = 0; round < 3; round += 1) {
      many.selectAll();
      many.copy();
    }
    expect(many.parts.length).toBeGreaterThan(10);
    expect(await leftover(many)).toBe(none);
  });

  it('lists each solid volume of an object with a badge for its own settings', async () => {
    const plate = emptyPlate();
    plate.add(
      {
        parts: [
          {
            geometry: new BoxGeometry(10, 10, 10).toNonIndexed(),
            name: 'Pair',
            solids: [
              { name: 'Left', settings: { perimeters: '3' }, triangles: 6 },
              { name: 'Right', settings: {}, triangles: 6 },
            ],
          },
        ],
        preservePlacement: false,
      },
      'pair.3mf',
    );
    await render(ObjectList, { props: { plate, t } });

    const solids = page.getByTestId('solid-row');
    await expect.element(solids.nth(0).getByText('Left')).toBeVisible();
    await expect
      .element(solids.nth(0).getByText('1 setting'))
      .toBeInTheDocument();
    await expect.element(solids.nth(1).getByText('Right')).toBeVisible();
    expect(page.getByText('Model part').elements()).toHaveLength(0);
  });
});
