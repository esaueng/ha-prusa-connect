import { page, userEvent } from 'vitest/browser';
import { describe, expect, it } from 'vitest';
import { render } from 'vitest-browser-svelte';

import { t } from '../../test/fakes';
import { emptyPlate, transformPlate } from '../../test/plates';
import TransformPanel from './transform-panel.svelte';

const type = async (label: string, value: string): Promise<void> => {
  const field = page.getByLabelText(label);
  await field.fill(value);
  await userEvent.keyboard('{Enter}');
};

describe('the transform panel', () => {
  it('places the object where it is typed and puts a refused value back', async () => {
    const plate = transformPlate();
    await render(TransformPanel, {
      props: { plate, tool: 'move', open: true, t, onToggle: () => undefined },
    });
    await type('Position X (mm)', '42.5');
    expect(plate.parts[0]?.x).toBe(42.5);
    await type('Height above the bed (mm)', '7');
    expect(plate.parts[0]?.z).toBe(7);
    // The field takes a value below the bed and the plate refuses it.
    const height = page.getByLabelText('Height above the bed (mm)');
    height.element().removeAttribute('min');
    await type('Height above the bed (mm)', '-3');
    expect(plate.parts[0]?.z).toBe(7);
    await expect.element(height).toHaveValue(7);
    // One step of Undo each.
    plate.undo();
    expect(plate.parts[0]?.z).toBe(0);
  });

  it('turns by the degrees typed and is ready for the next turn', async () => {
    const plate = transformPlate();
    await render(TransformPanel, {
      props: {
        plate,
        tool: 'rotate',
        open: true,
        t,
        onToggle: () => undefined,
      },
    });
    plate.stretch(plate.parts[0]?.id ?? '', [200, 100, 100]);
    await type('Rotate about Z by (°)', '90');
    expect(plate.parts[0]?.size.halfY).toBeCloseTo(20, 6);
    await expect
      .element(page.getByLabelText('Rotate about Z by (°)'))
      .toHaveValue(0);
    // The 40 mm side now lies along Y, so a turn of 45° about X stands it
    // up: its height is the 40 mm and the 20 mm sides, each at 45°.
    await type('Rotate about X by (°)', '45');
    expect(plate.parts[0]?.z).toBe(0);
    expect(plate.parts[0]?.size.height).toBeCloseTo(
      (40 + 20) * Math.SQRT1_2,
      6,
    );
  });

  it('scales the same on every axis until Uniform is turned off', async () => {
    const plate = transformPlate();
    await render(TransformPanel, {
      props: { plate, tool: 'scale', open: true, t, onToggle: () => undefined },
    });
    await type('Scale Y (%)', '150');
    expect(plate.parts[0]?.scales).toEqual([150, 150, 150]);
    await expect.element(page.getByLabelText('Scale X (%)')).toHaveValue(150);

    await page.getByRole('switch', { name: 'Uniform' }).click();
    await type('Scale Z (%)', '50');
    expect(plate.parts[0]?.scales).toEqual([150, 150, 50]);

    // In millimetres the fields are the size along each axis.
    await page.getByRole('radio', { name: 'mm' }).click();
    const width = page.getByLabelText('Size X (mm)');
    await expect.element(width).toHaveValue(30);
    await type('Size X (mm)', '40');
    expect(plate.parts[0]?.scales[0]).toBeCloseTo(200, 9);
    await expect.element(width).toHaveValue(40);
  });

  it('turns by a quarter at one press', async () => {
    const plate = transformPlate();
    await render(TransformPanel, {
      props: {
        plate,
        tool: 'rotate',
        open: true,
        t,
        onToggle: () => undefined,
      },
    });
    plate.stretch(plate.parts[0]?.id ?? '', [200, 100, 100]);
    await page.getByRole('button', { name: 'Rotate 90° about Y' }).click();
    expect(plate.parts[0]?.size.height).toBeCloseTo(40, 6);
    expect(plate.parts[0]?.z).toBe(0);
  });

  it('types one scale for several objects', async () => {
    const plate = transformPlate();
    plate.copy();
    plate.selectAll();
    const screen = await render(TransformPanel, {
      props: { plate, tool: 'scale', open: true, t, onToggle: () => undefined },
    });
    await type('Scale (%)', '150');
    expect(plate.parts.map((part) => part.scales)).toEqual([
      [150, 150, 150],
      [150, 150, 150],
    ]);
    // A place is one object's own, so Move shows no values for several.
    await screen.rerender({ tool: 'move' });
    await expect
      .element(page.getByTestId('transform-panel'))
      .not.toBeInTheDocument();
  });

  it('refuses a scale past the limits and keeps the shown one', async () => {
    const plate = transformPlate();
    await render(TransformPanel, {
      props: { plate, tool: 'scale', open: true, t, onToggle: () => undefined },
    });
    const field = page.getByLabelText('Scale X (%)');
    field.element().removeAttribute('max');
    await type('Scale X (%)', '5000');
    expect(plate.parts[0]?.scales).toEqual([100, 100, 100]);
    await expect.element(field).toHaveValue(100);
    expect(plate.canUndo).toBe(true);
    plate.undo();
    expect(plate.parts).toEqual([]);
  });

  it('closes to its title and opens again', async () => {
    const plate = transformPlate();
    let open = true;
    const screen = await render(TransformPanel, {
      props: {
        plate,
        tool: 'move',
        open,
        t,
        onToggle: () => {
          open = !open;
        },
      },
    });
    const title = page.getByRole('button', {
      name: 'Position (mm)',
    });
    await expect.element(title).toHaveAttribute('aria-expanded', 'true');
    await title.click();
    expect(open).toBe(false);
    await screen.rerender({ open });
    await expect.element(title).toHaveAttribute('aria-expanded', 'false');
    await expect
      .element(page.getByLabelText('Position X (mm)'))
      .not.toBeVisible();
  });

  it('draws nothing without one object selected', async () => {
    await render(TransformPanel, {
      props: {
        plate: emptyPlate(),
        tool: 'move',
        open: true,
        t,
        onToggle: () => undefined,
      },
    });
    await expect
      .element(page.getByTestId('transform-panel'))
      .not.toBeInTheDocument();
  });
});
