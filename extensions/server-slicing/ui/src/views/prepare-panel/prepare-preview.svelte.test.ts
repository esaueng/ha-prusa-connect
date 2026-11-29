// The workspace's Preview mode: how a slice leads to it, how the switch
// behaves, and what a change to the plate after the slice does.
import { page, userEvent } from 'vitest/browser';
import { describe, expect, it, vi } from 'vitest';
import { render } from 'vitest-browser-svelte';

import { t } from '../../test/fakes';
import { fixtureSource } from '../../preview/fixtures';
import { fixtureJob } from '../../preview/preview-fixtures';
import type { PrepareApi } from './prepare-api';
import {
  bed,
  charlie,
  henry,
  memory,
  profileSettings,
  testPrepare,
} from './prepare-fixtures';
import PreparePanel from './prepare-panel.svelte';

const workspace = (more: Partial<PrepareApi> = {}) => {
  let sliced = 0;
  const api = {
    ...testPrepare,
    submit: vi.fn(() => {
      sliced += 1;
      return Promise.resolve(
        fixtureJob('cube.gcode', 68_486, `job-${String(sliced)}`),
      );
    }),
    open: vi.fn(() =>
      fixtureSource('cube.gcode').then((source) => source.body),
    ),
    ...more,
  };
  return {
    api,
    props: {
      api,
      beds: { 'core-one-petg': bed },
      profileSettings,
      hasSlicer: true,
      devices: [henry, charlie],
      remember: memory(),
      source: 'local:parts/bracket.stl',
      t,
    },
  };
};

const mode = (name: string) => page.getByRole('radio', { name });
const status = () => page.getByTestId('plate-status');

const sliceOnly = async (): Promise<void> => {
  await page
    .getByRole('button', { name: 'More ways to finish the plate' })
    .click();
  await page.getByRole('menuitem', { name: 'Slice only' }).click();
};

