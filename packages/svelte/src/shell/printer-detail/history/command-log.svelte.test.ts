import { describe, expect, it } from 'vitest';
import { page } from 'vitest/browser';
import { render } from 'vitest-browser-svelte';

import type { CommandRecord } from '../../../data';
import { expectNoViolations } from '../../../test/axe';
import { expectTablesFit, shown } from '../../../test/table-fit';
import CommandLog from './command-log.svelte';
import type { CommandLogSource } from './types';

const RECORD: CommandRecord = {
  command_id: 'command-1',
  verb: 'core.command.set_nozzle_temperature',
  origin: 'user:alice',
  auth_type: 'user',
  auth_id: 'operator-of-the-print-farm',
  ok: false,
  status: 'failed',
  fault_code: 'core.printer/CAPABILITY_NOT_SUPPORTED',
  elapsed_ms: 840,
  requested_at: '2026-09-23T10:00:00.000Z',
  settled_at: '2026-09-23T10:00:01.000Z',
};

const source: CommandLogSource = {
  rows: [RECORD],
  loading: false,
  loaded: true,
  error: undefined,
  more: false,
  record: () => undefined,
  recordError: () => undefined,
  load: () => Promise.resolve(),
  loadMore: () => Promise.resolve(),
  open: () => Promise.resolve(),
  abort: () => undefined,
};

describe('CommandLog', () => {
  it('fits its pane in every window, with a row open too', async () => {
    const { container } = await render(CommandLog, { props: { source } });
    await expectTablesFit(container);

    await page
      .getByRole('button', { name: /details|Show/i })
      .first()
      .click();
    await expect.element(page.getByText(RECORD.command_id)).toBeVisible();
    await expectTablesFit(container);
  });

  it.each([280, 390, 1200])(
    'says when, what, how it ended and how long it took in a window of %i',
    async (width) => {
      await page.viewport(width, 900);
      const { container } = await render(CommandLog, { props: { source } });

      for (const text of [/2026/, /nozzle temperature/i, 'Failed', /840/])
        expect(shown(text), String(text)).toHaveLength(1);
      await expectNoViolations(container);
    },
  );
});
