import { describe, expect, it, vi } from 'vitest';
import { page } from 'vitest/browser';
import { render } from 'vitest-browser-svelte';

import { expectNoViolations } from '../../test/axe';
import PrinterFrame from './printer-frame.svelte';
import { cameraFeed, PICTURE } from '../camera-player/camera.fixtures';
import type { PrinterRow } from './types';

const FEED = cameraFeed();

const row = (over: Partial<PrinterRow> = {}): PrinterRow => ({
  id: 'p1',
  name: 'MK4S #1234',
  model: 'MK4S',
  artwork: 'mk4s',
  state: 'PRINTING',
  tier: 'normal',
  jobName: 'bracket.bgcode',
  progress: 42,
  nozzle: 215,
  nozzleTarget: 230,
  bed: 60,
  bedTarget: 60,
  chamber: undefined,
  chamberTarget: undefined,
  material: 'PETG',
  statusNote: undefined,
  statusAction: undefined,
  severity: undefined,
  retired: undefined,
  removable: true,
  detailHref: '/printers/p1',
  ...over,
});

describe('PrinterFrame', () => {
  it('draws the printer itself when there is no camera', async () => {
    const { container } = await render(PrinterFrame, { props: { row: row() } });

    // The reference draws the machine, never an empty grey box.
    expect(container.querySelector('[data-slot="printer-icon"]')).not.toBe(
      null,
    );
  });

  it('writes the percent over the picture', async () => {
    await render(PrinterFrame, { props: { row: row() } });

    await expect.element(page.getByText('42%')).toBeVisible();
  });

  it('writes the state over the picture, and no print for a printer with none', async () => {
    await render(PrinterFrame, {
      props: { row: row({ progress: null, state: 'IDLE' }) },
    });

    await expect.element(page.getByText('Idle')).toBeVisible();
    expect(page.getByRole('progressbar').elements()).toEqual([]);
  });

  it('writes what is left of the print', async () => {
    await render(PrinterFrame, {
      props: { row: row({ remaining: 2520 }) },
    });

    await expect.element(page.getByText('42 min')).toBeVisible();
  });

  it('has nothing axe refuses', async () => {
    const { container } = await render(PrinterFrame, { props: { row: row() } });

    await expectNoViolations(container);
  });
});

describe('PrinterFrame with a camera', () => {
  it('draws the whole still frame, named after the printer', async () => {
    await render(PrinterFrame, { props: { row: row(), camera: FEED } });

    // The alt names the printer, because a wall of frames is a wall of
    // pictures that otherwise read the same to a screen reader.
    const picture = page.getByRole('img', { name: /MK4S #1234/ });
    await expect.element(picture).toHaveAttribute('src', PICTURE);
    await expect.element(picture).toHaveClass(/object-contain/);
  });

  it('plays the live view from the tile', async () => {
    await render(PrinterFrame, { props: { row: row(), camera: FEED } });

    await page.getByRole('button', { name: 'Play bed-cam live' }).click();

    await expect
      .element(page.getByRole('button', { name: 'Stop bed-cam' }))
      .toBeInTheDocument();
  });

  it('opens the large view from the picture', async () => {
    const onOpenCamera = vi.fn();
    await render(PrinterFrame, {
      props: { row: row(), camera: FEED, onOpenCamera },
    });

    await page
      .getByRole('button', { name: 'Open a larger view of MK4S #1234' })
      .click();

    expect(onOpenCamera).toHaveBeenCalledOnce();
  });

  // The words of a live view that failed sit above the print, and neither
  // paints over the other.
  it('draws the failure of a live view clear of the print', async () => {
    await render(PrinterFrame, {
      props: {
        row: row(),
        camera: cameraFeed({ live: { phase: 'failed' } }),
      },
    });
    await page.getByRole('button', { name: 'Play bed-cam live' }).click();

    const words = document
      .querySelector('[data-part="camera-failed"]')!
      .getBoundingClientRect();
    const strip = document
      .querySelector('[data-part="print-strip"]')!
      .getBoundingClientRect();
    expect(words.bottom).toBeLessThanOrEqual(strip.top);
  });

  it('draws the artwork and no camera for a printer with none', async () => {
    await render(PrinterFrame, { props: { row: row() } });

    expect(page.getByRole('button', { name: /bed-cam/ }).elements()).toEqual(
      [],
    );
  });

  it('has no accessibility violation with a frame on it', async () => {
    const { container } = await render(PrinterFrame, {
      props: { row: row(), camera: FEED },
    });

    await expectNoViolations(container);
  });
});
