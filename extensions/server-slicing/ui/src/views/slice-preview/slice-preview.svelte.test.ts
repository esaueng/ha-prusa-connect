// The Preview region: reading, stopping, failing, the legend's toggles, the
// move slider and the strip that says the plate changed.
import { formatBytes } from '@prusa/connect-ui/i18n';
import { page, userEvent } from 'vitest/browser';
import { describe, expect, it, vi } from 'vitest';
import { render } from 'vitest-browser-svelte';

import { t } from '../../test/fakes';
import {
  failingReader,
  fixtureJob,
  fixtureReader,
  previewOf,
  stalledReader,
} from '../../preview/preview-fixtures';
import { PreviewStore } from '../../preview/preview.svelte';
import { bed } from '../prepare-panel/prepare-fixtures';
import SlicePreview from './slice-preview.svelte';

const show = async (
  preview: PreviewStore,
  more: Record<string, unknown> = {},
) => {
  await page.viewport(1440, 900);
  const screen = await render(SlicePreview, {
    props: { preview, bed, top: false, t, onReslice: () => undefined, ...more },
  });
  screen.container.style.blockSize = '800px';
  return screen;
};

const ready = async (name: 'cube.gcode' | 'tee-supports.bgcode') => {
  const preview = new PreviewStore(fixtureReader);
  await preview.open(fixtureJob(name));
  return preview;
};

