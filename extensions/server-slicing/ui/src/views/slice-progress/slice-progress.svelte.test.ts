import { describe, expect, it, vi } from 'vitest';
import { page, userEvent } from 'vitest/browser';
import { render } from 'vitest-browser-svelte';

import { t } from '../../test/fakes';
import SliceProgress from './slice-progress.svelte';

const slicing = {
  state: 'running' as const,
  stage: 'slicing' as const,
  percent: 45,
  step: 'Making infill',
};

describe('the progress of a slice', () => {
  it('names the stage, shows the percent on the bar and the slicer’s words', async () => {
    await render(SliceProgress, { slicing, t, onCancel: () => undefined });

    const bar = page.getByRole('progressbar', { name: 'Slicing' });
    await expect.element(bar).toHaveAttribute('aria-valuenow', '45');
    await expect.element(page.getByText('45%')).toBeVisible();
    await expect.element(page.getByText('Making infill')).toBeVisible();
    // The stage alone is announced, not each percent.
    await expect.element(page.getByRole('status')).toHaveTextContent('Slicing');
  });

  it('has no reading before PrusaSlicer runs, and a full bar once the G-code is written', async () => {
    const shown = await render(SliceProgress, {
      slicing: { ...slicing, stage: 'preparing', percent: 0 },
      t,
      onCancel: () => undefined,
    });
    const bar = page.getByRole('progressbar');
    await expect.element(bar).not.toHaveAttribute('aria-valuenow');
    await expect
      .element(page.getByRole('status'))
      .toHaveTextContent('Preparing the project');
    await expect
      .element(page.getByText('Making infill'))
      .not.toBeInTheDocument();

    await shown.rerender({
      slicing: { ...slicing, stage: 'writing', percent: 100 },
    });
    await expect.element(bar).toHaveAttribute('aria-valuenow', '100');
  });

  it('says a queued job waits', async () => {
    await render(SliceProgress, {
      slicing: {
        state: 'queued',
        stage: undefined,
        percent: undefined,
        step: undefined,
      },
      t,
      onCancel: () => undefined,
    });
    await expect
      .element(page.getByRole('status'))
      .toHaveTextContent('Waiting for the slicer');
  });

  it('cancels from the button, by pointer and by keyboard, until the job is stopping', async () => {
    const onCancel = vi.fn();
    const shown = await render(SliceProgress, { slicing, t, onCancel });
    const cancel = page.getByRole('button', { name: 'Cancel slicing' });

    await userEvent.tab();
    await expect.element(cancel).toHaveFocus();
    await userEvent.keyboard('{Enter}');
    expect(onCancel).toHaveBeenCalledTimes(1);

    await cancel.click();
    expect(onCancel).toHaveBeenCalledTimes(2);

    await shown.rerender({ slicing: { ...slicing, stage: 'stopping' } });
    await expect.element(cancel).toBeDisabled();
    await expect
      .element(page.getByRole('status'))
      .toHaveTextContent('Stopping');
  });
});
