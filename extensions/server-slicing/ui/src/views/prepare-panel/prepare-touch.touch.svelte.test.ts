// The plate on a phone, driven with a finger. The touches are real touch
// events from Chromium's input domain, as a touch screen sends them, so the
// 3D view's orbit controls and the plate read them as they would a finger's.
import { describe, expect, it } from 'vitest';
import { cdp, page } from 'vitest/browser';
import { render } from 'vitest-browser-svelte';

import { t } from '../../test/fakes';
import { gesture, tap } from '../../test/real-input';
import { OwnPresetServer } from '../../test/presets';
import LayerSlider from '../layer-slider/layer-slider.svelte';
import type { PrepareApi } from './prepare-api';
import { charlie, henry, memory, testPrepare, xl } from './prepare-fixtures';
import PreparePanel from './prepare-panel.svelte';

const canvas = (): HTMLCanvasElement => {
  const found = page.getByLabelText('3D build plate view').element();
  if (!(found instanceof HTMLCanvasElement)) throw new Error('no canvas');
  return found;
};

/** The middle of the canvas, and a place on its empty bed near a corner. */
const places = () => {
  const box = canvas().getBoundingClientRect();
  return {
    part: { x: box.left + box.width / 2, y: box.top + box.height / 2 },
    empty: { x: box.left + box.width * 0.15, y: box.top + box.height * 0.8 },
  };
};

/** A picture of the page, to tell whether the view moved. */
const picture = async (): Promise<string> => {
  const shot = await cdp().send('Page.captureScreenshot', { format: 'png' });
  return shot.data;
};

const valueOf = (label: string): number => {
  const field = page.getByLabelText(label).element();
  return field instanceof HTMLInputElement ? Number(field.value) : NaN;
};

const open = async (): Promise<void> => {
  const api = {
    ...testPrepare,
    ownPresets: new OwnPresetServer(),
  } satisfies PrepareApi;
  await page.viewport(390, 780);
  await render(PreparePanel, {
    props: {
      api,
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
  // The part opens selected; a tap on the empty bed clears that.
  const { empty } = places();
  await tap(empty);
  await expect
    .element(page.getByTestId('plate-status'))
    .not.toMatchTextContent('bracket.stl');
};

describe('the plate under a finger', () => {
  it('selects the part with a tap', async () => {
    await open();
    const { part } = places();
    await tap(part);
    await expect
      .element(page.getByTestId('plate-status'))
      .toMatchTextContent('bracket.stl');
  });

  it('turns the view with one finger on the bed and leaves the part where it is', async () => {
    await open();
    const { part, empty } = places();
    await tap(part);
    await page.getByRole('button', { name: 'Position (mm)' }).click();
    await expect.element(page.getByLabelText('Position X (mm)')).toBeVisible();
    const x = valueOf('Position X (mm)');
    const before = await picture();
    await gesture([empty], [{ x: empty.x + 120, y: empty.y - 60 }]);
    await expect.poll(picture).not.toBe(before);
    expect(valueOf('Position X (mm)')).toBe(x);
  });

  it('zooms with two fingers apart', async () => {
    await open();
    const { empty } = places();
    const before = await picture();
    await gesture(
      [
        { x: empty.x, y: empty.y },
        { x: empty.x + 40, y: empty.y - 40 },
      ],
      [
        { x: empty.x - 40, y: empty.y + 40 },
        { x: empty.x + 120, y: empty.y - 120 },
      ],
    );
    await expect.poll(picture).not.toBe(before);
  });

  it('moves the part with one finger on it', async () => {
    await open();
    const { part, empty } = places();
    await tap(part);
    await page.getByRole('button', { name: 'Position (mm)' }).click();
    await expect.element(page.getByLabelText('Position X (mm)')).toBeVisible();
    const x = valueOf('Position X (mm)');
    // Unselected, the part shows no handles, and a finger on it takes it.
    await tap(empty);
    await gesture([part], [{ x: part.x + 60, y: part.y }]);
    await expect.element(page.getByLabelText('Position X (mm)')).toBeVisible();
    expect(valueOf('Position X (mm)')).toBeGreaterThan(x + 5);
  });
});

describe('the layer slider under a finger', () => {
  it('moves the top layer with a drag of its handle', async () => {
    let top = 99;
    const screen = await render(LayerSlider, {
      count: 100,
      bottom: 0,
      top,
      zOf: (layer: number) => 0.2 + layer * 0.2,
      t,
      onChange: (_bottom: number, next: number) => {
        top = next;
        void screen.rerender({ top: next });
      },
    });
    screen.container.style.blockSize = '400px';
    const handle = page.getByRole('slider', { name: 'Top layer' });
    const box = handle.element().getBoundingClientRect();
    // A finger is at least a touch target wide on the handle.
    expect(box.height).toBeGreaterThanOrEqual(44);
    const from = { x: box.left + box.width - 10, y: box.top + box.height / 2 };
    await gesture([from], [{ x: from.x, y: from.y + 150 }]);
    expect(top).toBeLessThan(70);
    await expect
      .element(handle)
      .toHaveAttribute('aria-valuenow', String(top + 1));
  });
});
