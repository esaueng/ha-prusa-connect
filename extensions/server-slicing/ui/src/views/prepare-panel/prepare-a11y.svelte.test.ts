// The build plate for a person on a keyboard, a screen reader or a phone:
// axe over each state in both themes, every control of the tool row reached
// by Tab and named, the settings drawer taking and giving back the focus, and
// no catalogue key on the screen where a sentence should be.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cdp, page, userEvent } from 'vitest/browser';
import { render } from 'vitest-browser-svelte';

import type { Job } from '../../api';
import { PRINTER_KEY } from '../../plate/print-settings';
import { expectNoViolations } from '../../test/axe';
import { t } from '../../test/fakes';
import { OwnPresetServer } from '../../test/presets';
import { openSettings, sliceOnly } from '../../test/workspace';
import type { PrepareApi } from './prepare-api';
import {
  charlie,
  henry,
  loadFixture,
  memory,
  placedJob,
  testPrepare,
  xl,
} from './prepare-fixtures';
import PreparePanel from './prepare-panel.svelte';

const open = async (
  width: number,
  height: number,
  more: Partial<PrepareApi> = {},
) => {
  const api = {
    ...testPrepare,
    ownPresets: new OwnPresetServer(),
    ...more,
  } satisfies PrepareApi;
  await page.viewport(width, height);
  const shown = await render(PreparePanel, {
    props: {
      api,
      hasSlicer: true,
      devices: [henry, charlie, xl],
      remember: memory(),
      source: 'local:parts/bracket.stl',
      t,
    },
  });
  await expect
    .element(page.getByTestId('plate-status'))
    .toMatchTextContent('1 part');
  // The tools wait while the file is read; the plate is checked once it can
  // be used.
  await expect.element(page.getByTestId('plate-add')).toBeEnabled();
  return shown;
};

/** A group of radios is one stop of Tab: the arrow keys move inside it. */
const GROUP = '[role="group"], [role="radiogroup"]';

/** A key of the catalogue drawn as it is, where a sentence should be. */
const RAW_KEY = /\b(?:slicer|error|app)\.[a-zA-Z]+\.[a-zA-Z.]+/u;

/** Every text and every name a person or a screen reader is given. */
const wordsOf = (root: Element): string[] => [
  root.textContent,
  ...[...root.querySelectorAll('[aria-label], [title], [placeholder]')].map(
    (element) =>
      [
        element.getAttribute('aria-label'),
        element.getAttribute('title'),
        element.getAttribute('placeholder'),
      ].join(' '),
  ),
];

/**
 * The name a reader is given for a control: its own label, the labels of a
 * field, or its text. Every control here takes one of the three.
 */
const nameOf = (control: HTMLElement): string => {
  const own = control.getAttribute('aria-label');
  if (own) return own.trim();
  if (control instanceof HTMLInputElement && control.labels?.length)
    return [...control.labels]
      .map((label) => label.textContent)
      .join(' ')
      .trim();
  return control.textContent.trim();
};

afterEach(async () => {
  document.documentElement.classList.remove('dark');
  await cdp().send('Emulation.setEmulatedMedia', { features: [] });
});

describe('the build plate, read by axe', () => {
  for (const theme of ['light', 'dark'] as const)
    for (const [width, height] of [
      [1440, 900],
      [390, 780],
    ] as const)
      it(`has no violation, contrast included, ${theme}, ${String(width)} px wide`, async () => {
        document.documentElement.classList.toggle('dark', theme === 'dark');
        const shown = await open(width, height);
        await expectNoViolations(shown.container, { contrast: true });
      });

  it('has no violation with the settings drawer open and a slice running', async () => {
    const shown = await open(1440, 900, {
      job: () =>
        Promise.resolve<Job>({
          ...placedJob,
          state: 'running',
          stage: 'slicing',
          progress: 45,
          step: 'Making infill',
          revision: 2,
        }),
    });
    await openSettings();
    await sliceOnly();
    await expect.element(page.getByTestId('slice-progress')).toBeVisible();
    await expectNoViolations(shown.container, { contrast: true });
  });
});