describe('the workspace’s Preview', () => {
  it('opens once the plate is sliced, with the slice’s figures in the status line', async () => {
    const { api, props } = workspace();
    await page.viewport(1440, 900);
    await render(PreparePanel, { props });
    await expect.element(status()).toMatchTextContent('1 part');
    await expect.element(mode('Preview')).toBeDisabled();

    await sliceOnly();
    await expect
      .element(page.getByRole('slider', { name: 'Top layer' }))
      .toHaveAttribute('aria-valuemax', '10');
    await expect
      .element(mode('Preview'))
      .toHaveAttribute('aria-checked', 'true');
    await expect.element(status()).toMatchTextContent('10 layers');
    await expect.element(status()).toMatchTextContent('0.27 g');
    await expect.element(status()).not.toMatchTextContent('1 part');
    // The tools that change the plate leave the bar.
    await expect
      .element(page.getByRole('button', { name: 'Add' }))
      .not.toBeInTheDocument();
    expect(api.open).toHaveBeenCalledWith(
      'local',
      'sliced/cube.gcode',
      expect.any(AbortSignal),
    );
  });

  it('opens after a print is sent', async () => {
    const { props } = workspace();
    await page.viewport(1440, 900);
    await render(PreparePanel, { props });
    const print = page.getByRole('button', { name: 'Print', exact: true });
    await expect.element(print).toBeEnabled();
    await print.click();
    await expect.element(page.getByText('Printing on Henry')).toBeVisible();
    await expect
      .element(mode('Preview'))
      .toHaveAttribute('aria-checked', 'true');
  });

  it('marks the slice out of date when the plate changes, and slices again from there', async () => {
    const { api, props } = workspace();
    await page.viewport(1440, 900);
    await render(PreparePanel, { props });
    await expect.element(status()).toMatchTextContent('1 part');
    await sliceOnly();
    await expect.element(status()).toMatchTextContent('10 layers');

    // The plate's keys do nothing while the Preview is shown.
    await userEvent.keyboard('{Delete}');
    await mode('Prepare').click();
    await expect.element(status()).toMatchTextContent('1 part');

    await userEvent.keyboard('r');
    await expect
      .element(mode('Preview'))
      .toHaveAccessibleDescription('The plate changed after this slice.');
    await mode('Preview').click();
    await expect
      .element(
        page.getByText(/The preview shows the G-code of the plate as it was/u),
      )
      .toBeVisible();
    expect(api.open).toHaveBeenCalledOnce();

    await page.getByRole('button', { name: 'Slice again' }).click();
    await expect
      .element(page.getByRole('button', { name: 'Slice again' }))
      .not.toBeInTheDocument();
    expect(api.submit).toHaveBeenCalledTimes(2);
    expect(api.open).toHaveBeenCalledTimes(2);
    await expect.element(mode('Preview')).not.toHaveAccessibleDescription();
  });

  it('shows the new slice when a download slices a changed plate again', async () => {
    const { api, props } = workspace();
    // The download saves a file through a link; the test keeps the page.
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(
      () => undefined,
    );
    await page.viewport(1440, 900);
    await render(PreparePanel, { props });
    await expect.element(status()).toMatchTextContent('1 part');
    await sliceOnly();
    await expect.element(status()).toMatchTextContent('10 layers');
    await mode('Prepare').click();
    await userEvent.keyboard('r');
    await mode('Preview').click();
    await expect
      .element(page.getByRole('button', { name: 'Slice again' }))
      .toBeVisible();

    await page
      .getByRole('button', { name: 'More ways to finish the plate' })
      .click();
    await page.getByRole('menuitem', { name: 'Download G-code' }).click();
    await expect.poll(() => api.submit).toHaveBeenCalledTimes(2);
    // The warning goes only because the job on show is the new one.
    await expect
      .element(page.getByRole('button', { name: 'Slice again' }))
      .not.toBeInTheDocument();
    expect(api.open).toHaveBeenCalledTimes(2);
    await expect
      .element(page.getByRole('slider', { name: 'Top layer' }))
      .toBeVisible();
    vi.restoreAllMocks();
  });

  it('shows the new slice when the download after it fails', async () => {
    const { api, props } = workspace({
      download: () =>
        Promise.reject(
          Object.assign(new Error('The storage refused the file'), {
            code: 'core.storage/NOT_FOUND',
          }),
        ),
    });
    await page.viewport(1440, 900);
    await render(PreparePanel, { props });
    await expect.element(status()).toMatchTextContent('1 part');
    await sliceOnly();
    await expect.element(status()).toMatchTextContent('10 layers');
    await mode('Prepare').click();
    await userEvent.keyboard('r');
    await mode('Preview').click();
    await expect
      .element(page.getByRole('button', { name: 'Slice again' }))
      .toBeVisible();

    await page
      .getByRole('button', { name: 'More ways to finish the plate' })
      .click();
    await page.getByRole('menuitem', { name: 'Download G-code' }).click();
    await expect
      .element(page.getByText('core.storage/NOT_FOUND'))
      .toBeVisible();
    await expect.poll(() => api.submit).toHaveBeenCalledTimes(2);
    await expect
      .element(page.getByRole('button', { name: 'Slice again' }))
      .not.toBeInTheDocument();
    expect(api.open).toHaveBeenCalledTimes(2);
  });

  it('reads the slice once, however often the switch is pressed', async () => {
    const { api, props } = workspace();
    await page.viewport(1440, 900);
    await render(PreparePanel, { props });
    await expect.element(status()).toMatchTextContent('1 part');
    await sliceOnly();
    await expect.element(status()).toMatchTextContent('10 layers');
    for (let round = 0; round < 3; round += 1) {
      await mode('Prepare').click();
      await mode('Preview').click();
    }
    await expect.element(status()).toMatchTextContent('10 layers');
    expect(api.open).toHaveBeenCalledOnce();
  });

  it('stops reading a slice and stops its worker when asked', async () => {
    const terminate = vi.spyOn(Worker.prototype, 'terminate');
    const { props } = workspace({
      // A file that never ends: the read waits until it is stopped.
      open: () =>
        Promise.resolve(
          new ReadableStream<Uint8Array>({
            start(controller) {
              controller.enqueue(new TextEncoder().encode('G28\n'));
            },
          }),
        ),
    });
    await page.viewport(1440, 900);
    await render(PreparePanel, { props });
    await expect.element(status()).toMatchTextContent('1 part');
    await sliceOnly();
    await page.getByRole('button', { name: 'Stop' }).click();
    await expect
      .element(page.getByText('Reading the G-code was stopped.'))
      .toBeVisible();
    expect(terminate).toHaveBeenCalled();
    vi.restoreAllMocks();
  });
});
