import { page } from 'vitest/browser';
import { describe, expect, it } from 'vitest';
import { render } from 'vitest-browser-svelte';

import { Measure } from '../../plate/measure.svelte';
import { t } from '../../test/fakes';
import { transformPlate } from '../../test/plates';
import MeasurePanel from './measure-panel.svelte';

describe('the measure panel', () => {
  it('names the picks and the values between them, and Clear takes them off', async () => {
    const plate = transformPlate();
    const measure = new Measure();
    await render(MeasurePanel, { props: { plate, measure, t } });
    await expect
      .element(page.getByRole('button', { name: 'Clear' }))
      .toBeDisabled();
    measure.pick(
      { kind: 'face', point: [100, 100, 20], normal: [0, 0, 1] },
      plate.revision,
    );
    await expect.element(page.getByText('1. Face')).toBeVisible();
    await expect
      .element(page.getByText('Press a second corner, edge or face.'))
      .toBeVisible();
    measure.pick(
      { kind: 'face', point: [103, 104, 0], normal: [0, 0, -1] },
      plate.revision,
    );
    await expect
      .element(page.getByTestId('measure-distance'))
      .toHaveTextContent('20.62 mm');
    await expect
      .element(page.getByTestId('measure-planes'))
      .toHaveTextContent('20 mm');
    await expect
      .element(page.getByTestId('measure-angle'))
      .toHaveTextContent('0°');
    await page.getByRole('button', { name: 'Clear' }).click();
    await expect
      .element(page.getByTestId('measure-pick'))
      .not.toBeInTheDocument();
  });

  it('shows no picks of a plate that has changed since', async () => {
    const plate = transformPlate();
    const measure = new Measure();
    measure.pick({ kind: 'point', point: [0, 0, 0] }, plate.revision);
    await render(MeasurePanel, { props: { plate, measure, t } });
    await expect.element(page.getByTestId('measure-pick')).toBeVisible();
    plate.place(plate.parts[0]?.id ?? '', { x: 40 });
    await expect
      .element(page.getByTestId('measure-pick'))
      .not.toBeInTheDocument();
  });
});