describe('the build plate by keyboard', () => {
  it('reaches every control of the bar and the tools with Tab, each with a name and no key', async () => {
    const shown = await open(1440, 900);
    const toolbars = ['plate-toolbar', 'plate-tools'].map((part) =>
      page.getByTestId(part).element(),
    );
    const controls = toolbars.flatMap((toolbar) => [
      ...toolbar.querySelectorAll<HTMLElement>(
        'button:not([disabled]), input:not([disabled]), [role="radio"]:not([data-disabled])',
      ),
    ]);
    // A radio group is one stop: the arrow keys move inside it.
    const stops = new Set(
      controls.map((control) => control.closest(GROUP) ?? control),
    );
    const reached = new Set<Element>();
    // The bar is the first thing on the page and the tools follow it, so Tab
    // from the top.
    if (document.activeElement instanceof HTMLElement)
      document.activeElement.blur();
    for (let press = 0; press < 60 && reached.size < stops.size; press += 1) {
      await userEvent.keyboard('{Tab}');
      const focused = document.activeElement;
      if (
        !(focused instanceof HTMLElement) ||
        !toolbars.some((toolbar) => toolbar.contains(focused))
      )
        continue;
      reached.add(focused.closest(GROUP) ?? focused);
      // Every control the keyboard lands on has a name a reader says.
      const name = nameOf(focused);
      expect(name, focused.outerHTML.slice(0, 120)).not.toBe('');
      expect(name).not.toMatch(RAW_KEY);
    }
    expect(
      [...stops]
        .filter((stop) => !reached.has(stop))
        .map((stop) => stop.outerHTML.slice(0, 200)),
    ).toEqual([]);
    for (const words of wordsOf(shown.container))
      expect(words).not.toMatch(RAW_KEY);
  });

  it('moves the focus into the settings drawer, closes it with Escape and gives the focus back', async () => {
    await open(1440, 900);
    const toggle = page.getByTestId('settings-toggle');
    const drawer = page.getByTestId('settings-drawer');
    // Open beside the plate, it leaves the focus alone until a person opens it.
    await expect.element(drawer).toBeVisible();
    expect(drawer.element().contains(document.activeElement)).toBe(false);
    (toggle.element() as HTMLElement).focus();
    await userEvent.keyboard('{Enter}');
    await expect.element(drawer).not.toBeInTheDocument();
    await userEvent.keyboard('{Enter}');
    await expect.element(drawer).toBeVisible();
    await expect
      .element(drawer.getByRole('heading', { name: 'Print settings' }))
      .toHaveFocus();
    await expect.element(toggle).toHaveAttribute('aria-expanded', 'true');

    // Escape in the search empties it and leaves the drawer open.
    await page.getByRole('radio', { name: 'Advanced' }).click();
    const search = drawer.getByRole('searchbox');
    await search.fill('infill');
    await userEvent.keyboard('{Escape}');
    await expect.element(search).toHaveValue('');
    await expect.element(drawer).toBeVisible();

    const heading = drawer.getByRole('heading', { name: 'Print settings' });
    (heading.element() as HTMLElement).focus();
    await userEvent.keyboard('{Escape}');
    await expect.element(drawer).not.toBeInTheDocument();
    await expect.element(toggle).toHaveFocus();
    await expect.element(toggle).toHaveAttribute('aria-expanded', 'false');
  });
});

