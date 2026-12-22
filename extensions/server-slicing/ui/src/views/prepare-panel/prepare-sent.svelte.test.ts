// What becomes of a print once Print is pressed: the card that leads to the
// printer, and the print that goes on when its page is left.
import { toast, Toaster } from '@prusa/connect-ui/primitives';
import type { Device } from '@prusa/connect-ui/domain';
import { afterEach, describe, expect, it, vi, type Mock } from 'vitest';
import { page } from 'vitest/browser';
import { render } from 'vitest-browser-svelte';

import type { Job } from '../../api';
import { t } from '../../test/fakes';
import { OwnPresetServer } from '../../test/presets';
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

const status = () => page.getByTestId('plate-status');
const card = () => page.getByTestId('print-card');

/** A workspace whose slicing job the test ends. */
const workspace = async (more: Pick<PrepareApi, 'signedIn'> = {}) => {
  let answer: (job: Job) => void = () => undefined;
  const api = {
    ...testPrepare,
    ownPresets: new OwnPresetServer(),
    job: vi.fn(
      (_id: string, signal: AbortSignal) =>
        new Promise<Job>((resolve, reject) => {
          answer = resolve;
          // As the client does, a request ends with its signal.
          signal.addEventListener('abort', () => {
            reject(new Error('aborted'));
          });
        }),
    ),
    print: vi.fn(testPrepare.print),
    cancel: vi.fn(testPrepare.cancel),
    enqueue: vi.fn(testPrepare.enqueue),
    ...more,
  };
  let devices = $state.raw<readonly Device[]>([henry, charlie, xl]);
  await page.viewport(1440, 900);
  await render(Toaster);
  const screen = await render(PreparePanel, {
    props: {
      api,
      hasSlicer: true,
      get devices() {
        return devices;
      },
      remember: memory(),
      source: 'local:parts/bracket.stl',
      t,
    },
  });
  await expect.element(status()).toMatchTextContent('1 part');
  return {
    api,
    screen,
    answer: (job: Job) => {
      answer(job);
    },
    fleet: (next: readonly Device[]) => {
      devices = next;
    },
  };
};

/** Presses Print and waits until the page reads the job it is sliced as. */
const startPrint = async (api: { job: Mock }): Promise<void> => {
  await page.getByRole('button', { name: 'Print', exact: true }).click();
  await expect
    .poll(() => api.job.mock.calls.length, { timeout: 5000 })
    .toBeGreaterThan(0);
};

const settled = () => new Promise((resolve) => setTimeout(resolve, 150));

afterEach(() => {
  toast.dismiss();
});

describe('the card of a print just started', () => {
  it('says where the plate went, follows it and leads to the printer', async () => {
    const { api, answer, fleet } = await workspace();
    await startPrint(api);
    answer(slicedJob);
    await expect.element(card()).toMatchTextContent('Printing on Henry');
    await expect
      .element(card())
      .toMatchTextContent('Sending the file to the printer');
    await expect
      .element(card().getByRole('link', { name: 'Watch print' }))
      .toHaveAttribute('href', '/printers/henry');
    // The sentence is said once, not on a notice beside the card too.
    expect(page.getByText('Printing on Henry').elements()).toHaveLength(1);

    fleet([
      {
        ...henry,
        state: { ...henry.state, '/state': 'PRINTING' },
        job: {
          device_job_id: '7',
          display_name: 'bracket.gcode',
          id: 'job-7',
          path: 'usb/bracket.gcode',
          progress: 12,
          running: true,
          state: 'PRINTING',
          time_remaining_ms: 3_600_000,
        },
      },
      charlie,
      xl,
    ]);
    await expect.element(card()).toMatchTextContent('12%');
    await expect
      .element(card().getByRole('progressbar'))
      .toHaveAttribute('aria-valuenow', '12');
    await expect.element(card()).toMatchTextContent('left');

    await card().getByRole('button', { name: 'Dismiss' }).click();
    await expect.element(card()).not.toBeInTheDocument();
    await expect
      .element(page.getByText('Printing on Henry'))
      .not.toBeInTheDocument();
  });
});

describe('a print whose page is left', () => {
  it('goes on, and says so where the person is', async () => {
    const { api, screen, answer } = await workspace();
    await startPrint(api);
    await screen.unmount();
    await expect
      .element(page.getByText('The plate still goes to Henry'))
      .toBeVisible();
    expect(api.cancel).not.toHaveBeenCalled();

    answer(slicedJob);
    await expect.poll(() => api.print.mock.calls.length).toBe(1);
    expect(api.print.mock.calls[0]?.[0].deviceId).toBe('henry');
    await expect.element(page.getByText('Printing on Henry')).toBeVisible();
    await expect
      .element(page.getByRole('button', { name: 'Watch print' }))
      .toBeVisible();
    await expect
      .element(page.getByText('The plate still goes to Henry'))
      .not.toBeInTheDocument();
  });

  it('is taken back from there, before anything reaches the printer', async () => {
    const { api, screen, answer } = await workspace();
    await startPrint(api);
    await screen.unmount();
    await page.getByRole('button', { name: 'Cancel print' }).click();
    await expect.poll(() => api.cancel.mock.calls.length).toBe(1);
    answer(slicedJob);
    await expect
      .element(page.getByText('Nothing was printed on Henry'))
      .toBeVisible();
    expect(api.print).not.toHaveBeenCalled();
  });

  it('stops when the printer has started something else meanwhile', async () => {
    const { api, screen, answer, fleet } = await workspace();
    await startPrint(api);
    await screen.unmount();
    fleet([
      { ...henry, state: { ...henry.state, '/state': 'PRINTING' } },
      charlie,
      xl,
    ]);
    answer(slicedJob);
    await expect
      .element(page.getByText('Nothing was printed on Henry'))
      .toBeVisible();
    expect(api.print).not.toHaveBeenCalled();
  });

  it('ends with the session of the person who asked for it', async () => {
    const session = new AbortController();
    const { api, screen, answer } = await workspace({
      signedIn: session.signal,
    });
    await startPrint(api);
    await screen.unmount();
    session.abort();
    answer(slicedJob);
    await settled();
    expect(api.print).not.toHaveBeenCalled();
    await expect
      .element(page.getByText('Nothing was printed on Henry'))
      .not.toBeInTheDocument();
  });

  it('leaves nothing running when only a slice was asked for', async () => {
    const { api, screen, answer } = await workspace();
    await page.getByRole('button', { name: 'Slice', exact: true }).click();
    await expect.poll(() => api.job.mock.calls.length).toBeGreaterThan(0);
    await screen.unmount();
    answer({ ...placedJob, state: 'running', revision: 2 });
    await settled();
    expect(api.job.mock.calls.length).toBe(1);
    // The server stops the job too, which nobody would follow any more.
    expect(api.cancel).toHaveBeenCalledTimes(1);
    await expect
      .element(page.getByText('The plate still goes to Henry'))
      .not.toBeInTheDocument();
  });
});
