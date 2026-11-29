import { page, userEvent } from 'vitest/browser';
import { describe, expect, it, vi } from 'vitest';
import { render } from 'vitest-browser-svelte';

import { CutPlane } from '../../plate/cut-plane.svelte';
import { t } from '../../test/fakes';
import { emptyPlate, transformPlate } from '../../test/plates';
import CutPanel from './cut-panel.svelte';

const show = async (plane = new CutPlane(), plate = transformPlate()) => {
  const onCut = vi.fn();
  await render(CutPanel, { props: { plate, plane, t, onCut } });
  const part = plate.parts[0];
  return { plane, onCut, plate, part };
};

const type = async (label: string, value: string): Promise<void> => {
  await page.getByLabelText(label).fill(value);
  await userEvent.keyboard('{Enter}');
};

describe('the cut panel', () => {
  it('sets the height, the tilt and the sides kept, and cuts', async () => {
    const { plane, onCut, part } = await show();
    if (!part) throw new Error('no part');
    // The plane starts level through the middle of the 20 mm block.
    await expect
      .element(page.getByLabelText('Height over the bed (mm)'))
      .toHaveValue(10);
    await type('Height over the bed (mm)', '12.5');
    expect(plane.heightFor(part)).toBe(12.5);
    // Another part starts at its own middle.
    expect(plane.heightFor({ ...part, id: 'other', z: 4 })).toBe(14);
    await type('Tilt about X (°)', '30');
    expect(plane.tiltX).toBe(30);
    const normal = plane.normal;
    expect(normal.z).toBeCloseTo(Math.cos(Math.PI / 6), 9);
    await page.getByRole('radio', { name: 'Upper part' }).click();
    expect(plane.keep).toBe('above');
    await page.getByRole('button', { name: 'Cut' }).click();
    expect(onCut).toHaveBeenCalledOnce();
  });

  it('refuses a tilt past 90° and a height below the bed, and shows what is kept', async () => {
    const { plane, part } = await show();
    if (!part) throw new Error('no part');
    const tilt = page.getByLabelText('Tilt about Y (°)');
    tilt.element().removeAttribute('max');
    await type('Tilt about Y (°)', '120');
    expect(plane.tiltY).toBe(0);
    await expect.element(tilt).toHaveValue(0);
    const height = page.getByLabelText('Height over the bed (mm)');
    height.element().removeAttribute('min');
    await type('Height over the bed (mm)', '-4');
    expect(plane.heightFor(part)).toBe(10);
    await expect.element(height).toHaveValue(10);
  });

  it('draws nothing without one object selected', async () => {
    await show(new CutPlane(), emptyPlate());
    await expect.element(page.getByTestId('cut-panel')).not.toBeInTheDocument();
  });

  it('turns off laying the upper part on its cut while only the lower part stays', async () => {
    const plane = new CutPlane();
    plane.keep = 'below';
    await show(plane);
    await expect
      .element(
        page.getByRole('switch', { name: 'Lay the upper part on its cut' }),
      )
      .toBeDisabled();
    await page.getByRole('radio', { name: 'Both parts' }).click();
    await page
      .getByRole('switch', { name: 'Lay the upper part on its cut' })
      .click();
    expect(plane.layAbove).toBe(false);
  });
});
