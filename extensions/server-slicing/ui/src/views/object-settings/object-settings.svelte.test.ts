// The settings of one object or one modifier: each one the plate holds, a
// change of value, giving one back to the profile, adding one, and adding a
// modifier. Every change goes through the plate, so Undo takes it back.
import { flushSync } from 'svelte';
import { page } from 'vitest/browser';
import { describe, expect, it } from 'vitest';
import { render } from 'vitest-browser-svelte';

import { boxOf } from '../../plate/modifiers';
import { t } from '../../test/fakes';
import { emptyPlate, objectsPlate } from '../../test/plates';
import ObjectSettings from './object-settings.svelte';

const profile = { layer_height_mm: 0.2, infill_percent: 15, walls: 3 };

describe('the settings of the selection', () => {
  it('shows each setting the object changes, and takes a typed value', async () => {
    const plate = objectsPlate('object');
    await render(ObjectSettings, { props: { plate, profile, t } });

    await expect
      .element(page.getByRole('heading', { name: 'bracket.stl' }))
      .toBeVisible();
    const infill = page.getByLabelText('Infill', { exact: true });
    await expect.element(infill).toHaveValue(40);
    await expect.element(page.getByText('Gyroid')).toBeVisible();
    await expect.element(page.getByText('Everywhere')).toBeVisible();

    await infill.fill('25');
    infill.element().dispatchEvent(new Event('change', { bubbles: true }));
    expect(plate.parts[0]?.settings.fill_density).toBe('25%');

    // A value the setting does not take is refused and the field shows the
    // value the plate keeps.
    await infill.fill('150');
    infill.element().dispatchEvent(new Event('change', { bubbles: true }));
    expect(plate.parts[0]?.settings.fill_density).toBe('25%');
    await expect.element(infill).toHaveValue(25);

    plate.undo();
    flushSync();
    await expect.element(infill).toHaveValue(40);
  });

  it('gives a setting back to the profile', async () => {
    const plate = objectsPlate('object');
    await render(ObjectSettings, { props: { plate, profile, t } });

    await page
      .getByRole('button', { name: "Use the presets' Infill pattern" })
      .click();
    expect(plate.parts[0]?.settings).not.toHaveProperty('fill_pattern');
    await expect.element(page.getByText('Gyroid')).not.toBeInTheDocument();
  });

  it('adds a setting at the profile’s value', async () => {
    const plate = objectsPlate('object');
    await render(ObjectSettings, { props: { plate, profile, t } });

    await page.getByTestId('add-setting').click();
    await page.getByRole('option', { name: 'Walls' }).click();
    expect(plate.parts[0]?.settings.perimeters).toBe('3');
    await expect
      .element(page.getByLabelText('Walls', { exact: true }))
      .toHaveValue(3);
  });

  // Adding a setting to a second object once needed the selection cleared
  // first: the first object stayed selected, and two selected objects had no
  // settings to show.
  it('adds a setting to the object pressed, whatever else is selected', async () => {
    const plate = objectsPlate('object');
    const clip = plate.parts[1];
    if (!clip) throw new Error('the plate lost a part');
    plate.selectAll();
    await render(ObjectSettings, { props: { plate, profile, t } });
    await expect
      .element(page.getByRole('heading', { name: 'bracket.stl' }))
      .toBeVisible();

    // A plain press on a selected part keeps the selection, for a drag.
    plate.press(clip.id, false);
    flushSync();
    await expect
      .element(page.getByRole('heading', { name: 'clip.3mf' }))
      .toBeVisible();
    await page.getByTestId('add-setting').click();
    await page.getByRole('option', { name: 'Walls' }).click();
    expect(plate.parts[1]?.settings.perimeters).toBe('3');
    expect(plate.parts[0]?.settings).not.toHaveProperty('perimeters');
    expect(plate.selected.length).toBe(3);
  });

  it('adds a modifier to the object, selects it and edits where it stands', async () => {
    const plate = objectsPlate('object');
    await render(ObjectSettings, { props: { plate, profile, t } });

    await page.getByTestId('add-modifier').click();
    await page.getByRole('menuitem', { name: 'Cylinder' }).nth(3).click();
    const part = plate.parts[0];
    const added = part?.modifiers.at(-1);
    expect(added?.type).toBe('SupportEnforcer');
    expect(added?.shape).toBe('cylinder');
    expect(plate.modifier).toEqual({ part: part?.id, modifier: added?.id });

    await expect
      .element(page.getByText('Modifier of bracket.stl'))
      .toBeVisible();
    await expect
      .element(page.getByText(/Support is printed inside a support enforcer/u))
      .toBeVisible();
    const width = page.getByLabelText('Width');
    await width.fill('12');
    width.element().dispatchEvent(new Event('change', { bubbles: true }));
    const now = plate.parts[0];
    const modifier = now?.modifiers.at(-1);
    if (!now || !modifier) throw new Error('the modifier is gone');
    expect(boxOf(now, modifier.matrix, modifier.geometry).width).toBe(12);
  });

  it('offers a modifier only the settings a modifier may change', async () => {
    const plate = objectsPlate('modifier');
    await render(ObjectSettings, { props: { plate, profile, t } });

    await expect
      .element(page.getByLabelText('Walls', { exact: true }))
      .toHaveValue(5);
    await page.getByTestId('add-setting').click();
    await expect
      .element(page.getByRole('option', { name: 'Infill', exact: true }))
      .toBeVisible();
    await expect
      .element(page.getByRole('option', { name: 'Layer height' }))
      .not.toBeInTheDocument();
    await expect
      .element(page.getByRole('option', { name: 'Supports' }))
      .not.toBeInTheDocument();
  });

  it('says what a support blocker does, and offers it no setting', async () => {
    await render(ObjectSettings, {
      props: { plate: objectsPlate('blocker'), profile, t },
    });
    await expect
      .element(
        page.getByText(/No support is printed inside a support blocker/u),
      )
      .toBeVisible();
    await expect
      .element(page.getByTestId('add-setting'))
      .not.toBeInTheDocument();
  });

  it('asks for one object when nothing is selected', async () => {
    await render(ObjectSettings, {
      props: { plate: emptyPlate(), profile, t },
    });
    await expect
      .element(
        page.getByText('Select one object or modifier to change its settings.'),
      )
      .toBeVisible();
  });
});
