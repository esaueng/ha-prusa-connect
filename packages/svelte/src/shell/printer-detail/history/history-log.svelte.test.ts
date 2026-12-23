import { describe, expect, it } from 'vitest';
import { page } from 'vitest/browser';
import { render } from 'vitest-browser-svelte';

import { expectNoViolations } from '../../../test/axe';
import { expectTablesFit, shown } from '../../../test/table-fit';
import HistoryLog from './history-log.svelte';

const event = (type: string, sequence = 0) => ({
  epoch: 'e1',
  sequence,
  type,
  at: '2026-12-22T19:44:00.000Z',
  origin: 'printer',
  payload: {},
});

describe('HistoryLog', () => {
  // A type this build has no words for is drawn as the server spelled it.
  it('fits its pane in every window', async () => {
    const { container } = await render(HistoryLog, {
      props: {
        rows: [
          event('com.prusa.connect.device.connected'),
          event('com.prusa.connect.device.a_type_of_a_later_build.changed', 1),
        ],
        more: false,
      },
    });

    await expectTablesFit(container);
  });

  it.each([280, 390])(
    'says once when an event was in a window of %i',
    async (width) => {
      await page.viewport(width, 900);
      const { container } = await render(HistoryLog, {
        props: {
          rows: [event('com.prusa.connect.device.connected')],
          more: false,
        },
      });

      expect(shown(/2026/)).toHaveLength(1);
      await expectNoViolations(container);
    },
  );
});
