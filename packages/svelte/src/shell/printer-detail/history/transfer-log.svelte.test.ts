import { describe, expect, it } from 'vitest';
import { page } from 'vitest/browser';
import { render } from 'vitest-browser-svelte';

import { expectNoViolations } from '../../../test/axe';
import { expectTablesFit, shown } from '../../../test/table-fit';
import TransferLog from './transfer-log.svelte';

const CANCELLED = {
  transferId: 't1',
  storage: 'local',
  source: 'bracket.gcode',
  path: 'usb/bracket.gcode',
  bytesTotal: 31_457_346,
  bytesSent: 50_242,
  state: 'cancelled',
  reason: 'the caller stopped waiting',
  startedAt: '2026-09-23T10:00:00.000Z',
  endedAt: '2026-09-23T10:00:02.000Z',
};

describe('TransferLog', () => {
  // A send that stopped part way is what a person comes here to explain: the
  // file, how it ended, how far it got and why.
  it('draws a cancelled transfer with its state, its bytes and its reason', async () => {
    await render(TransferLog, {
      props: { source: { rows: [CANCELLED], loaded: true, error: undefined } },
    });

    await expect.element(page.getByText('bracket.gcode')).toBeVisible();
    await expect.element(page.getByText('Cancelled')).toBeVisible();
    expect(shown('the caller stopped waiting')).toHaveLength(1);
    expect(shown(/ of /u)).toHaveLength(1);
  });

  // The reason a printer gives can start with a code, one long word.
  const REFUSED = {
    ...CANCELLED,
    transferId: 't2',
    path: `usb/${'reinforced'.repeat(6)}.gcode`,
    state: 'interrupted',
    reason:
      'core.printer/CAPABILITY_NOT_SUPPORTED: the printer does not have that capability',
  };

  it('fits its pane in every window', async () => {
    const { container } = await render(TransferLog, {
      props: {
        source: { rows: [REFUSED, CANCELLED], loaded: true, error: undefined },
      },
    });

    await expectTablesFit(container);
  });

  it.each([390, 1200])(
    'says all of a transfer once in a window of %i',
    async (width) => {
      await page.viewport(width, 900);
      const { container } = await render(TransferLog, {
        props: {
          source: { rows: [CANCELLED], loaded: true, error: undefined },
        },
      });

      for (const text of [
        /2026/,
        'bracket.gcode',
        'Cancelled',
        / of /,
        'the caller stopped waiting',
      ])
        expect(shown(text), String(text)).toHaveLength(1);
      await expectNoViolations(container);
    },
  );

  it('says nothing was sent where the printer has no transfer', async () => {
    await render(TransferLog, {
      props: { source: { rows: [], loaded: true, error: undefined } },
    });

    await expect
      .element(page.getByText('No file was sent to this printer'))
      .toBeVisible();
  });

  // The store keeps the rows of an earlier read when a later one fails.
  it('draws a failed read beside the rows it already had', async () => {
    await render(TransferLog, {
      props: {
        source: {
          rows: [CANCELLED],
          loaded: true,
          error: {
            code: 'core.transport/NETWORK',
            status: undefined,
            params: {},
            message: 'the server could not be reached',
            traceId: undefined,
          },
        },
      },
    });

    await expect.element(page.getByRole('alert')).toBeVisible();
    await expect.element(page.getByText('bracket.gcode')).toBeVisible();
  });

  // A state a later build adds is shown as the server spelled it.
  it('draws a state it does not know as the server spelled it', async () => {
    await render(TransferLog, {
      props: {
        source: {
          rows: [{ ...CANCELLED, state: 'paused', reason: undefined }],
          loaded: true,
          error: undefined,
        },
      },
    });

    await expect.element(page.getByText('paused')).toBeVisible();
  });
});
