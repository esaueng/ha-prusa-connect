import { page } from 'vitest/browser';
import { describe, expect, it, vi } from 'vitest';
import { render } from 'vitest-browser-svelte';

import { noJobs, someJobs, somePrints, t } from '../../test/fakes';
import { expectNoViolations } from '../../test/axe';
import ModelSlices from './model-slices.svelte';

const view = {
  load: 'ready' as const,
  fault: undefined,
  jobs: someJobs.jobs,
  prints: somePrints,
  more: false,
  cancel: () => Promise.resolve(),
};

const draw = (more: Partial<Record<keyof typeof view, unknown>> = {}) =>
  render(ModelSlices, {
    props: {
      view: { ...view, ...more } as typeof view,
      devices: [{ id: 'henry', name: 'Henry' }],
      hrefOf: (job: { id: string }) => `/m/server-slicing/slicer?job=${job.id}`,
      thumbnailOf: () => undefined,
      t,
    },
  });

const rowOf = (container: HTMLElement, part: string, id: string): Element => {
  const row = container.querySelector(`[data-${part}="${id}"]`);
  if (!row) throw new Error(`there is no row for the ${part} ${id}`);

  return row;
};

describe('ModelSlices', () => {
  it('leads each print to its page, and names its printer and how it ended', async () => {
    const { container } = await draw();

    const running = rowOf(container, 'print', 'p3');
    expect(running.querySelector('a')?.getAttribute('href')).toBe('/jobs/p3');
    expect(running.textContent).toContain('Henry');
    expect(running.textContent).toContain('Printing');
    // The printer of the older one is no longer here.
    const stopped = rowOf(container, 'print', 'p2');
    expect(stopped.textContent).toContain(t('slicer.model.gonePrinter'));
    expect(stopped.textContent).toContain('10 min');
    await expectNoViolations(container);
  });

  it('leads a slice to its G-code and says how often it was printed', async () => {
    const { container } = await draw();

    const done = rowOf(container, 'job', 'a3');
    expect(done.querySelector('a')?.getAttribute('href')).toBe(
      '/storage/local/file/plates%2Fbrackets.bgcode',
    );
    expect(done.textContent).toContain('Printed 3 times');
    // A slice with no G-code leads to its job.
    expect(
      rowOf(container, 'job', 'a4').querySelector('a')?.getAttribute('href'),
    ).toBe('/m/server-slicing/slicer?job=a4');
  });

  it('says of a slice nobody printed that it was not printed', async () => {
    const { container } = await draw({ prints: [] });

    await expect
      .element(page.getByRole('heading', { name: t('slicer.model.noPrints') }))
      .toBeVisible();
    expect(rowOf(container, 'job', 'a3').textContent).toContain('Not printed');
  });

  it('says neither that a slice was printed nor that it was not, when no one knows', async () => {
    const { container } = await draw({
      prints: undefined,
      fault: { code: undefined, title: 'No answer', detail: 'Try again.' },
    });

    expect(rowOf(container, 'job', 'a3').textContent).not.toContain('rinted');
    expect(container.querySelector('[data-part="model-prints"]')).toBeNull();
    await expect.element(page.getByText('No answer')).toBeVisible();
  });

  it('says what to do for a model never sliced', async () => {
    const { container } = await draw({ jobs: noJobs.jobs, prints: [] });

    await expect
      .element(page.getByRole('heading', { name: t('slicer.model.empty') }))
      .toBeVisible();
    await expectNoViolations(container);
  });

  it('says that not every print is listed, once some are left out', async () => {
    const first = await draw();
    await expect
      .element(page.getByText(t('slicer.model.more')))
      .not.toBeInTheDocument();
    await first.unmount();

    await draw({ more: true });
    await expect.element(page.getByText(t('slicer.model.more'))).toBeVisible();
  });

  it('stops a job that is running', async () => {
    const cancel = vi.fn(() => Promise.resolve());
    const { container } = await draw({ cancel });

    await page
      .elementLocator(rowOf(container, 'job', 'a1'))
      .getByRole('button')
      .click();
    await page
      .getByRole('menuitem', { name: t('slicer.action.cancel') })
      .click();

    await expect.poll(() => cancel.mock.calls.length).toBe(1);
    expect(cancel.mock.calls[0]).toEqual(['a1']);
  });
});
