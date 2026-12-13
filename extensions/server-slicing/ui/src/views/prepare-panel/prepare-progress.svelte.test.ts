import { describe, expect, it, vi } from 'vitest';
import { page, userEvent } from 'vitest/browser';
import { formatDuration } from '@prusa/connect-ui/i18n';
import { render } from 'vitest-browser-svelte';

import type { Job } from '../../api';
import { t } from '../../test/fakes';
import { OwnPresetServer } from '../../test/presets';
import { AUTO_SLICE_MS } from '../../plate/auto-slice.svelte';
import type { PrepareApi } from './prepare-api';
import {
  charlie,
  henry,
  memory,
  placedJob,
  slicedJob,
  testPrepare,
  xl,
} from './prepare-fixtures';
import PreparePanel from './prepare-panel.svelte';

/** A server whose job reads wait until the test answers them. */
const heldJobs = () => {
  const waiting: ((job: Job) => void)[] = [];
  const api = {
    ...testPrepare,
    ownPresets: new OwnPresetServer(),
    submit: vi.fn(() => Promise.resolve({ ...placedJob, revision: 1 })),
    job: vi.fn(
      (_id: string, signal: AbortSignal) =>
        new Promise<Job>((resolve, reject) => {
          waiting.push(resolve);
          signal.addEventListener('abort', () => {
            reject(new Error('aborted'));
          });
        }),
    ),
    cancel: vi.fn(() =>
      Promise.resolve<Job>({
        ...placedJob,
        state: 'running',
        stage: 'stopping',
        revision: 9,
      }),
    ),
  } satisfies PrepareApi;
  const answer = async (job: Job) => {
    await expect.poll(() => waiting.length).toBeGreaterThan(0);
    waiting.shift()?.(job);
  };
  return { api, answer };
};

const props = (api: PrepareApi, more: Record<string, unknown> = {}) => ({
  api,
  hasSlicer: true,
  devices: [henry, charlie, xl],
  remember: memory(),
  source: 'local:parts/bracket.stl',
  t,
  ...more,
});

const status = () => page.getByTestId('plate-status');
const card = () => page.getByTestId('slice-progress');

const sliceOnly = async (): Promise<void> => {
  await page
    .getByRole('button', { name: 'More ways to finish the plate' })
    .click();
  await page.getByRole('menuitem', { name: 'Slice only' }).click();
};

describe('the progress of a slice on the plate', () => {
  it('shows the stage and percent while the job runs, and cancels it', async () => {
    const { api, answer } = heldJobs();
    await page.viewport(1440, 900);
    await render(PreparePanel, { props: props(api) });
    await expect.element(status()).toMatchTextContent('1 part');

    await sliceOnly();
    await answer({
      ...placedJob,
      state: 'running',
      stage: 'slicing',
      progress: 45,
      step: 'Making infill',
      revision: 4,
    });
    await expect.element(card()).toBeVisible();
    await expect
      .element(card().getByRole('progressbar'))
      .toHaveAttribute('aria-valuenow', '45');
    await expect.element(card()).toMatchTextContent('Making infill');

    await card().getByRole('button', { name: 'Cancel slicing' }).click();
    expect(api.cancel).toHaveBeenCalledWith(
      'placed-job',
      expect.any(AbortSignal),
    );
    await expect.element(card()).toMatchTextContent('Stopping');

    await answer({ ...placedJob, state: 'canceled', revision: 10 });
    await expect.element(card()).not.toBeInTheDocument();
    await expect.element(page.getByText('Slicing canceled')).toBeVisible();
    // A canceled slice opens no Preview and shows no fault.
    expect(page.getByRole('alert').elements()).toHaveLength(0);
  });

  it('slices on its own once switched on, and keeps the switch', async () => {
    const { api, answer } = heldJobs();
    const remember = memory();
    await page.viewport(1440, 900);
    await render(PreparePanel, { props: props(api, { remember }) });
    await expect.element(status()).toMatchTextContent('1 part');

    // Off by default: the plate waits for a press.
    await new Promise((resolve) => setTimeout(resolve, AUTO_SLICE_MS + 200));
    expect(api.submit).not.toHaveBeenCalled();

    await page
      .getByRole('button', { name: 'More ways to finish the plate' })
      .click();
    const auto = page.getByRole('menuitemcheckbox', {
      name: 'Slice automatically',
    });
    await expect.element(auto).toHaveAttribute('aria-checked', 'false');
    await auto.click();
    await expect.element(auto).toHaveAttribute('aria-checked', 'true');
    await userEvent.keyboard('{Escape}');
    expect(remember.read('plate.autoSlice')).toBe('on');

    await expect
      .poll(() => api.submit.mock.calls.length, { timeout: AUTO_SLICE_MS * 3 })
      .toBe(1);
    await answer({ ...slicedJob, revision: 3 });
    // The time of the slice shows on Print, and the page stays in Prepare.
    await expect
      .element(page.getByTestId('print-button'))
      .toMatchTextContent(formatDuration(12_300));
    await expect
      .element(page.getByRole('radio', { name: 'Prepare' }))
      .toBeChecked();
  });
});
