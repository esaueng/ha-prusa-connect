import { createRawSnippet } from 'svelte';
import { beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import { page, userEvent } from 'vitest/browser';
import { render } from 'vitest-browser-svelte';

import { expectNoViolations } from '../../test/axe';
import TableProbe from '../../test/table-probe.svelte';
import TableCell from './table-cell.svelte';
import TableHead from './table-head.svelte';

const caption = 'Files stored on this printer';
const columns = ['Name', 'Size', 'Modified', 'Status'];
const rows = [
  ['firmware.bbl', '18.2 MB', '2026-08-12', 'Ready'],
  ['benchy.3mf', '4.1 MB', '2026-08-14', 'Printing'],
  ['bracket.stl', '820 KB', '2026-08-15', 'Queued'],
];
const total = '3 files';

const longName = 'A bracket for the camera on the left side of the printer';
const sizes = rows[0]!.slice(1);

/** The table's pane as it is, and the widths its columns are drawn at. */
const measured = (container: Element) => {
  const table = container.querySelector('table')!;
  const pane = table.parentElement!;

  return {
    over: pane.scrollWidth - pane.clientWidth,
    columns: [...table.querySelectorAll('thead th')].map((head) =>
      Math.round(head.getBoundingClientRect().width),
    ),
  };
};

/** Gives the pane a width. The table hears of it, and answers a frame later. */
const setPane = async (container: Element, width: number) => {
  const pane = container.querySelector('table')!.parentElement!;
  pane.style.width = `${String(width)}px`;
  for (let frame = 0; frame < 3; frame += 1)
    await new Promise((done) => {
      requestAnimationFrame(done);
    });
};

const press = async (column: string, keys: string) => {
  const handle = page
    .getByRole('columnheader', { name: column, exact: true })
    .getByRole('button', { name: 'Resize column' });
  (handle.element() as HTMLButtonElement).focus();
  await userEvent.keyboard(keys);
};

/** A pointer on the handle of a column, and the width that column is drawn at. */
const grab = (column: string) => {
  const handle = page
    .getByRole('columnheader', { name: column, exact: true })
    .getByRole('button', { name: 'Resize column' })
    .element() as HTMLElement;
  // The browser captures only a pointer that a person has down.
  vi.spyOn(handle, 'setPointerCapture').mockReturnValue();

  return {
    handle,
    width: () => handle.closest('th')!.getBoundingClientRect().width,
    point: (type: string, x: number) =>
      handle.dispatchEvent(
        new PointerEvent(type, {
          bubbles: true,
          cancelable: true,
          pointerId: 1,
          button: 0,
          clientX: x,
        }),
      ),
  };
};

/** The errors the window hears of until the test ends. */
const windowErrors = () => {
  const errors: string[] = [];
  const listen = (event: ErrorEvent) => {
    errors.push(event.message);
    event.preventDefault();
  };
  window.addEventListener('error', listen);
  onTestFinished(() => {
    window.removeEventListener('error', listen);
  });
  return errors;
};

const draw = (selected?: string) =>
  render(TableProbe, {
    props: selected
      ? { caption, columns, rows, total, selected }
      : { caption, columns, rows, total },
  });

describe('Table', () => {
  it('resizes the column and its rows from the header, then resets it', async () => {
    const { container } = await draw();
    const header = container.querySelector<HTMLTableCellElement>('thead th')!;
    const cell = container.querySelector<HTMLTableCellElement>('tbody th')!;
    const handle = page
      .getByRole('columnheader', { name: 'Name', exact: true })
      .getByRole('button', { name: 'Resize column' });
    const start = header.getBoundingClientRect().width;
    await expect.element(handle).toBeVisible();
    (handle.element() as HTMLButtonElement).focus();
    await userEvent.keyboard('{ArrowRight}');
    expect(header.getBoundingClientRect().width).toBeCloseTo(start + 16);
    expect(cell.getBoundingClientRect().width).toBeCloseTo(start + 16);
    await userEvent.keyboard('{ArrowLeft}');
    expect(cell.getBoundingClientRect().width).toBeCloseTo(start);
    await userEvent.keyboard('{ArrowRight}{Enter}');
    expect(header.getBoundingClientRect().width).toBeCloseTo(start);
    await expectNoViolations(container);
  });

  describe('with widths someone set', () => {
    beforeEach(async () => {
      await page.viewport(900, 600);
    });

    it('takes what a narrower pane lacks off the widest column', async () => {
      const { container } = await draw();
      await setPane(container, 700);
      await press('Size', '{ArrowLeft}');
      await press('Name', '{ArrowRight}{ArrowRight}');
      await press('Size', '{ArrowLeft}');
      const set = measured(container);
      expect(set.over).toBe(0);

      // As much as a scroll bar takes, and no more than the name can give.
      await setPane(container, 685);
      const narrower = measured(container);
      expect(narrower.over).toBe(0);
      expect(narrower.columns[0]).toBeLessThan(set.columns[0]!);
      expect(narrower.columns.slice(1)).toEqual(set.columns.slice(1));

      // The room is back, and so are the widths.
      await setPane(container, 700);
      expect(measured(container)).toEqual(set);
    });

    it('has its own widths in a pane much too narrow, and keeps the ones set', async () => {
      const { container } = await draw();
      await setPane(container, 860);
      const own = async (width: number) => {
        const other = await draw();
        await setPane(other.container, width);
        const { columns: widths } = measured(other.container);
        await other.unmount();
        return widths;
      };
      await press('Name', '{ArrowLeft}');
      const set = measured(container);

      await setPane(container, 420);
      expect(measured(container).over).toBe(0);
      expect(measured(container).columns).toEqual(await own(420));

      await setPane(container, 860);
      expect(measured(container)).toEqual(set);
    });

    // Rows with narrow columns are taller, so they can bring a scroll bar that
    // takes their room, and go with it when they are gone.
    it('takes the widths up again with more room than a scroll bar takes', async () => {
      const { container } = await draw();
      const table = container.querySelector('table')!;
      const set = () => table.hasAttribute('data-column-widths');
      await setPane(container, 800);
      await press('Name', '{ArrowLeft}');
      const widest = Math.max(...measured(container).columns);
      const least = Math.ceil(784 - widest / 2);

      await setPane(container, least + 1);
      expect(set()).toBe(true);
      expect(measured(container).over).toBe(0);
      await setPane(container, least - 2);
      expect(set()).toBe(false);
      await setPane(container, least + 17);
      expect(set()).toBe(false);
      await setPane(container, least + 26);
      expect(set()).toBe(true);
    });

    it('stays wider than its pane where it was drawn so', async () => {
      const { container } = await draw();
      await setPane(container, 690);
      await press('Name', '{ArrowRight}');
      const set = measured(container);
      expect(set.over).toBe(16);

      // A pane that has the room for a while does not change what was asked.
      await setPane(container, 720);
      await setPane(container, 690);
      expect(measured(container)).toEqual(set);
      await setPane(container, 650);
      expect(measured(container).columns).toEqual(set.columns);
    });

    it('goes on from the widths on screen', async () => {
      const { container } = await draw();
      await setPane(container, 700);
      await press('Name', '{ArrowLeft}');
      await setPane(container, 660);
      const before = measured(container);

      await press('Name', '{ArrowLeft}');
      const after = measured(container);
      expect(after.columns[0]).toBe(before.columns[0]! - 16);
      expect(after.columns.slice(1)).toEqual(before.columns.slice(1));

      await setPane(container, 420);
      await press('Name', '{ArrowRight}');
      expect(measured(container).over).toBe(16);
    });

    it('fits its pane after a column of two got its start width back', async () => {
      const { container } = await draw();
      await setPane(container, 700);
      await press('Size', '{ArrowLeft}');
      await press('Name', '{ArrowLeft}');
      await setPane(container, 660);

      await press('Name', '{Enter}');
      expect(measured(container).over).toBe(0);
    });

    it('follows its pane again once it was made to fit', async () => {
      const { container } = await draw();
      await setPane(container, 700);
      await press('Size', '{ArrowLeft}');
      await press('Name', '{ArrowRight}{ArrowRight}');
      expect(measured(container).over).toBe(16);

      await press('Name', '{Enter}');
      await setPane(container, 660);
      expect(measured(container).over).toBe(0);

      // Drawn wider where there is room is not drawn wider than the pane.
      await setPane(container, 800);
      await press('Name', '{ArrowRight}{ArrowRight}');
      await setPane(container, 690);
      expect(measured(container).over).toBe(0);
    });

    it('follows a pointer that is dragging while the pane gets narrower', async () => {
      const { container } = await draw();
      await setPane(container, 700);
      const { point, width } = grab('Modified');
      const start = width();
      expect(Math.round(start)).toBe(Math.max(...measured(container).columns));

      point('pointerdown', 300);
      point('pointermove', 290);
      await setPane(container, 650);
      expect(width()).toBeCloseTo(start - 10);
      point('pointermove', 240);
      expect(width()).toBeCloseTo(start - 60);

      // The pane's turn comes when the pointer is done.
      await setPane(container, 620);
      expect(measured(container).over).toBe(20);
      point('pointerup', 240);
      expect(measured(container).over).toBe(0);
    });

    it('does not move under a pointer that only presses', async () => {
      const { container } = await draw();
      await setPane(container, 200);
      // A little less than the words in the table need.
      await setPane(container, 190 + measured(container).over);
      const before = measured(container);
      expect(before.over).toBe(10);

      const { point } = grab('Modified');
      point('pointerdown', 300);
      expect(measured(container)).toEqual(before);
      point('pointerup', 300);
      expect(measured(container)).toEqual(before);
    });

    it('hears no keys during a drag', async () => {
      const { container } = await draw();
      await setPane(container, 700);
      const { point, width } = grab('Size');
      point('pointerdown', 300);
      point('pointermove', 100);
      expect(width()).toBe(72);
      await press('Size', '{ArrowLeft}');
      point('pointermove', 310);
      expect(width()).toBeGreaterThan(150);
      point('pointerup', 310);
    });

    it('fits a pane that got narrower during a drag that goes on', async () => {
      const { container } = await draw();
      await setPane(container, 700);
      const { point, width } = grab('Modified');
      const start = width();
      point('pointerdown', 300);
      point('pointermove', 290);
      await setPane(container, 650);
      point('pointermove', 280);
      expect(width()).toBeCloseTo(start - 20);
      point('pointerup', 280);
      expect(measured(container).over).toBe(0);
    });

    it('ends a drag when a column goes', async () => {
      const errors = windowErrors();
      const { container } = await draw();
      await setPane(container, 700);
      const { point } = grab('Modified');
      point('pointerdown', 300);
      point('pointermove', 290);
      for (const cell of container.querySelectorAll<HTMLElement>(
        'tr:not(tfoot tr) > :last-child',
      ))
        cell.style.display = 'none';
      await setPane(container, 600);
      const own = measured(container);
      expect(own.over).toBe(0);

      point('pointermove', 340);
      point('pointerup', 340);
      expect(measured(container)).toEqual(own);

      // The next one starts anew.
      const next = grab('Size');
      const start = next.width();
      next.point('pointerdown', 200);
      next.point('pointermove', 220);
      expect(next.width()).toBeCloseTo(start + 20);
      next.point('pointerup', 220);
      expect(errors).toEqual([]);
    });

    // The release goes to what is under the pointer once the handle is gone.
    it.each([
      ['column', 'before it moved', 300],
      ['column', 'after it moved', 290],
      ['handle', 'before it moved', 300],
      ['handle', 'after it moved', 290],
    ])(
      'resizes again after the %s under a pointer went %s',
      async (gone, _, x) => {
        const { container, rerender } = await draw();
        await setPane(container, 700);
        const { handle, point } = grab('Modified');
        point('pointerdown', 300);
        if (x !== 300) point('pointermove', x);
        if (gone === 'handle') handle.remove();
        else
          await rerender({
            columns: columns.filter((column) => column !== 'Modified'),
            rows: rows.map((row) => row.filter((_cell, index) => index !== 2)),
          });
        document.body.dispatchEvent(
          new PointerEvent('pointerup', { bubbles: true, pointerId: 1 }),
        );
        await setPane(container, 650);
        expect(measured(container).over).toBe(0);

        const next = grab('Size');
        const start = next.width();
        await press('Size', '{ArrowRight}');
        expect(next.width()).toBeCloseTo(start + 16);
        next.point('pointerdown', 200);
        next.point('pointermove', 220);
        expect(next.width()).toBeCloseTo(start + 36);
        next.point('pointerup', 220);
      },
    );

    it('fits its pane after a drag past its edge and back', async () => {
      const { container } = await draw();
      await setPane(container, 700);
      const { point, width } = grab('Modified');
      const start = width();
      point('pointerdown', 300);
      point('pointermove', 340);
      expect(measured(container).over).toBe(40);
      await setPane(container, 650);
      point('pointermove', 330);
      point('pointermove', 290);
      expect(width()).toBeCloseTo(start - 10);
      point('pointerup', 290);
      expect(measured(container).over).toBe(0);
    });

    it.each([
      ['a press without a move', ['pointerup', 300]],
      [
        'a move and back',
        ['pointermove', 280, 'pointermove', 300, 'pointerup', 300],
      ],
      ['a drag the browser ends', ['pointermove', 280, 'pointercancel', 280]],
    ] as [string, (string | number)[]][])(
      'keeps the widths set after %s',
      async (_, moves) => {
        const { container } = await draw();
        await setPane(container, 700);
        await press('Name', '{ArrowLeft}');
        const set = measured(container);
        // Once with less off the widest column, once with its own layout.
        for (const narrow of [650, 540]) {
          await setPane(container, narrow);
          const before = measured(container);
          const { point } = grab('Modified');
          point('pointerdown', 300);
          for (let at = 0; at < moves.length; at += 2)
            point(moves[at] as string, moves[at + 1] as number);
          expect(measured(container)).toEqual(before);

          await setPane(container, 700);
          expect(measured(container)).toEqual(set);
        }
      },
    );

    it('makes no column wider that is told to get narrower', async () => {
      const { container } = await draw();
      await setPane(container, 420);
      await press('Size', '{ArrowLeft}');
      const { columns: set } = measured(container);
      const widest = Math.max(...set);
      expect(set.indexOf(widest)).toBe(2);
      // It gives up nearly half, and is less than a column can be drawn to.
      await setPane(container, 404 - Math.floor(widest / 2) + 2);
      const { columns: before } = measured(container);
      expect(before[2]).toBeLessThan(72);

      await press('Modified', '{ArrowLeft}');
      expect(measured(container).columns).toEqual(before);
    });

    it('keeps the widths set after a key that cannot make a column narrower', async () => {
      const { container } = await draw();
      await setPane(container, 700);
      await press('Size', '{ArrowLeft>8/}');
      const set = measured(container);
      expect(set.columns[1]).toBe(72);
      await setPane(container, 540);
      const before = measured(container);
      expect(before.columns).not.toEqual(set.columns);

      await press('Size', '{ArrowLeft}');
      expect(measured(container)).toEqual(before);
      await setPane(container, 700);
      expect(measured(container)).toEqual(set);
    });

    it('stays wider than its pane after another column got its start width back', async () => {
      const { container } = await draw();
      await setPane(container, 690);
      await press('Name', '{ArrowRight}');
      const set = measured(container);
      expect(set.over).toBe(16);

      // Drawn in the narrow pane, in one with room for it, and not at all.
      for (const [drawn, keys] of [
        [690, '{ArrowRight}'],
        [740, '{ArrowRight}'],
        [740, '{ArrowRight}{ArrowLeft}'],
        [740, '{Enter}'],
      ] as const) {
        await setPane(container, drawn);
        await press('Size', keys);
        await setPane(container, 740);
        await press('Size', '{Enter}');
        await setPane(container, 690);
        expect(measured(container)).toEqual(set);
      }
    });

    it('changes one column at a time while it is wider than its pane', async () => {
      const { container } = await render(TableProbe, {
        props: { caption, columns, rows: [[longName, ...sizes]], total },
      });
      // The words in the table need more than this pane has.
      await setPane(container, 200);
      await setPane(container, 160 + measured(container).over);
      const own = measured(container);
      expect(own.over).toBe(40);
      await press('Name', '{ArrowLeft}');
      expect(measured(container).over).toBe(24);
      expect(measured(container).columns.slice(1)).toEqual(
        own.columns.slice(1),
      );

      await setPane(container, 160);
      const before = measured(container);
      await press('Name', '{ArrowLeft}{ArrowLeft}');
      expect(measured(container).over).toBe(before.over - 32);
      expect(measured(container).columns.slice(1)).toEqual(
        own.columns.slice(1),
      );
    });

    it('raises no error of the browser about its size', async () => {
      const errors = windowErrors();
      const { container } = await render(TableProbe, {
        props: {
          caption,
          columns,
          rows: [[longName, ...sizes]],
          total,
        },
      });
      container.querySelector<HTMLElement>('tbody th')!.style.whiteSpace =
        'normal';
      const heights = new Set<number>();
      await setPane(container, 700);
      await press('Name', '{ArrowLeft}');
      for (const width of [640, 600, 420, 300, 700]) {
        await setPane(container, width);
        heights.add(container.querySelector('tbody')!.offsetHeight);
      }

      // The name takes more lines in a narrower column, so the pane grows.
      expect(heights.size).toBeGreaterThan(1);

      expect(errors).toEqual([]);
    });
  });

  it('lets a tick box in a narrow first column take its click', async () => {
    const { container } = await render(TableProbe, {
      props: {
        caption,
        columns: [...columns, 'Printer', 'Location', 'Notes'],
        rows: rows.map((row) => [
          ...row,
          'MK4S',
          'Shelf two',
          'For the bracket',
        ]),
        total,
        selectAll: 'Select every file',
      },
    });
    const tick = page.getByRole('checkbox', { name: 'Select every file' });
    const selectHandle = container.querySelector(
      'thead th:first-child > button[data-slot="table-column-resize"]',
    )!;
    await expect.element(page.elementLocator(selectHandle)).not.toBeVisible();
    await tick.click();
    await expect.element(tick).toBeChecked();

    const header = container.querySelector<HTMLTableCellElement>(
      'thead th:nth-child(2)',
    )!;
    const start = header.getBoundingClientRect().width;
    (
      page
        .getByRole('columnheader', { name: 'Name', exact: true })
        .getByRole('button', { name: 'Resize column' })
        .element() as HTMLButtonElement
    ).focus();
    await userEvent.keyboard('{ArrowRight}');
    expect(header.getBoundingClientRect().width).toBeCloseTo(start + 16);
  });

  it.each([
    ['cell', TableCell],
    ['head', TableHead],
  ])(
    'keeps a %s on one line unless its caller says otherwise',
    async (_, part) => {
      const children = createRawSnippet(() => ({
        render: () => '<span>A long reason</span>',
      }));
      const { container, rerender } = await render(part, {
        props: { children },
      });
      const wrap = () =>
        getComputedStyle(container.querySelector('td, th')!).whiteSpace;
      expect(wrap()).toBe('nowrap');
      await rerender({ class: 'whitespace-normal' });
      expect(wrap()).toBe('normal');
    },
  );

  it('scrolls sideways in a box of its own', async () => {
    const { container } = await draw();

    const box = container.querySelector<HTMLElement>(
      '[data-slot="table-container"]',
    );
    const table = container.querySelector('[data-slot="table"]');
    expect(box?.contains(table ?? null)).toBe(true);
    // A table wider than the pane keeps its column widths and the box takes
    // the overflow, rather than every cell squeezing.
    expect(getComputedStyle(box!).overflowX).toBe('auto');
  });

  it('is announced by its caption', async () => {
    const { container } = await draw();

    await expect
      .element(page.getByRole('table', { name: caption }))
      .toBeInTheDocument();
    // The caption is the table's first child, which is where the parser keeps
    // it whatever the order of the markup, and it draws under the rows.
    const table = container.querySelector('[data-slot="table"]');
    expect(table?.firstElementChild?.tagName).toBe('CAPTION');
    expect(getComputedStyle(table!).captionSide).toBe('bottom');
  });

  it('says which cells every header heads', async () => {
    await draw();

    const headers = page.getByRole('columnheader').elements();
    expect(headers).toHaveLength(columns.length);
    for (const header of headers) {
      expect(header.getAttribute('scope')).toBe('col');
    }

    // A header inside the body names its row, and the caller's `scope` wins
    // over the `col` default.
    const rowHeaders = page.getByRole('rowheader').elements();
    expect(rowHeaders).toHaveLength(rows.length);
    for (const header of rowHeaders) {
      expect(header.getAttribute('scope')).toBe('row');
    }

    // Three data cells per body row, plus the footer's one spanning cell.
    expect(page.getByRole('cell').elements()).toHaveLength(
      rows.length * (columns.length - 1) + 1,
    );
  });

  it('fills a selected row and keeps the hover fill over it', async () => {
    const { container } = await draw('benchy.3mf');

    const body = container.querySelector('[data-slot="table-body"]');
    const plain = body?.children[0] as HTMLElement;
    const selected = body?.children[1] as HTMLElement;
    expect(selected.getAttribute('data-state')).toBe('selected');

    // `transition-colors` reports a fill part way through its interpolation,
    // and in another colour space, so comparing the strings would read a
    // change of notation as a change of colour.
    for (const row of [plain, selected]) row.style.transition = 'none';

    const fill = (row: HTMLElement): string =>
      getComputedStyle(row).backgroundColor;
    const resting = fill(plain);
    expect(fill(selected)).not.toBe(resting);

    // `state-selected:hover:bg-accent` is a compound selector, so a
    // selected row under the pointer still reads as hovered. A plain
    // `hover:bg-accent` ties with the selected rule on specificity and loses
    // on order.
    await page.getByRole('rowheader', { name: 'firmware.bbl' }).hover();
    let hovered = resting;
    // The pointer lands before the style pass runs, so the fill is waited for
    // rather than read once.
    await vi.waitFor(() => {
      hovered = fill(plain);
      expect(hovered).not.toBe(resting);
    });

    await page.getByRole('rowheader', { name: 'benchy.3mf' }).hover();
    await vi.waitFor(() => {
      expect(fill(selected)).toBe(hovered);
    });
  });

  it('draws no rule under the last row of the body', async () => {
    const { container } = await draw();

    const body = container.querySelector('[data-slot="table-body"]');
    const all = [...(body?.children ?? [])] as HTMLElement[];
    const last = all.at(-1)!;

    for (const row of all.slice(0, -1)) {
      expect(getComputedStyle(row).borderBottomWidth).not.toBe('0px');
    }
    // Without this the body would draw a line straight onto the footer's own.
    expect(getComputedStyle(last).borderBottomWidth).toBe('0px');
  });

  it('has nothing axe objects to', async () => {
    const { container } = await draw('benchy.3mf');

    await expectNoViolations(container);
  });
});
