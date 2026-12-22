import { beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import { page, userEvent } from 'vitest/browser';
import { render } from 'vitest-browser-svelte';

import { START_PRINT_VERB } from '../../data/services/print';
import {
  type Device,
  type PrintOutcome,
  type PrintRequest,
  STATE_PATH,
} from '../../domain';
import { expectNoViolations } from '../../test/axe';
import { fakeDevice } from '../../test/fakes';
import { expectListingFits } from '../../test/listing-fit';
import {
  jobsRead,
  nothingPrinted,
  readRefused,
  remembering,
  stillReading,
} from './fixtures';
import JobsScreen from './jobs-screen.svelte';
import type { JobsSource } from './types';

/** The send button, which names how many printers it sends to once one is ticked. */
const PRINT = /^Print( on \d+ printers?)?$/;

/** The printer that ran the first two prints, in the state a test names. */
const rack = (state: string): Device => ({
  ...fakeDevice('prn-rack-3', 'MK4S, print farm rack 3'),
  capabilities: [START_PRINT_VERB],
  state: { [STATE_PATH]: state },
});

const outcome = (ok: boolean): PrintOutcome => ({
  commandId: 'cmd-1',
  faultCode: ok ? undefined : 'core.printer/COMMAND_REFUSED',
  machineReason: ok ? undefined : 'the printer said no',
  ok,
  path: '/usb/Bracket_Left_Reinforced_v4_FINAL.gcode',
  transferId: undefined,
});

/** Five rows a page, so twelve prints make a pager worth pressing. */
const store = remembering({ pageSize: 5 });

/** The file link leading the first row of the table. */
const firstTableHref = (): string | null =>
  document
    .querySelector<HTMLAnchorElement>('[data-slot="table-body"] a')
    ?.getAttribute('href') ?? null;

const dataRows = (): NodeListOf<HTMLElement> =>
  document.querySelectorAll<HTMLElement>('[data-slot="data-row"]');

const panel = (): HTMLElement | null =>
  document.querySelector<HTMLElement>('[data-slot="popover-content"]');

/**
 * A panel stays open after a pick, so it is shut before the next one opens.
 * The column's sort button shares the facet's name, so the trigger is the
 * button of that name outside the table.
 */
const inPanel = async (trigger: string, value: string): Promise<void> => {
  const button = page
    .getByRole('button', { name: new RegExp(`^${trigger}`) })
    .elements()
    .find((node) => node.closest('table') === null);
  if (button === undefined) throw new Error(`no ${trigger} facet`);
  await page.elementLocator(button).click();
  await expect.poll(panel).not.toBeNull();
  const surface = panel();
  if (surface === null) throw new Error('no panel opened');

  await page
    .elementLocator(surface)
    .getByRole('button', { name: new RegExp(value) })
    .click();
  await userEvent.keyboard('{Escape}');
  await expect.poll(panel).toBeNull();
};

/** Opens one row's kebab, which both row tiers draw at the end of the row. */
const menu = async (fileName: string): Promise<void> => {
  await page.getByRole('button', { name: `Actions for ${fileName}` }).click();
};

const header = (name: string) =>
  page.getByRole('columnheader', { name: new RegExp(name) });

/** The heads drawn over the columns. The picture and the actions have none. */
const heads = (): string[] =>
  page
    .getByRole('columnheader')
    .elements()
    .filter((head) => !head.classList.contains('sr-only'))
    .map((head) => head.textContent.trim());

const LONG_FILE = 'enclosure_frame_final_v6_verified_assembly_left.gcode';
const UNBROKEN_FILE = 'enclosureframefinalverifiedassemblyleftsupport.gcode';

/** The same prints, with no place to break the longest names at. */
const unbroken = (): JobsSource => {
  const read = jobsRead();

  return {
    ...read,
    printers: read.printers.map((printer) => ({
      ...printer,
      name: 'PrusaXLMultiToolWorkshopLeftBenchRow',
      jobs: printer.jobs?.map((job) =>
        job.display_name === LONG_FILE
          ? { ...job, display_name: UNBROKEN_FILE }
          : job,
      ),
    })),
  };
};

describe('JobsScreen', () => {
  // Wide enough for the seven columns the table's container query asks for.
  beforeEach(async () => {
    await page.viewport(1400, 900);
  });

  it("names itself and draws every printer's prints as one list", async () => {
    await render(JobsScreen, { props: { jobs: jobsRead(), store } });

    await expect
      .element(page.getByRole('heading', { level: 1 }))
      .toHaveTextContent('Jobs');
    await expect
      .element(page.getByText(/Page 1 of 3 . showing 5 of 12/))
      .toBeVisible();
  });

  it('opens on the newest print and reorders on a header', async () => {
    await render(JobsScreen, { props: { jobs: jobsRead(), store } });

    await expect
      .element(header('Started'))
      .toHaveAttribute('aria-sort', 'descending');
    await expect
      .element(header('Duration'))
      .toHaveAttribute('aria-sort', 'none');
    expect(firstTableHref()).toBe('/jobs/prn-rack-3%3A42');

    // A press on the sorted header reverses it, and the oldest print leads.
    await page.getByRole('button', { name: 'Started', exact: true }).click();
    await expect
      .element(header('Started'))
      .toHaveAttribute('aria-sort', 'ascending');
    await expect.poll(firstTableHref).toBe('/jobs/prn-mk3s%3A89');

    // The other header takes the order ascending, and a second press reverses
    // it, longest first.
    await page.getByRole('button', { name: 'Duration', exact: true }).click();
    await expect
      .element(header('Duration'))
      .toHaveAttribute('aria-sort', 'ascending');
    await page.getByRole('button', { name: 'Duration', exact: true }).click();
    await expect
      .element(header('Duration'))
      .toHaveAttribute('aria-sort', 'descending');
    await expect
      .element(header('Started'))
      .toHaveAttribute('aria-sort', 'none');
    await expect.poll(firstTableHref).toBe('/jobs/prn-rack-3%3A40');
  });

  it('narrows by file name and returns to the first page', async () => {
    await render(JobsScreen, { props: { jobs: jobsRead(), store } });

    await page.getByRole('button', { name: 'Next' }).click();
    await expect.element(page.getByText(/Page 2 of 3/)).toBeVisible();

    await page.getByRole('searchbox', { name: 'Search prints' }).fill('benchy');

    await expect
      .element(page.getByText(/Page 1 of 1 . showing 2 of 2/))
      .toBeVisible();
    await expect
      .element(page.getByRole('button', { name: 'Next' }))
      .toBeDisabled();
  });

  it('says a filter hid the list rather than that nothing has printed', async () => {
    await render(JobsScreen, { props: { jobs: jobsRead(), store } });

    await inPanel('Printer', 'MINI\\+');
    await page
      .getByRole('searchbox', { name: 'Search prints' })
      .fill('bracket');

    await expect
      .element(page.getByText('No prints match these filters'))
      .toBeVisible();
    expect(page.getByText('No prints yet').query()).toBe(null);
  });

  it('puts a column away in both views at once', async () => {
    await render(JobsScreen, { props: { jobs: jobsRead(), store } });

    await expect.element(header('Started')).toBeVisible();
    await inPanel('Fields', 'Started');

    expect(header('Started').query()).toBe(null);
    await expect
      .element(page.getByRole('button', { name: 'Fields, 1 hidden' }))
      .toBeInTheDocument();

    // The same choice in the stacked rows.
    await page.getByRole('radio', { name: 'Rows' }).click();
    await expect.poll(() => page.getByRole('table').query()).toBe(null);
    expect(dataRows()).toHaveLength(5);
    expect(dataRows()[0]?.textContent).not.toContain('2026');
  });

  // Rows already are the narrow layout, so a table that turned into rows on a
  // narrow screen would leave the two views looking the same.
  it('keeps the table on a phone', async () => {
    await page.viewport(420, 900);
    await render(JobsScreen, { props: { jobs: jobsRead(), store } });

    await expect
      .element(page.getByRole('radio', { name: 'Table' }))
      .toHaveAttribute('aria-checked', 'true');
    await expect.element(page.getByRole('table')).toBeVisible();

    await page.getByRole('radio', { name: 'Rows' }).click();
    await expect.poll(() => page.getByRole('table').query()).toBe(null);
    expect(dataRows()[0]?.querySelector('a')?.getAttribute('href')).toBe(
      '/jobs/prn-rack-3%3A42',
    );
  });

  it('fits the pane from a large phone to a laptop', async () => {
    const { container } = await render(JobsScreen, {
      props: { jobs: unbroken(), store },
    });

    await expectListingFits(container, UNBROKEN_FILE);
  });

  it('shows a long name whole where a line has no room for it', async () => {
    const { container } = await render(JobsScreen, {
      props: { jobs: jobsRead(), store },
    });
    const name = [
      ...container.querySelectorAll('[data-slot="clipped-name"]'),
    ].find((each) => each.textContent === LONG_FILE)!;
    // The name without its last letters: one box where it is clipped, and one
    // for each line it runs over.
    const lines = () => name.firstElementChild!.getClientRects().length;

    expect(lines()).toBe(1);

    // The smallest phone, a tablet and a small laptop.
    for (const width of [360, 560, 1100]) {
      await page.viewport(width, 900);
      const scroller = container.querySelector('table')!.parentElement!;

      expect.soft(lines(), `a window of ${String(width)}`).toBeGreaterThan(1);
      expect
        .soft(scroller.scrollWidth, `a window of ${String(width)}`)
        .toBeLessThanOrEqual(scroller.clientWidth);
    }
  });

  it('draws the columns the pane has room for', async () => {
    await render(JobsScreen, { props: { jobs: jobsRead(), store } });
    const picture = () =>
      document
        .querySelector('tbody [data-slot="file-thumbnail"]')!
        .getClientRects().length > 0;

    for (const [width, pictured, columns] of [
      [310, false, ['File']],
      [420, false, ['File', 'State']],
      [560, true, ['File', 'State']],
      [620, true, ['File', 'State']],
      [680, true, ['File', 'State', 'Started']],
      [780, true, ['File', 'State', 'Started', 'Progress']],
      [900, true, ['File', 'State', 'Started', 'Duration', 'Progress']],
      [
        1100,
        true,
        ['File', 'Printer', 'State', 'Started', 'Duration', 'Progress'],
      ],
    ] as const) {
      await page.viewport(width, 900);
      expect.soft(heads(), `a window of ${String(width)}`).toEqual(columns);
      expect.soft(picture(), `a window of ${String(width)}`).toBe(pictured);

      // A head and the cells under it go together.
      const cells = [
        ...document.querySelectorAll('tbody tr:first-child td'),
      ].filter((cell) => cell.getClientRects().length > 0);
      expect
        .soft(cells, `a window of ${String(width)}`)
        .toHaveLength(columns.length + (pictured ? 2 : 1));

      // The state is in one place at a time.
      const states = [
        ...document.querySelectorAll(
          'tbody tr:first-child [data-slot="badge"]',
        ),
      ].filter((badge) => badge.getClientRects().length > 0);
      expect.soft(states, `a window of ${String(width)}`).toHaveLength(1);
    }
  });

  // The columns are the same in both windows, so nothing but the table itself
  // answers the narrower one.
  it('fits a narrower window after a column was resized', async () => {
    await page.viewport(585, 900);
    const { container } = await render(JobsScreen, {
      props: {
        jobs: jobsRead(),
        store: remembering({ fields: ['preview', 'file', 'state'] }),
      },
    });
    const scroller = container.querySelector('table')!.parentElement!;
    const handle = header('File').getByRole('button', {
      name: 'Resize column',
    });
    (handle.element() as HTMLButtonElement).focus();
    await userEvent.keyboard('{ArrowLeft}');

    await page.viewport(530, 900);
    await expect
      .poll(() => scroller.scrollWidth - scroller.clientWidth)
      .toBe(0);
  });

  it('has the state under the file where text is enlarged on a phone', async () => {
    document.documentElement.style.fontSize = '24px';
    onTestFinished(() => {
      document.documentElement.style.fontSize = '';
    });
    const { container } = await render(JobsScreen, {
      props: { jobs: jobsRead(), store },
    });
    const scroller = container.querySelector('table')!.parentElement!;
    const state = page.getByRole('table').getByText('Finished').first();

    // In the narrower one a badge on one line has no room either.
    for (const width of [360, 280]) {
      await page.viewport(width, 900);
      await expect.element(state).toBeVisible();
      expect(
        state
          .element()
          .closest('td')!
          .querySelector('[data-slot="clipped-name"]'),
      ).not.toBeNull();
      expect
        .soft(scroller.scrollWidth, `a window of ${String(width)}`)
        .toBeLessThanOrEqual(scroller.clientWidth);
    }

    await page.viewport(360, 900);
    await inPanel('Fields', 'State');
    await expect.poll(() => state.query()).toBeNull();
  });

  it('names the printer under the file until it has a column', async () => {
    await render(JobsScreen, { props: { jobs: jobsRead(), store } });
    const printer = page
      .getByRole('table')
      .getByRole('link', { name: 'MK4S, print farm rack 3' })
      .first();
    const nextToFile = () =>
      printer
        .element()
        .closest('td')!
        .querySelector('[data-slot="clipped-name"]') !== null;

    await page.viewport(900, 900);
    await expect.element(printer).toBeVisible();
    expect(nextToFile()).toBe(true);
    await expect
      .element(printer)
      .toHaveAttribute('href', expect.stringContaining('prn-rack-3'));

    await page.viewport(1100, 900);
    await expect.element(printer).toBeVisible();
    expect(nextToFile()).toBe(false);

    // Put away, it is gone from both places.
    await inPanel('Fields', 'Printer');
    await expect.poll(() => printer.query()).toBeNull();
    await page.viewport(900, 900);
    expect(printer.query()).toBeNull();
  });

  it('draws its own skeleton while the first answer is on its way', async () => {
    await render(JobsScreen, { props: { jobs: stillReading(), store } });

    await expect
      .element(page.getByRole('status', { name: 'Loading prints' }))
      .toBeVisible();
    // A filter set before the rows arrive still applies to them.
    await expect
      .element(page.getByRole('searchbox', { name: 'Search prints' }))
      .toBeVisible();
    expect(page.getByRole('table').query()).toBe(null);
    expect(page.getByText('No prints yet').query()).toBe(null);
  });

  it('says nothing has printed yet, and offers no filter to blame', async () => {
    await render(JobsScreen, { props: { jobs: nothingPrinted(), store } });

    await expect.element(page.getByText('No prints yet')).toBeVisible();
    expect(page.getByText('No prints match these filters').query()).toBe(null);
    expect(page.getByRole('searchbox', { name: 'Search prints' }).query()).toBe(
      null,
    );
  });

  it('draws the refusal the server gave rather than an empty list', async () => {
    await render(JobsScreen, { props: { jobs: readRefused(), store } });

    await expect
      .element(page.getByText('core.auth/ACCESS_DENIED'))
      .toBeVisible();
    expect(page.getByText('No prints yet').query()).toBe(null);
    expect(page.getByText('No prints match these filters').query()).toBe(null);
    expect(page.getByRole('table').query()).toBe(null);
  });

  it('opens the print dialog on the printer that ran the print', async () => {
    const sent: PrintRequest[] = [];
    const onPrinted = vi.fn();
    await render(JobsScreen, {
      props: {
        jobs: jobsRead(),
        store,
        devices: [rack('IDLE')],
        onPrint: (request: PrintRequest) => {
          sent.push(request);

          return Promise.resolve(outcome(true));
        },
        onPrinted,
      },
    });

    await menu('Bracket_Left_Reinforced_v4_FINAL.gcode');
    await page.getByRole('menuitem', { name: 'Print again' }).click();

    const dialog = page.getByRole('dialog');
    await expect
      .element(
        dialog.getByRole('checkbox', { name: /MK4S, print farm rack 3/ }),
      )
      .toBeChecked();
    await dialog.getByRole('button', { name: PRINT }).click();

    // The printer already holds the file, so nothing names a storage.
    expect(sent).toEqual([
      {
        deviceId: 'prn-rack-3',
        path: '/usb/Bracket_Left_Reinforced_v4_FINAL.gcode',
      },
    ]);
    await expect.poll(() => onPrinted.mock.calls).toEqual([[['prn-rack-3']]]);
  });

  // The rules are the print dialog's, so a printer with a part on its bed
  // is not sent the file and the reader is told why.
  it('does not send the file to a printer that cannot take it', async () => {
    const onPrint = vi.fn();
    await render(JobsScreen, {
      props: { jobs: jobsRead(), store, devices: [rack('FINISHED')], onPrint },
    });

    await menu('Bracket_Left_Reinforced_v4_FINAL.gcode');
    await page.getByRole('menuitem', { name: 'Print again' }).click();

    const dialog = page.getByRole('dialog');
    await expect
      .element(
        dialog.getByText('This printer has a finished print on its bed.'),
      )
      .toBeVisible();
    await expect
      .element(dialog.getByRole('button', { name: PRINT }))
      .toBeDisabled();
    expect(onPrint).not.toHaveBeenCalled();
  });

  it('shows the code of a print the printer refused', async () => {
    await render(JobsScreen, {
      props: {
        jobs: jobsRead(),
        store,
        devices: [rack('IDLE')],
        onPrint: () => Promise.resolve(outcome(false)),
      },
    });

    await menu('Bracket_Left_Reinforced_v4_FINAL.gcode');
    await page.getByRole('menuitem', { name: 'Print again' }).click();
    await page.getByRole('dialog').getByRole('button', { name: PRINT }).click();

    await expect
      .element(page.getByText('core.printer/COMMAND_REFUSED'))
      .toBeVisible();
  });

  // A print still running is not a print to start again.
  it('offers no Print again on a print that is still running', async () => {
    await render(JobsScreen, {
      props: {
        jobs: jobsRead(),
        store,
        devices: [rack('PRINTING')],
        onPrint: vi.fn(),
      },
    });

    await menu('Camera_Mount_Bracket_v3.gcode');
    await expect
      .element(page.getByRole('menuitem', { name: 'Open printer' }))
      .toBeVisible();
    expect(
      page.getByRole('menuitem', { name: /Print again/ }).elements(),
    ).toHaveLength(0);
  });

  // Nothing wired to take the row is the one case with no item at all.
  it('holds the printer link alone where nothing can send a file', async () => {
    await render(JobsScreen, { props: { jobs: jobsRead(), store } });

    await menu('Bracket_Left_Reinforced_v4_FINAL.gcode');
    await expect
      .element(page.getByRole('menuitem', { name: 'Open printer' }))
      .toHaveAttribute('href', '/printers/prn-rack-3');
    expect(
      page.getByRole('menuitem', { name: /Print again/ }).elements(),
    ).toHaveLength(0);
  });

  it('has nothing axe refuses on a tablet', async () => {
    await page.viewport(560, 900);
    const { container } = await render(JobsScreen, {
      props: { jobs: jobsRead(), store },
    });

    await expectNoViolations(container);
  });

  it('has nothing axe refuses', async () => {
    const { container } = await render(JobsScreen, {
      props: { jobs: jobsRead(), store },
    });

    await expectNoViolations(container);
  });
});