describe('the build plate on a phone', () => {
  /** On how many lines the controls of a toolbar stand. */
  const linesOf = (toolbar: Element): number => {
    const tops = [...toolbar.children]
      .map((child) => child.getBoundingClientRect())
      .filter((box) => box.height > 0)
      .map((box) => box.top)
      .sort((a, b) => a - b);
    // A new line starts lower than the tallest control of the line above.
    return tops.filter(
      (top, at) => at === 0 || top - (tops[at - 1] ?? top) > 24,
    ).length;
  };

  it('keeps the main tools in one row and the rest in More tools, and says painting needs a wider screen', async () => {
    await open(390, 780);
    const tools = page.getByTestId('plate-tools');
    await expect
      .element(tools.getByRole('radio', { name: 'Move' }))
      .toBeVisible();
    await expect
      .element(tools.getByRole('radio', { name: 'Cut' }))
      .not.toBeInTheDocument();
    expect(linesOf(tools.element())).toBe(1);
    expect(
      linesOf(page.getByTestId('plate-toolbar').element()),
    ).toBeLessThanOrEqual(2);

    await page.getByRole('button', { name: 'More tools' }).click();
    await page.getByRole('menuitemradio', { name: 'Measure' }).click();
    await expect.element(page.getByTestId('measure-panel')).toBeVisible();

    await page.getByRole('button', { name: 'More tools' }).click();
    const paint = page.getByTestId('paint-wide-only');
    await expect.element(paint).toHaveAttribute('aria-disabled', 'true');
    await expect.element(paint).toMatchTextContent('Needs a wider screen');
    await userEvent.keyboard('{Escape}');
  });

  it('opens More tools from the keyboard and gives the focus back when it closes', async () => {
    await open(390, 780);
    const more = page.getByRole('button', { name: 'More tools' });
    (more.element() as HTMLElement).focus();
    await userEvent.keyboard('{Enter}');
    const menu = page.getByRole('menu');
    await expect.element(menu).toBeVisible();
    await expect
      .poll(() => menu.element().contains(document.activeElement))
      .toBe(true);
    await userEvent.keyboard('{Escape}');
    await expect.element(menu).not.toBeInTheDocument();
    await expect.element(more).toHaveFocus();
  });

  /** Every button and field of the workspace's bars lies inside the window. */
  const barsOnScreen = (): void => {
    const width = document.documentElement.clientWidth;
    const bars = ['plate-toolbar', 'plate-tools', 'plate-status'];
    // The Preview has no tools.
    for (const control of bars.flatMap((part) => [
      ...(page
        .getByTestId(part)
        .query()
        ?.querySelectorAll<HTMLElement>('button, input') ?? []),
    ])) {
      const box = control.getBoundingClientRect();
      if (box.width === 0) continue;
      expect(
        [box.left >= 0, box.right <= width],
        control.outerHTML.slice(0, 100),
      ).toEqual([true, true]);
    }
  };

  it('keeps every control of the bars on the screen, the STEP tolerance too', async () => {
    const step = await loadFixture('block-and-peg-inch.step');
    await open(390, 780, { read: () => Promise.resolve(step) });
    const tolerance = page.getByLabelText('STEP mesh (mm)', { exact: true });
    await expect.element(tolerance).toBeVisible();
    barsOnScreen();
  });

  it('draws no control of the top bar over another, and the name of the printer whole', async () => {
    const name = 'CoreOne DEMO-01';
    const remember = memory();
    remember.write(PRINTER_KEY, charlie.id);
    await page.viewport(390, 780);
    await render(PreparePanel, {
      props: {
        api: { ...testPrepare, ownPresets: new OwnPresetServer() },
        hasSlicer: true,
        devices: [{ ...charlie, name }, henry, xl],
        remember,
        source: 'local:parts/bracket.stl',
        t,
      },
    });
    const bar = page.getByTestId('plate-toolbar');
    const clear = (): void => {
      barsOnScreen();
      const boxes = [...bar.element().querySelectorAll('button')]
        .map((button) => button.getBoundingClientRect())
        .filter((box) => box.width > 0);
      for (const [at, a] of boxes.entries())
        for (const b of boxes.slice(at + 1))
          expect(
            Math.min(a.right, b.right) - Math.max(a.left, b.left) > 1 &&
              Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top) > 1,
          ).toBe(false);
      const label = bar.getByText(name, { exact: true }).element();
      expect(label.scrollWidth).toBeLessThanOrEqual(label.clientWidth);
    };
    await expect
      .element(page.getByTestId('plate-status'))
      .toMatchTextContent('1 part');
    clear();
    await sliceOnly();
    await expect
      .element(page.getByRole('radio', { name: 'Preview' }))
      .toBeChecked();
    clear();
  });

  for (const width of [390, 760])
    it(`keeps the queue check's retry on the screen beside a STEP file, ${String(width)} px wide`, async () => {
      const step = await loadFixture('block-and-peg-inch.step');
      const api = {
        ...testPrepare,
        ownPresets: new OwnPresetServer(),
        read: () => Promise.resolve(step),
        checkQueue: () => Promise.resolve('queueUnavailable' as const),
      } satisfies PrepareApi;
      await page.viewport(width, 780);
      // A printer that is printing, so the plate goes to its queue.
      const remember = memory();
      remember.write(PRINTER_KEY, charlie.id);
      await render(PreparePanel, {
        props: {
          api,
          hasSlicer: true,
          devices: [charlie, henry, xl],
          remember,
          source: 'local:parts/block-and-peg-inch.step',
          t,
        },
      });
      await expect
        .element(page.getByLabelText('STEP mesh (mm)', { exact: true }))
        .toBeVisible();
      await expect
        .element(page.getByRole('button', { name: 'Retry queue check' }))
        .toBeVisible();
      barsOnScreen();
    });

  it('shows the Simple settings alone, and says why', async () => {
    const remember = memory();
    remember.write('plate.settingsMode', 'expert');
    const api = { ...testPrepare, ownPresets: new OwnPresetServer() };
    await page.viewport(390, 780);
    await render(PreparePanel, {
      props: {
        api,
        hasSlicer: true,
        devices: [henry, charlie, xl],
        remember,
        source: 'local:parts/bracket.stl',
        t,
      },
    });
    await openSettings();
    const drawer = page.getByTestId('settings-drawer');
    await expect.element(drawer).toHaveAttribute('data-mode', 'simple');
    await expect
      .element(drawer.getByTestId('settings-wide-only'))
      .toMatchTextContent('need a wider screen');
    await expect
      .element(drawer.getByRole('radio', { name: 'Expert' }))
      .not.toBeInTheDocument();
  });
});

describe('the build plate with reduced motion', () => {
  it('moves the progress bar of a slice without travel', async () => {
    await cdp().send('Emulation.setEmulatedMedia', {
      features: [{ name: 'prefers-reduced-motion', value: 'reduce' }],
    });
    await open(1440, 900, {
      job: vi.fn(() =>
        Promise.resolve<Job>({
          ...placedJob,
          state: 'running',
          stage: 'slicing',
          progress: 45,
          revision: 2,
        }),
      ),
    });
    await sliceOnly();
    await expect.element(page.getByTestId('slice-progress')).toBeVisible();
    const bar = page
      .getByTestId('slice-progress')
      .getByRole('progressbar')
      .element();
    const fill = bar.querySelector('[data-slot="progress-indicator"]');
    expect(fill).not.toBeNull();
    expect(getComputedStyle(fill ?? bar).transitionProperty).toBe('none');
  });
});
