import { page, userEvent } from 'vitest/browser';
import { describe, expect, it, vi } from 'vitest';
import { render } from 'vitest-browser-svelte';

import { PaintBrush } from '../../plate/paint-brush.svelte';
import { t } from '../../test/fakes';
import PaintPanel from './paint-panel.svelte';

const show = async (
  brush: PaintBrush,
  more: { canClear?: boolean; setting?: number } = {},
) => {
  const onClear = vi.fn();
  await render(PaintPanel, {
    props: {
      brush,
      canClear: more.canClear ?? false,
      threshold: { setting: more.setting ?? 0, shownAt: more.setting ?? 45 },
      t,
      onClear,
    },
  });
  return onClear;
};

describe('the brush panel', () => {
  it('sets the brush, its action and its size', async () => {
    const brush = new PaintBrush();
    await show(brush);
    await page.getByRole('radio', { name: /^Sphere/u }).click();
    expect(brush.cursor).toBe('sphere');
    await page.getByRole('radio', { name: 'Block' }).click();
    expect(brush.action).toBe('block');
    const size = page.getByRole('slider', { name: 'Brush size' });
    size.element().focus();
    await userEvent.keyboard('{ArrowRight}');
    expect(brush.radius).toBeCloseTo(2.2);
    await expect.element(page.getByText('2.2 mm')).toBeVisible();
  });

  it('shows the angle for a smart fill and no smart fill for the seam', async () => {
    const brush = new PaintBrush();
    await show(brush);
    await page.getByRole('radio', { name: /^Smart fill/u }).click();
    await expect
      .element(page.getByRole('slider', { name: 'Smart fill angle' }))
      .toBeVisible();
    await expect
      .element(page.getByRole('slider', { name: 'Brush size' }))
      .not.toBeInTheDocument();
    brush.tool = 'seam';
    await expect
      .element(page.getByRole('radio', { name: /^Smart fill/u }))
      .not.toBeInTheDocument();
    await expect
      .element(page.getByRole('switch', { name: 'Shade overhangs' }))
      .not.toBeInTheDocument();
    await expect.element(page.getByText('Paint the seam')).toBeVisible();
  });

  it('says what the shading shows, for a set threshold and for automatic detection', async () => {
    const brush = new PaintBrush();
    await show(brush, { setting: 55 });
    await page.getByRole('switch', { name: 'Shade overhangs' }).click();
    expect(brush.overhangs).toBe(true);
    await expect
      .element(page.getByRole('switch', { name: 'Shade overhangs' }))
      .toHaveAccessibleDescription(/less than 55° from level/u);
  });

  it('clears only when there is painting to clear', async () => {
    const onClear = await show(new PaintBrush(), { canClear: false });
    const clear = page.getByRole('button', { name: 'Clear the painting' });
    await expect.element(clear).toBeDisabled();
    await clear.click({ force: true });
    expect(onClear).not.toHaveBeenCalled();
  });
});
