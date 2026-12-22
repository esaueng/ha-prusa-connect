const HANDLE = 'button[data-slot="table-column-resize"]';
const MIN_WIDTH = 72;
const KEY_STEP = 16;
/** More than a scroll bar takes from a pane, in every browser. */
const SCROLL_BAR = 24;

interface Column {
  head: HTMLTableCellElement;
  start: number;
  element: HTMLTableColElement;
  /** The width someone set. */
  width: number;
  /** The width on screen, less where the pane lacks the room. */
  shown: number;
}

/** A change to the width of a column, from what is on screen. */
interface Change {
  column: Column;
  width: number;
  /** The width of the pane, or the edge the table is past already. */
  edge: number;
  direction: number;
  undo: () => void;
}

export function resizeTableColumns(table: HTMLTableElement): () => void {
  let group: HTMLTableColElement | undefined;
  let columns: Column[] = [];
  // The width of the pane when someone drew the table wider than it. A table
  // wider than this keeps its widths, and its pane scrolls.
  let edge = Infinity;
  let frame = 0;
  let press: { pointer: number; head: Element | null; x: number } | undefined;
  // A press that moved.
  let drag: Change | undefined;

  const getHeaders = () => {
    if (table.querySelector(':scope > colgroup:not([data-resized-columns])'))
      return [];
    const row = table.tHead?.rows[0];
    if (!row || table.tHead?.rows.length !== 1) return [];
    const cells = [...row.cells];
    if (cells.some((cell) => cell.colSpan !== 1 || cell.rowSpan !== 1))
      return [];
    return cells.filter((cell) => getComputedStyle(cell).display !== 'none');
  };

  function clearWidths() {
    group?.remove();
    group = undefined;
    columns = [];
    edge = Infinity;
    table.removeAttribute('data-column-widths');
    table.style.removeProperty('--table-resized-width');
  }

  function syncHandles() {
    const heads = getHeaders();
    const headingVisible = (table.tHead?.getClientRects().length ?? 0) > 0;
    if (
      columns.length > 0 &&
      (!headingVisible ||
        columns.length !== heads.length ||
        columns.some((column, index) => column.head !== heads[index]))
    ) {
      clearWidths();
      press = undefined;
      drag = undefined;
    }
    let hasHandle = false;
    for (const head of table.tHead?.querySelectorAll<HTMLTableCellElement>(
      'th',
    ) ?? []) {
      const handle = head.querySelector<HTMLButtonElement>(HANDLE);
      if (handle) {
        const index = heads.indexOf(head);
        handle.hidden =
          !headingVisible ||
          index < 0 ||
          index === heads.length - 1 ||
          head.classList.contains('sr-only');
        hasHandle ||= !handle.hidden;
      }
    }
    if (hasHandle) {
      const last = heads.at(-1);
      const label = last?.querySelector(':scope > span[id]') ?? last;
      const text = label?.textContent.trim();
      table.dataset.columnInsets =
        text &&
        !last?.classList.contains('sr-only') &&
        text !== label?.querySelector('.sr-only')?.textContent.trim()
          ? 'all'
          : 'interior';
    } else {
      table.removeAttribute('data-column-insets');
    }
  }

  const room = () => table.parentElement?.clientWidth ?? 0;
  const totalWidth = () =>
    columns.reduce((total, { width }) => total + width, 0);

  function drawGroup(next: HTMLTableColElement) {
    group = next;
    table.insertBefore(group, table.caption?.nextSibling ?? table.firstChild);
  }

  /** Keeps the widths as they are, for a change that comes to nothing. */
  function keepWidths(): () => void {
    const kept = {
      group,
      edge,
      columns: columns.map((column) => ({ ...column })),
      applied: table.hasAttribute('data-column-widths'),
    };
    return () => {
      clearWidths();
      if (!kept.group) return;
      drawGroup(kept.group);
      ({ columns, edge } = kept);
      table.toggleAttribute('data-column-widths', kept.applied);
      applyWidths();
    };
  }

  // A change starts from what is on screen.
  function freezeWidths() {
    if (table.hasAttribute('data-column-widths')) {
      for (const column of columns) column.width = column.shown;
      return;
    }
    clearWidths();
    const heads = getHeaders();
    if (heads.length < 2) return;
    const body = table.tBodies[0]?.rows[0];
    const bodyCells = body
      ? [...body.cells].filter(
          (cell) => getComputedStyle(cell).display !== 'none',
        )
      : [];
    const bodyMatches =
      bodyCells.length === heads.length &&
      bodyCells.every((cell) => cell.colSpan === 1);
    const measured = bodyMatches ? bodyCells : heads;
    const sized = heads.map((head, index) => ({
      head,
      width: (measured[index] ?? head).getBoundingClientRect().width,
    }));
    if (sized.some(({ width }) => width < 2)) return;

    const nextGroup = document.createElement('colgroup');
    nextGroup.dataset.resizedColumns = '';
    columns = sized.map(({ head, width }) => {
      const element = document.createElement('col');
      nextGroup.append(element);
      return { head, start: width, width, shown: width, element };
    });
    drawGroup(nextGroup);
    table.dataset.columnWidths = '';
  }

  // The widths someone set are kept as they are. A pane too narrow for them
  // takes what it lacks off the widest column, as far as half of it. With less
  // room than that the table has its own widths, which shrink with the pane,
  // until the room is back. Back means by more than a scroll bar: the taller
  // rows of narrow columns can bring one, and the two would take turns.
  function applyWidths() {
    const widest = columns.reduce((most, column) =>
      column.width > most.width ? column : most,
    );
    // A pane's width comes rounded, and those of the columns do not.
    if (totalWidth() <= edge + 1) edge = Infinity;
    // A column under a pointer stays with it. The pane is followed again when
    // the drag has ended.
    const short =
      drag || edge < Infinity ? 0 : Math.max(0, totalWidth() - room());
    const applied = table.hasAttribute('data-column-widths');
    table.toggleAttribute(
      'data-column-widths',
      short <= widest.width / 2 - (applied ? 0 : SCROLL_BAR),
    );
    let total = 0;
    for (const column of columns) {
      column.shown = column.width - (column === widest ? short : 0);
      total += column.shown;
      column.element.style.setProperty(
        '--table-column-width',
        `${String(column.shown)}px`,
      );
    }
    table.style.setProperty('--table-resized-width', `${String(total)}px`);
  }

  function setWidth(column: Column, width: number, from: Change) {
    // The pane can have made it narrower than that already.
    const least = Math.min(column.start, from.width, MIN_WIDTH);
    column.width = Math.max(least, width);
    edge = from.edge;
    applyWidths();
  }

  function followPane() {
    cancelAnimationFrame(frame);
    // Not in the observer's own call: the rows change their height with the
    // columns, and the browser reports a size that changes while it is read.
    frame = requestAnimationFrame(() => {
      syncHandles();
      if (columns.length > 0) applyWidths();
    });
  }

  function readHandle(event: Event) {
    const handle = event.target;
    if (!(handle instanceof HTMLButtonElement) || !handle.matches(HANDLE))
      return;
    if (handle.closest('table') !== table) return;
    return handle;
  }

  function startDrag(event: PointerEvent) {
    const handle = readHandle(event);
    if (!handle || event.button !== 0 || press) return;
    handle.focus({ preventScroll: true });
    handle.setPointerCapture(event.pointerId);
    event.preventDefault();
    press = {
      pointer: event.pointerId,
      head: handle.parentElement,
      x: event.clientX,
    };
  }

  function moveDrag(event: PointerEvent) {
    if (press?.pointer !== event.pointerId) return;
    const moved = event.clientX - press.x;
    if (!drag) {
      const change = startChange(press.head);
      if (!change) return;
      drag = change;
    }
    setWidth(drag.column, drag.width + moved * drag.direction, drag);
  }

  function endDrag(event: PointerEvent) {
    if (press?.pointer !== event.pointerId) return;
    press = undefined;
    if (!drag) return;
    const change = drag;
    drag = undefined;
    endChange(change, event.type === 'pointercancel');
  }

  function startChange(head: Element | null): Change | undefined {
    const undo = keepWidths();
    freezeWidths();
    const column = columns.find((entry) => entry.head === head);
    if (!column) {
      undo();
      return;
    }
    return {
      column,
      width: column.width,
      edge: Math.min(edge, room()),
      direction: getComputedStyle(table).direction === 'rtl' ? -1 : 1,
      undo,
    };
  }

  function endChange({ column, width, undo }: Change, cancelled = false) {
    if (cancelled || column.width === width) undo();
    else settle();
  }

  function settle() {
    if (columns.every((column) => column.width === column.start)) clearWidths();
    else applyWidths();
  }

  function reset(event: Event) {
    const handle = readHandle(event);
    const column = columns.find(
      (entry) => entry.head === handle?.parentElement,
    );
    if (!column) return;
    column.width = column.start;
    settle();
  }

  function keydown(event: KeyboardEvent) {
    const handle = readHandle(event);
    if (!handle || press) return;
    if (event.key === 'Enter') {
      event.preventDefault();
      reset(event);
      return;
    }
    if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
    event.preventDefault();
    const change = startChange(handle.parentElement);
    if (!change) return;
    const step = event.key === 'ArrowRight' ? KEY_STEP : -KEY_STEP;
    setWidth(change.column, change.width + step * change.direction, change);
    endChange(change);
  }

  const events = new AbortController();
  const options = { signal: events.signal };
  table.addEventListener('pointerdown', startDrag, options);
  table.addEventListener('pointermove', moveDrag, options);
  // The table does not hear of a release when the handle under it is gone.
  window.addEventListener('pointerup', endDrag, { ...options, capture: true });
  window.addEventListener('pointercancel', endDrag, {
    ...options,
    capture: true,
  });
  table.addEventListener('lostpointercapture', endDrag, options);
  table.addEventListener('dblclick', reset, options);
  table.addEventListener('keydown', keydown, options);

  const changes = new MutationObserver((records) => {
    if (
      records.some(
        ({ target }) => target === table || table.tHead?.contains(target),
      )
    )
      syncHandles();
  });
  changes.observe(table, { childList: true, subtree: true });
  const size = new ResizeObserver(followPane);
  if (table.parentElement) size.observe(table.parentElement);
  syncHandles();

  return () => {
    events.abort();
    changes.disconnect();
    size.disconnect();
    cancelAnimationFrame(frame);
    clearWidths();
    table.removeAttribute('data-column-insets');
  };
}