describe('the Preview', () => {
  it('says how far the read is and stops it on request', async () => {
    const preview = new PreviewStore(stalledReader);
    void preview.open(fixtureJob('tee-supports.bgcode', 90_000));
    await show(preview);
    const state = page.getByTestId('preview-state');
    await expect.element(state).toMatchTextContent('Reading the G-code');
    await expect
      .element(state)
      .toMatchTextContent(`${formatBytes(30_000)} of ${formatBytes(90_000)}`);
    await expect
      .element(page.getByRole('progressbar'))
      .toHaveAttribute('aria-valuenow', String((30_000 / 90_000) * 100));

    await page.getByRole('button', { name: 'Stop' }).click();
    await expect
      .element(state)
      .toMatchTextContent('Reading the G-code was stopped.');
    expect(preview.load).toBe('canceled');
    await expect
      .element(page.getByRole('button', { name: 'Read it again' }))
      .toBeVisible();
  });

  it('shows a failed read by its code and reads again', async () => {
    let fail = true;
    const preview = new PreviewStore((job, signal, progress) =>
      fail
        ? failingReader(job, signal, progress)
        : fixtureReader(job, signal, progress),
    );
    await preview.open(fixtureJob('cube.gcode'));
    await show(preview);
    await expect
      .element(page.getByText('core.storage/NOT_FOUND'))
      .toBeVisible();
    fail = false;
    await page.getByRole('button', { name: 'Try again' }).click();
    await expect
      .element(page.getByRole('slider', { name: 'Top layer' }))
      .toBeVisible();
  });

  it('draws the sliders and the legend once the file is read', async () => {
    const preview = await ready('cube.gcode');
    await show(preview);
    await expect
      .element(page.getByRole('slider', { name: 'Top layer' }))
      .toHaveAttribute('aria-valuetext', 'Layer 10 of 10, 2.00 mm');
    const rows = page.getByTestId('legend-rows');
    await expect.element(rows).toMatchTextContent('External perimeter');
    await expect.element(rows).not.toMatchTextContent('Support material');
    await expect
      .element(page.getByTestId('move-slider'))
      .toMatchTextContent(`Move ${String(preview.movesInTop)} of`);
  });

  it('hides a feature, shows travel, and changes the scheme from the legend', async () => {
    const preview = await ready('cube.gcode');
    await show(preview);
    await page.getByRole('checkbox', { name: 'Solid infill' }).click();
    expect(preview.shows('solidInfill')).toBe(false);
    await page.getByRole('checkbox', { name: 'Travel moves' }).click();
    expect(preview.travel).toBe(true);
    await page.getByRole('checkbox', { name: 'Model' }).click();
    expect(preview.model).toBe(false);

    await page.getByRole('combobox', { name: 'Colour by' }).click();
    await page.getByRole('option', { name: 'Layer height' }).click();
    expect(preview.scheme).toBe('height');
    // Ten steps of the range, each a height in millimetres.
    await expect
      .element(page.getByTestId('legend-rows'))
      .toMatchTextContent(/^(?:\s*\d+(?:\.\d+)?\smm){10}$/u);
  });

  it('plays the moves of the top layer with the move slider', async () => {
    const preview = await ready('cube.gcode');
    await show(preview);
    const moves = page.getByRole('slider', { name: 'Moves in the top layer' });
    moves.element().focus();
    await userEvent.keyboard('{Home}');
    expect(preview.moves).toBe(0);
    await userEvent.keyboard('{ArrowRight}{ArrowRight}');
    expect(preview.moves).toBe(2);
    await expect
      .element(page.getByTestId('tool-position'))
      .toMatchTextContent(/X \d+\.\d\d Y \d+\.\d\d Z 2\.\d\d/u);
  });

  it('says the plate changed and slices again on request', async () => {
    const reslice = vi.fn();
    const preview = await ready('cube.gcode');
    const screen = await show(preview, { stale: true, onReslice: reslice });
    await expect
      .element(page.getByText(/The plate changed after this slice\./u))
      .toBeVisible();
    await page.getByRole('button', { name: 'Slice again' }).click();
    expect(reslice).toHaveBeenCalledOnce();

    await screen.rerender({ reslicing: true });
    await expect
      .element(page.getByRole('button', { name: 'Slice again' }))
      .toBeDisabled();
  });

  it('opens on a phone with the legend folded and the sliders in reach', async () => {
    await page.viewport(390, 844);
    const preview = previewOf('tee-supports.bgcode');
    const screen = await render(SlicePreview, {
      props: { preview, bed, top: false, t, onReslice: () => undefined },
    });
    screen.container.style.blockSize = '700px';
    await expect
      .element(page.getByRole('slider', { name: 'Top layer' }))
      .toBeVisible();
    await expect
      .element(page.getByRole('checkbox', { name: 'Perimeter' }))
      .not.toBeInTheDocument();
    const handle = page
      .getByRole('slider', { name: 'Top layer' })
      .element()
      .getBoundingClientRect();
    // A handle is a full touch target.
    expect(handle.height).toBeGreaterThanOrEqual(44);
    expect(document.documentElement.scrollWidth).toBeLessThanOrEqual(390);
  });

  it('names each object the G-code labels, and hides the names on request', async () => {
    const job = fixtureJob('tee-supports.bgcode');
    if (!job.result) throw new Error('the fixture job has no result');
    const labelled = {
      ...job,
      result: {
        ...job.result,
        objects: [
          {
            id: 0,
            name: 'Sparse',
            polygon: [
              { x: 60, y: 100 },
              { x: 80, y: 100 },
              { x: 80, y: 120 },
              { x: 60, y: 120 },
            ],
          },
          { id: 1, name: 'Dense', polygon: [{ x: 130, y: 110 }] },
        ],
      },
    };
    const preview = new PreviewStore(fixtureReader);
    await preview.open(labelled);
    await show(preview);

    const layer = page.getByTestId('object-labels');
    await expect.element(layer.getByText('Sparse')).toBeVisible();
    await expect.element(layer.getByText('Dense')).toBeVisible();
    const toggle = page.getByRole('button', { name: 'Object labels' });
    await expect.element(toggle).toHaveAttribute('aria-pressed', 'true');
    await toggle.click();
    await expect.element(layer.getByText('Sparse')).not.toBeInTheDocument();
  });

  it('names nothing for a G-code with no labels', async () => {
    await show(await ready('cube.gcode'));
    await expect
      .element(page.getByRole('button', { name: 'Object labels' }))
      .not.toBeInTheDocument();
  });
});
