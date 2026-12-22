import {
  formatDuration,
  locale,
  registerCatalogue,
} from '@prusa/connect-ui/i18n';
import { BoxGeometry, Matrix4 } from 'three';
import { STLLoader } from 'three/addons/loaders/STLLoader.js';
import { page, userEvent } from 'vitest/browser';
import { describe, expect, it, vi } from 'vitest';
import { render } from 'vitest-browser-svelte';
import type { ModuleHost } from '@prusa/connect-ui/slots';

import czech from '../../locales/cs.json';
import { t } from '../../test/fakes';
import type { QueueBlock } from '../../plate/printers';
import { makeSTL } from './model';
import type { Job } from '../../api';
import { type PrepareApi, prepareOn } from './prepare-api';
import {
  assembledFile,
  charlie,
  failingBatch,
  failingFiles as failing,
  henry,
  loadFixture,
  memory,
  modelFile,
  placedJob,
  printer,
  slicedJob,
  testPrepare,
  xl,
} from './prepare-fixtures';
import {
  choicesKey,
  PRINTER_KEY,
  readChoices,
} from '../../plate/print-settings';
import { storeKey } from '../../remembered.svelte';
import { StateBackend } from '../../test/module-state';
import {
  CORE_ONE,
  MK4S,
  OwnPresetServer,
  presetOperations,
  XL,
} from '../../test/presets';
import { readMeshFile } from './mesh-import';
import PreparePanel from './prepare-panel.svelte';

/** An API that answers like the fixtures and records each call. */
const recording = (more: Partial<PrepareApi> = {}) => ({
  destinations: vi.fn(more.destinations ?? testPrepare.destinations),
  read: vi.fn(more.read ?? testPrepare.read),
  save: vi.fn(more.save ?? testPrepare.save),
  submit: vi.fn(more.submit ?? testPrepare.submit),
  presets: vi.fn(more.presets ?? testPrepare.presets),
  compatible: vi.fn(more.compatible ?? testPrepare.compatible),
  values: vi.fn(more.values ?? testPrepare.values),
  ownPresets: more.ownPresets ?? new OwnPresetServer(),
  job: vi.fn(more.job ?? testPrepare.job),
  cancel: vi.fn(more.cancel ?? testPrepare.cancel),
  download: vi.fn(more.download ?? testPrepare.download),
  print: vi.fn(more.print ?? testPrepare.print),
  checkQueue: vi.fn(more.checkQueue ?? testPrepare.checkQueue),
  enqueue: vi.fn(more.enqueue ?? testPrepare.enqueue),
});

const props = (api: PrepareApi, more: Record<string, unknown> = {}) => ({
  api,
  hasSlicer: true,
  devices: [henry, charlie, xl],
  remember: memory(),
  source: 'local:parts/bracket.stl',
  t,
  ...more,
});

const status = () => page.getByTestId('plate-status');

/** Slices without printing, from the menu beside Print. */
const sliceOnly = async (): Promise<void> => {
  await page
    .getByRole('button', { name: 'More ways to finish the plate' })
    .click();
  await page.getByRole('menuitem', { name: 'Slice only' }).click();
};

const openSettings = async (): Promise<void> => {
  await page.getByTestId('settings-toggle').click();
  await expect.element(page.getByTestId('settings-drawer')).toBeVisible();
};

const pickPrint = async (name: string): Promise<void> => {
  await page.getByRole('combobox', { name: 'Print preset' }).click();
  await page.getByRole('option', { name }).click();
};

describe('the build-plate workspace', () => {
  it('slices the plate and prints it on the idle printer', async () => {
    const api = recording();
    await page.viewport(1440, 900);
    await render(PreparePanel, { props: props(api) });

    await expect.element(status()).toMatchTextContent('1 part');
    expect(api.read).toHaveBeenCalledWith(
      'local:parts/bracket.stl',
      expect.any(AbortSignal),
    );
    await expect
      .element(status())
      .toMatchTextContent('Henry · bed 250 × 220 mm');
    const print = page.getByRole('button', { name: 'Print', exact: true });
    await expect.element(print).toBeEnabled();
    // No slice has run, so the button shows no time.
    expect(print.element().textContent).not.toContain(formatDuration(12_300));

    await print.click();
    await expect.element(page.getByText('Printing on Henry')).toBeVisible();
    expect(api.submit).toHaveBeenCalledWith(
      expect.objectContaining({
        presets: {
          printer: CORE_ONE,
          print: 'vendor:0.20mm SPEED @COREONE',
          filament: 'vendor:Prusament PLA @COREONE',
        },
        overrides: {},
      }),
      expect.any(AbortSignal),
    );
    expect(api.print).toHaveBeenCalledWith(
      {
        deviceId: 'henry',
        storage: 'local',
        source: slicedJob.result?.path,
        name: '3f9a01c2-bracket-placed-core-one-petg.gcode',
      },
      expect.any(AbortSignal),
      expect.any(Function),
    );
    // The time comes from the finished slice of this plate.
    await expect
      .element(page.getByTestId('print-button'))
      .toMatchTextContent(formatDuration(12_300));
  });

  it.each([
    ['queueChecking', 'Checking the Print queue.'],
    ['queueOffline', 'Start the Print queue module.'],
    ['queueApproval', 'Approve the queue permission for Slicing.'],
    ['queueDenied', 'You may not add prints to this queue.'],
    ['queuePrinterMissing', 'Print queue cannot find this printer.'],
    ['queuePrinterUnknown', 'Print queue could not read this printer.'],
    ['queueUnavailable', 'Print queue is unavailable.'],
  ] satisfies readonly (readonly [QueueBlock, string])[])(
    'keeps Add to queue disabled and explains %s',
    async (block, reason) => {
      const remember = memory();
      remember.write('plate.printer', 'charlie');
      const api = recording({
        checkQueue: () =>
          block === 'queueChecking'
            ? new Promise(() => undefined)
            : Promise.resolve(block),
      });
      await page.viewport(1440, 900);
      await render(PreparePanel, { props: props(api, { remember }) });

      await expect.element(status()).toMatchTextContent('1 part');
      const queue = page.getByRole('button', { name: 'Add to queue' });
      await expect.element(queue).toBeDisabled();
      await expect.element(status()).toMatchTextContent(reason);
      await expect.element(queue).toHaveAccessibleDescription(reason);
      expect(api.checkQueue).toHaveBeenCalledWith(
        'charlie',
        expect.any(AbortSignal),
      );
      expect(api.enqueue).not.toHaveBeenCalled();
    },
  );

  it('slices for a busy printer where no Print queue module is installed', async () => {
    const remember = memory();
    remember.write('plate.printer', 'charlie');
    const api = recording({
      checkQueue: () => Promise.resolve('queueInstall'),
    });
    await page.viewport(1440, 900);
    await render(PreparePanel, { props: props(api, { remember }) });

    await expect.element(status()).toMatchTextContent('1 part');
    await expect
      .element(status())
      .toMatchTextContent('Slice now, and print once it is free.');
    await expect
      .element(page.getByRole('button', { name: 'Print', exact: true }))
      .toBeDisabled();
    await sliceOnly();
    await expect.poll(() => api.submit.mock.calls.length).toBe(1);
    expect(api.print).not.toHaveBeenCalled();
    expect(api.enqueue).not.toHaveBeenCalled();
  });

  it('asks whether the bed is clear before it prints where a print has ended', async () => {
    const ended = printer('ended', 'Ende', 'FINISHED');
    const api = recording();
    await page.viewport(1440, 900);
    await render(PreparePanel, { props: props(api, { devices: [ended] }) });

    const print = page.getByRole('button', { name: 'Print', exact: true });
    await expect.element(print).toBeEnabled();
    await print.click();
    const question = page.getByRole('alertdialog');
    await expect
      .element(question)
      .toMatchTextContent('Is the bed of Ende clear?');
    await question.getByRole('button', { name: 'Cancel' }).click();
    await expect.element(question).not.toBeInTheDocument();
    expect(api.save).not.toHaveBeenCalled();

    await print.click();
    await question
      .getByRole('button', { name: 'The bed is clear, print' })
      .click();
    await expect.poll(() => api.print.mock.calls.length).toBe(1);
    expect(api.print.mock.calls[0]?.[0]).toMatchObject({ deviceId: 'ended' });
  });

  it('opens for a printer with a known bed, on the middle of it, and stays with it', async () => {
    const noBed = printer('klipper', 'A Klipper', 'IDLE', { model: 'Klipper' });
    delete noBed.build_volume;
    const api = recording();
    await page.viewport(1440, 900);
    const screen = await render(PreparePanel, {
      props: props(api, { devices: [noBed, henry] }),
    });
    await expect
      .element(status())
      .toMatchTextContent('Henry · bed 250 × 220 mm');
    await expect
      .element(page.getByRole('spinbutton', { name: 'Position X (mm)' }))
      .toHaveValue(125);
    // Another printer comes free and this one starts to print.
    await screen.rerender({
      devices: [
        { ...henry, state: { ...henry.state, '/state': 'PRINTING' } },
        xl,
      ],
    });
    await expect.element(status()).toMatchTextContent('Henry · bed');
  });

  it('takes the changes over a print preset off with it, and can put them back', async () => {
    const remember = memory();
    const api = recording();
    await page.viewport(1440, 900);
    await render(PreparePanel, { props: props(api, { remember }) });
    await openSettings();
    await page.getByRole('radio', { name: '0.10' }).click();
    const changes = () =>
      readChoices(remember.read(choicesKey('henry'))).changes;
    await expect.poll(changes).toEqual({ layer_height: '0.1' });

    await pickPrint('0.15mm QUALITY @COREONE');
    await expect.poll(changes).toEqual({});
    const note = page.getByTestId('dropped-changes');
    await expect
      .element(note)
      .toMatchTextContent('1 changed setting went with the old preset.');
    await note.getByRole('button', { name: 'Put back' }).click();
    await expect.poll(changes).toEqual({ layer_height: '0.1' });
    await expect.element(note).not.toBeInTheDocument();
  });

  it('slices for a busy printer and refreshes its waiting count when the job is added', async () => {
    const remember = memory();
    remember.write('plate.printer', 'charlie');
    const api = recording({ submit: () => Promise.resolve(slicedJob) });
    await page.viewport(1440, 900);
    await render(PreparePanel, { props: props(api, { remember }) });

    const queue = page.getByRole('button', { name: /Add to queue/u });
    await expect.element(queue).toBeEnabled();
    expect(api.enqueue).not.toHaveBeenCalled();
    await queue.click();
    await expect
      .element(
        page.getByText('Added to the queue for Charlie', { exact: true }),
      )
      .toBeVisible();
    await expect.element(status()).toMatchTextContent('2 prints waiting');
    expect(api.enqueue).toHaveBeenCalledExactlyOnceWith(
      slicedJob.id,
      'charlie',
      expect.any(AbortSignal),
      expect.any(Function),
    );
    expect(api.print).not.toHaveBeenCalled();

    api.enqueue.mockResolvedValueOnce({ waiting: 3 });
    await queue.click();
    await expect
      .element(
        page.getByText('Added to the queue for Charlie', { exact: true }),
      )
      .toBeVisible();
    await expect.element(status()).toMatchTextContent('3 prints waiting');
    expect(api.submit).toHaveBeenCalledTimes(1);

    await page.getByTestId('printer-picker').click();
    await page.getByRole('menuitemradio', { name: /Henry/u }).click();
    await expect.element(status()).not.toMatchTextContent('3 prints waiting');
  });

  it('rechecks a queue that was unavailable without changing the selected printer', async () => {
    const remember = memory();
    remember.write('plate.printer', 'charlie');
    const api = recording();
    api.checkQueue.mockResolvedValueOnce('queueUnavailable');
    await render(PreparePanel, { props: props(api, { remember }) });

    const queue = page.getByRole('button', { name: 'Add to queue' });
    await expect.element(queue).toBeDisabled();
    await page.getByRole('button', { name: 'Retry queue check' }).click();
    await expect.element(queue).toBeEnabled();
    expect(api.checkQueue).toHaveBeenCalledTimes(2);
    expect(api.checkQueue).toHaveBeenLastCalledWith(
      'charlie',
      expect.any(AbortSignal),
    );
    expect(api.enqueue).not.toHaveBeenCalled();
  });

  it.each([
    'server-slicing/PRINT_QUEUE_UNAVAILABLE',
    'server-slicing/PRINT_QUEUE_PRINTER_UNKNOWN',
  ])('allows another enqueue after a transient %s refusal', async (code) => {
    const remember = memory();
    remember.write('plate.printer', 'charlie');
    const api = recording({ submit: () => Promise.resolve(slicedJob) });
    api.enqueue.mockRejectedValueOnce(
      Object.assign(new Error('Try again'), { code, retryable: true }),
    );
    await render(PreparePanel, { props: props(api, { remember }) });

    const queue = page.getByRole('button', { name: /Add to queue/u });
    await expect.element(queue).toBeEnabled();
    await queue.click();
    await expect.element(page.getByText(code, { exact: true })).toBeVisible();
    await expect.element(queue).toBeEnabled();
    await queue.click();

    await expect.element(status()).toMatchTextContent('2 prints waiting');
    expect(api.enqueue).toHaveBeenCalledTimes(2);
    expect(api.submit).toHaveBeenCalledOnce();
  });

  it('shows a queue refusal in the current language', async () => {
    registerCatalogue('com.github.aux.prusa3d.server-slicing', 'cs', czech);
    const remember = memory();
    remember.write('plate.printer', 'charlie');
    const api = recording({
      submit: () => Promise.resolve(slicedJob),
      enqueue: () =>
        Promise.reject(
          Object.assign(new Error('the queue of this printer is full'), {
            code: 'server-slicing/PRINT_QUEUE_FULL',
          }),
        ),
    });
    locale.set('cs');
    try {
      await render(PreparePanel, { props: props(api, { remember }) });
      const queue = page.getByRole('button', {
        name: 'Přidat do fronty',
        exact: true,
      });
      await expect.element(queue).toBeEnabled();
      await queue.click();
      await expect
        .element(page.getByText('Fronta této tiskárny je plná'))
        .toBeVisible();
      expect(api.print).not.toHaveBeenCalled();
    } finally {
      locale.set('en');
    }
  });

  it('resizes the bed to the printer chosen and keeps the choice', async () => {
    const remember = memory();
    await page.viewport(1440, 900);
    await render(PreparePanel, {
      props: props(recording(), { remember, source: undefined }),
    });

    await page.getByTestId('printer-picker').click();
    await page.getByRole('menuitemradio', { name: /Xavier/u }).click();
    await expect
      .element(status())
      .toMatchTextContent('Xavier · bed 360 × 360 mm');
    expect(remember.read('plate.printer')).toBe('xl');
    await expect
      .element(page.getByText('Add a model to the plate.'))
      .toBeVisible();
  });

  it('rotates with R, removes with Delete and takes it back with Ctrl+Z', async () => {
    // A part 10 × 30 mm near the right edge fits until it is turned.
    const geometry = new BoxGeometry(10, 30, 10);
    const file = new File(
      [
        makeSTL([
          { geometry, matrix: new Matrix4().makeTranslation(240, 100, 5) },
        ]),
      ],
      'tall.stl',
    );
    geometry.dispose();
    await page.viewport(1440, 900);
    await render(PreparePanel, {
      props: props(recording({ read: () => Promise.resolve(file) })),
    });
    await expect.element(status()).toMatchTextContent('1 part');
    const print = page.getByRole('button', { name: 'Print', exact: true });
    await expect.element(print).toBeEnabled();

    await userEvent.keyboard('r');
    await expect
      .element(status())
      .toMatchTextContent('A part is outside the print volume.');
    await expect.element(print).toBeDisabled();

    await userEvent.keyboard('{Control>}z{/Control}');
    await expect.element(print).toBeEnabled();

    await userEvent.keyboard('{Delete}');
    await expect.element(status()).toMatchTextContent('0 parts');
    await userEvent.keyboard('{Control>}z{/Control}');
    await expect.element(status()).toMatchTextContent('1 part');
  });

  it('scales the selected part from the toolbar and blocks a part grown past the volume', async () => {
    const api = recording();
    await page.viewport(1440, 900);
    await render(PreparePanel, { props: props(api) });
    await expect.element(status()).toMatchTextContent('1 part');
    const print = page.getByRole('button', { name: 'Print', exact: true });
    const scale = page.getByLabelText('Scale (%)');
    await expect.element(scale).toHaveValue(100);

    // The box is 30 mm tall and the bed 270 mm, so ten times is too tall.
    await scale.fill('1000');
    await userEvent.keyboard('{Enter}');
    await expect
      .element(status())
      .toMatchTextContent('A part is outside the print volume.');
    await expect.element(print).toBeDisabled();

    await scale.fill('5000');
    await userEvent.keyboard('{Enter}');
    await expect.element(scale).toHaveValue(1000);

    await scale.fill('150');
    await userEvent.keyboard('{Enter}');
    await expect.element(print).toBeEnabled();

    // The scale goes with the selection.
    await page
      .getByLabelText('3D build plate view')
      .click({ position: { x: 5, y: 5 } });
    await expect.element(scale).not.toBeInTheDocument();
  });

  it('sends the settings chosen, and keeps them for the printer', async () => {
    const api = recording();
    const remember = memory();
    await page.viewport(1440, 900);
    await render(PreparePanel, { props: props(api, { remember }) });
    await expect.element(status()).toMatchTextContent('1 part');

    await page.getByTestId('settings-toggle').click();
    await page.getByRole('radio', { name: 'Everywhere' }).click();
    await page.getByRole('button', { name: 'One wall more' }).click();

    await page
      .getByRole('button', { name: 'More ways to finish the plate' })
      .click();
    await page.getByRole('menuitem', { name: 'Slice only' }).click();
    await expect.poll(() => api.submit.mock.calls.length).toBe(1);
    expect(api.submit.mock.calls[0]?.[0].overrides).toEqual({
      support_material: '1',
      perimeters: '3',
    });
    expect(api.print).not.toHaveBeenCalled();
    expect(remember.read('plate.choices.henry')).toContain('"perimeters":"3"');
  });

  it('opens again with the printer and the settings it was left with', async () => {
    // The library's store, over the SDK, against a core that checks every key.
    const core = new StateBackend();
    const first = await core.open();
    await page.viewport(1440, 900);
    const shown = await render(PreparePanel, {
      props: props(recording(), { remember: first.remembered }),
    });
    await expect.element(status()).toMatchTextContent('1 part');

    await page.getByTestId('printer-picker').click();
    await page.getByRole('menuitemradio', { name: /Charlie/u }).click();
    await page.getByTestId('settings-toggle').click();
    await page.getByRole('radio', { name: 'Everywhere' }).click();
    await page.getByRole('button', { name: 'One wall more' }).click();
    await expect
      .poll(() => core.records.get(storeKey(choicesKey('charlie'))))
      .toMatch(/"perimeters":"3"/u);
    await core.settled();
    expect(core.records.get(storeKey(PRINTER_KEY))).toBe('charlie');
    expect(core.refused).toEqual([]);
    await expect
      .element(page.getByTestId('choices-unsaved'))
      .not.toBeInTheDocument();
    await shown.unmount();

    const api = recording();
    const again = await core.open();
    await render(PreparePanel, {
      props: props(api, { remember: again.remembered }),
    });
    await expect.element(status()).toMatchTextContent('Charlie');
    await page
      .getByRole('button', { name: 'More ways to finish the plate' })
      .click();
    await page.getByRole('menuitem', { name: 'Slice only' }).click();
    await expect.poll(() => api.submit.mock.calls.length).toBe(1);
    expect(api.submit.mock.calls[0]?.[0].overrides).toEqual({
      support_material: '1',
      perimeters: '3',
    });
  });

  it('draws the stored printer and settings when they arrive after a model is opened', async () => {
    const core = new StateBackend();
    const stored = JSON.stringify({ settings: { walls: 5 } });
    core.records.set(storeKey(PRINTER_KEY), 'charlie');
    core.records.set(storeKey(choicesKey('charlie')), stored);
    core.records.set(storeKey(choicesKey('henry')), stored);
    const release = core.holdReads();
    const { remembered } = core.connect();
    const api = recording();
    await page.viewport(1440, 900);
    await render(PreparePanel, { props: props(api, { remember: remembered }) });
    await expect.element(status()).toMatchTextContent('1 part');
    await expect.poll(() => api.destinations.mock.calls.length).toBe(1);
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(core.writes).toEqual([]);

    release();
    await expect.element(status()).toMatchTextContent('Charlie');
    await page
      .getByRole('button', { name: 'More ways to finish the plate' })
      .click();
    await page.getByRole('menuitem', { name: 'Slice only' }).click();
    await expect.poll(() => api.submit.mock.calls.length).toBe(1);
    expect(api.submit.mock.calls[0]?.[0].overrides).toEqual({
      perimeters: '5',
    });
    await core.settled();
    for (const printer of ['charlie', 'henry'])
      expect(
        readChoices(String(core.records.get(storeKey(choicesKey(printer)))))
          .changes,
      ).toEqual({ perimeters: '5' });
  });

  it('keeps an edit made before the stored settings arrive, and the stored ones it left alone', async () => {
    const core = new StateBackend();
    core.records.set(
      storeKey(choicesKey('henry')),
      JSON.stringify({ settings: { walls: 5 } }),
    );
    const release = core.holdReads();
    const { remembered } = core.connect();
    const api = recording();
    await page.viewport(1440, 900);
    await render(PreparePanel, { props: props(api, { remember: remembered }) });
    await expect.element(status()).toMatchTextContent('1 part');

    await page.getByTestId('settings-toggle').click();
    await page.getByRole('radio', { name: 'Everywhere' }).click();
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(core.writes).toEqual([]);

    release();
    await expect
      .poll(
        () =>
          readChoices(String(core.records.get(storeKey(choicesKey('henry')))))
            .changes,
      )
      .toEqual({ support_material: '1', perimeters: '5' });
    await page
      .getByRole('button', { name: 'More ways to finish the plate' })
      .click();
    await page.getByRole('menuitem', { name: 'Slice only' }).click();
    await expect.poll(() => api.submit.mock.calls.length).toBe(1);
    expect(api.submit.mock.calls[0]?.[0].overrides).toEqual({
      support_material: '1',
      perimeters: '5',
    });
  });

  it('acts on no printer until the stored one is read', async () => {
    const core = new StateBackend();
    core.records.set(storeKey(PRINTER_KEY), 'xl');
    const release = core.holdReads();
    const { remembered } = core.connect();
    const api = recording();
    await page.viewport(1440, 900);
    await render(PreparePanel, { props: props(api, { remember: remembered }) });
    await expect.element(status()).toMatchTextContent('1 part');

    const print = page.getByRole('button', { name: 'Print', exact: true });
    await expect.element(print).toBeDisabled();
    await expect
      .element(status())
      .toMatchTextContent('Loading your printer and settings.');
    await page
      .getByRole('button', { name: 'More ways to finish the plate' })
      .click();
    await expect
      .element(page.getByRole('menuitem', { name: 'Slice only' }))
      .toHaveAttribute('aria-disabled', 'true');
    await userEvent.keyboard('{Escape}');

    release();
    await expect.element(status()).toMatchTextContent('Xavier');
    await expect.element(print).toBeEnabled();
    await print.click();
    await expect.element(page.getByText('Printing on Xavier')).toBeVisible();
    expect(api.print.mock.calls[0]?.[0].deviceId).toBe('xl');
    await core.settled();
    expect(core.records.get(storeKey(PRINTER_KEY))).toBe('xl');
  });

  it('keeps a printer picked before the stored one is read', async () => {
    const core = new StateBackend();
    core.records.set(storeKey(PRINTER_KEY), 'xl');
    const release = core.holdReads();
    const { remembered } = core.connect();
    await page.viewport(1440, 900);
    await render(PreparePanel, {
      props: props(recording(), { remember: remembered, source: undefined }),
    });

    await page.getByTestId('printer-picker').click();
    await page.getByRole('menuitemradio', { name: /Charlie/u }).click();
    await expect.element(status()).toMatchTextContent('Charlie');
    release();
    await expect
      .poll(() => core.records.get(storeKey(PRINTER_KEY)))
      .toBe('charlie');
    await expect.element(status()).toMatchTextContent('Charlie');
  });

  it('drops every change of the plate with Reset all', async () => {
    const core = new StateBackend();
    core.records.set(
      storeKey(choicesKey('henry')),
      JSON.stringify({ storage: 'local', changes: { perimeters: '5' } }),
    );
    const { remembered } = await core.open();
    const api = recording();
    await page.viewport(1440, 900);
    await render(PreparePanel, { props: props(api, { remember: remembered }) });
    await expect.element(status()).toMatchTextContent('1 part');

    await page.getByTestId('settings-toggle').click();
    await expect
      .element(page.getByTestId('settings-drawer'))
      .toMatchTextContent('1 setting changed');
    await page.getByRole('button', { name: 'Reset all' }).click();
    await expect
      .poll(() =>
        readChoices(String(core.records.get(storeKey(choicesKey('henry'))))),
      )
      .toEqual({
        storage: 'local',
        printer: undefined,
        print: undefined,
        filament: undefined,
        changes: {},
      });
    await page
      .getByRole('button', { name: 'More ways to finish the plate' })
      .click();
    await page.getByRole('menuitem', { name: 'Slice only' }).click();
    await expect.poll(() => api.submit.mock.calls.length).toBe(1);
    expect(api.submit.mock.calls[0]?.[0].overrides).toEqual({});
  });

  it('says so when the printer chosen could not be saved', async () => {
    const core = new StateBackend();
    const { remembered } = await core.open();
    core.refuse = () => 500;
    await page.viewport(1440, 900);
    await render(PreparePanel, {
      props: props(recording(), { remember: remembered, source: undefined }),
    });
    await expect
      .element(page.getByText('Add a model to the plate.'))
      .toBeVisible();
    const unsaved = page.getByTestId('choices-unsaved');
    await expect.element(unsaved).not.toBeInTheDocument();

    await page.getByTestId('printer-picker').click();
    await page.getByRole('menuitemradio', { name: /Xavier/u }).click();
    await expect
      .element(unsaved)
      .toMatchTextContent('Your printer and print settings were not saved.');
    // The choice still applies to the plate on the screen.
    await expect.element(status()).toMatchTextContent('Xavier');
  });

  it('fits a narrow screen without scrolling sideways', async () => {
    await page.viewport(390, 844);
    await render(PreparePanel, {
      props: props(recording(), { source: undefined }),
    });
    await expect
      .element(page.getByRole('button', { name: 'Add' }))
      .toBeVisible();
    await expect
      .element(page.getByRole('button', { name: 'Print', exact: true }))
      .toBeDisabled();
    expect(document.documentElement.scrollWidth).toBeLessThanOrEqual(390);
  });
});

describe('a 3MF on the build plate', () => {
  const pick = async (container: HTMLElement, file: File): Promise<void> => {
    const picker =
      container.querySelector<HTMLInputElement>('input[type="file"]');
    if (!picker) throw new Error('The workspace drew no file picker');
    await page.elementLocator(picker).upload(file);
  };

  it.each(['pick', 'drop'])(
    'puts each object of a 3MF on the plate by %s, where the file put it',
    async (input) => {
      const api = recording();
      await page.viewport(1440, 900);
      const { container } = await render(PreparePanel, {
        props: props(api, { source: undefined }),
      });

      const file = await assembledFile();
      if (input === 'pick') {
        await pick(container, file);
      } else {
        const dataTransfer = new DataTransfer();
        dataTransfer.items.add(file);
        page
          .getByLabelText('3D build plate view')
          .element()
          .dispatchEvent(
            new DragEvent('drop', { bubbles: true, dataTransfer }),
          );
      }

      // The two instances are two parts, not one merged mesh.
      await expect.element(status()).toMatchTextContent('2 parts');
      await expect
        .element(
          page.getByText(
            /print settings, its colour painting and its plates are not imported/u,
          ),
        )
        .toBeVisible();

      await page
        .getByRole('button', { name: 'More ways to finish the plate' })
        .click();
      await page.getByRole('menuitem', { name: 'Save positioned STL' }).click();
      await expect.poll(() => api.save.mock.calls.length).toBe(1);
      const [, name, body] = api.save.mock.calls[0] ?? [];
      expect(name).toMatch(/^assembled-placed-.+\.stl$/u);
      if (!body) throw new Error('No plate was saved');
      const written = new STLLoader().parse(await body.arrayBuffer());
      expect(written.getAttribute('position').count).toBe(24);
      written.computeBoundingBox();
      const bounds = written.boundingBox;
      if (!bounds) throw new Error('The plate has no bounds');
      expect(bounds.min.x).toBeCloseTo(66.2);
      expect(bounds.min.y).toBeCloseTo(25.4);
      expect(bounds.min.z).toBe(0);
      expect(bounds.max.x).toBeCloseTo(127);
      expect(bounds.max.y).toBeCloseTo(86.2);
      expect(bounds.max.z).toBeCloseTo(22.7);
      written.dispose();
    },
  );

  it('says when a 3MF expands beyond the import limits', async () => {
    const { container } = await render(PreparePanel, {
      props: props(recording(), { source: undefined }),
    });
    await pick(container, await loadFixture('large-archive.3mf'));
    await expect
      .element(page.getByText(/The 3MF archive expands to more than 64 MiB\./u))
      .toBeVisible();
    await expect.element(status()).toMatchTextContent('0 parts');
  });

  it('asks for geometry only when a project has unknown part roles', async () => {
    const { container } = await render(PreparePanel, {
      props: props(recording(), { source: undefined }),
    });
    await pick(container, await loadFixture('bambu-unknown-role.3mf'));
    await expect
      .element(page.getByText(/Could not determine the 3MF part roles/u))
      .toBeVisible();
    await expect
      .element(page.getByRole('button', { name: 'Print', exact: true }))
      .toBeDisabled();
  });
});

describe('what the review found', () => {
  it('sends nothing when the plate and the printer change while it is sliced', async () => {
    let finish: (job: Job) => void = () => undefined;
    const api = recording({
      submit: () =>
        new Promise<Job>((resolve) => {
          finish = resolve;
        }),
    });
    await page.viewport(1440, 900);
    await render(PreparePanel, { props: props(api) });
    await expect.element(status()).toMatchTextContent('1 part');

    await page.getByRole('button', { name: 'Print', exact: true }).click();
    await expect.poll(() => api.submit.mock.calls.length).toBe(1);
    await page.getByTestId('printer-picker').click();
    await page.getByRole('menuitemradio', { name: /Xavier/u }).click();
    await userEvent.keyboard('{Delete}');
    await expect.element(status()).toMatchTextContent('0 parts');

    finish(placedJob);
    await expect
      .element(page.getByText(/The plate changed while it was sliced/u))
      .toBeVisible();
    expect(api.print).not.toHaveBeenCalled();
  });

  it("maps each printer to its model's printer preset and slices with the presets that fit it", async () => {
    const api = recording();
    const remember = memory();
    await page.viewport(1440, 900);
    await render(PreparePanel, { props: props(api, { remember }) });
    await expect.element(status()).toMatchTextContent('1 part');
    await expect.poll(() => api.compatible.mock.calls[0]?.[0]).toBe(CORE_ONE);

    await page.getByTestId('printer-picker').click();
    await page.getByRole('menuitemradio', { name: /Xavier/u }).click();
    await expect.poll(() => api.compatible.mock.calls.at(-1)?.[0]).toBe(XL);
    // The XL preset's bed is 360 mm square.
    await expect
      .element(status())
      .toMatchTextContent('Xavier · bed 360 × 360 mm');
    await page
      .getByRole('button', { name: 'More ways to finish the plate' })
      .click();
    await page.getByRole('menuitem', { name: 'Slice only' }).click();
    await expect.poll(() => api.submit.mock.calls.length).toBe(1);
    expect(api.submit.mock.calls[0]?.[0].presets).toEqual({
      printer: XL,
      print: 'vendor:0.20mm SPEED @XLIS',
      filament: 'vendor:Prusament PLA @XLIS',
    });
    // Charlie is an MK4S.
    await page.getByTestId('printer-picker').click();
    await page.getByRole('menuitemradio', { name: /Charlie/u }).click();
    await expect.poll(() => api.compatible.mock.calls.at(-1)?.[0]).toBe(MK4S);
  });

  it('adds every file dropped together and names each one it cannot read', async () => {
    await page.viewport(1440, 900);
    await render(PreparePanel, {
      props: props(recording(), { source: undefined }),
    });
    const drop = (files: File[]): void => {
      const dataTransfer = new DataTransfer();
      for (const file of files) dataTransfer.items.add(file);
      page
        .getByLabelText('3D build plate view')
        .element()
        .dispatchEvent(new DragEvent('drop', { bubbles: true, dataTransfer }));
    };

    drop([
      modelFile('first.stl'),
      modelFile('second.stl'),
      modelFile('third.stl'),
    ]);
    await expect.element(status()).toMatchTextContent('3 parts');

    drop([
      new File(['not a mesh at all'], 'broken.stl'),
      modelFile('fourth.stl'),
    ]);
    await expect.element(status()).toMatchTextContent('4 parts');
    await expect
      .element(
        page.getByText(
          /^broken\.stl: The contents of the file are not in the STL format\./u,
        ),
      )
      .toBeVisible();
  });
});

describe('what the re-check found', () => {
  /** An API whose slice ends only when the test says so. */
  const held = () => {
    let finish: (job: Job) => void = () => undefined;
    const api = recording({
      submit: () =>
        new Promise<Job>((resolve) => {
          finish = resolve;
        }),
    });
    return {
      api,
      finish: (job: Job) => {
        finish(job);
      },
    };
  };

  it('sends nothing when the printer’s bed shrinks while the plate is sliced', async () => {
    const { api, finish } = held();
    await page.viewport(1440, 900);
    const screen = await render(PreparePanel, { props: props(api) });
    await expect.element(status()).toMatchTextContent('1 part');

    await page.getByRole('button', { name: 'Print', exact: true }).click();
    await expect.poll(() => api.submit.mock.calls.length).toBe(1);
    const small = {
      ...henry,
      build_volume: { x_mm: 100, y_mm: 100, z_mm: 20 },
    };
    await screen.rerender({ devices: [small, charlie, xl] });
    await expect
      .element(status())
      .toMatchTextContent('Henry · bed 100 × 100 mm');

    finish(placedJob);
    await expect
      .element(page.getByText(/The plate changed while it was sliced/u))
      .toBeVisible();
    expect(api.print).not.toHaveBeenCalled();
  });

  it('sends nothing once the workspace closes while the plate is sliced', async () => {
    let finish: (job: Job) => void = () => undefined;
    const api = recording({
      job: () =>
        new Promise<Job>((resolve) => {
          finish = resolve;
        }),
    });
    await page.viewport(1440, 900);
    const screen = await render(PreparePanel, { props: props(api) });
    await expect.element(status()).toMatchTextContent('1 part');

    await page.getByRole('button', { name: 'Print', exact: true }).click();
    // The first reading of the job comes after one poll interval.
    await expect
      .poll(() => api.job.mock.calls.length, { timeout: 5000 })
      .toBe(1);
    await screen.unmount();
    finish(slicedJob);
    // Give the print every chance to run.
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(api.print).not.toHaveBeenCalled();
  });

  it('adds a file dropped while a model from Storage is still read', async () => {
    let read: (file: File) => void = () => undefined;
    const api = recording({
      read: () =>
        new Promise<File>((resolve) => {
          read = resolve;
        }),
    });
    await page.viewport(1440, 900);
    await render(PreparePanel, { props: props(api) });
    await expect.poll(() => api.read.mock.calls.length).toBe(1);

    const dataTransfer = new DataTransfer();
    dataTransfer.items.add(modelFile('dropped.stl'));
    page
      .getByLabelText('3D build plate view')
      .element()
      .dispatchEvent(new DragEvent('drop', { bubbles: true, dataTransfer }));
    read(modelFile('from-storage.stl'));

    await expect.element(status()).toMatchTextContent('2 parts');
    expect(page.getByRole('alert').elements()).toHaveLength(0);
  });
});

describe('what the second re-check found', () => {
  it('cannot add to the queue if the printer becomes idle during the first availability check', async () => {
    let finish: () => void = () => undefined;
    const api = recording({
      checkQueue: () =>
        new Promise<undefined>((resolve) => {
          finish = () => {
            resolve(undefined);
          };
        }),
    });
    const remember = memory();
    remember.write('plate.printer', charlie.id);
    const screen = await render(PreparePanel, {
      props: props(api, { remember }),
    });
    const queue = page.getByRole('button', { name: 'Add to queue' });
    await expect.element(queue).toBeDisabled();
    await expect.poll(() => api.checkQueue.mock.calls.length).toBe(1);

    await screen.rerender({
      devices: [
        henry,
        { ...charlie, state: { ...charlie.state, '/state': 'IDLE' } },
        xl,
      ],
    });
    finish();

    await expect
      .element(page.getByRole('button', { name: 'Print', exact: true }))
      .toBeEnabled();
    await expect.element(queue).not.toBeInTheDocument();
    expect(api.enqueue).not.toHaveBeenCalled();
  });

  it.each([
    [
      'while enqueueing',
      false,
      {
        ...charlie,
        state: { ...charlie.state, '/state': 'PAUSED' },
      },
    ],
    [
      'while retrying enqueue',
      true,
      {
        ...charlie,
        build_volume: { x_mm: 240, y_mm: 210, z_mm: 220 },
      },
    ],
  ] as const)(
    'adds nothing from a changed printer %s',
    async (_, retry, changed) => {
      let finish: () => void = () => undefined;
      const pending = new Promise<undefined>((resolve) => {
        finish = () => {
          resolve(undefined);
        };
      });
      const checkPrintQueue = vi.fn(() => Promise.resolve(undefined));
      const enqueueJob = vi.fn(() => Promise.resolve({ waiting: 1 }));
      const client = {} as unknown as ModuleHost['client'];
      const api: PrepareApi = {
        ...prepareOn(client, {
          submitJob: () => Promise.resolve(slicedJob),
          readJob: () => Promise.resolve(slicedJob),
          cancelJob: () =>
            Promise.resolve({ ...slicedJob, state: 'canceled' as const }),
          checkPrintQueue,
          enqueueJob,
          ...presetOperations,
        }),
        destinations: testPrepare.destinations,
        read: testPrepare.read,
        save: testPrepare.save,
      };
      const remember = memory();
      remember.write('plate.printer', charlie.id);
      const screen = await render(PreparePanel, {
        props: props(api, { remember }),
      });
      const queue = page.getByRole('button', { name: /Add to queue/u });
      await expect.element(queue).toBeEnabled();

      if (retry) {
        const code = 'server-slicing/PRINT_QUEUE_UNAVAILABLE';
        enqueueJob.mockRejectedValueOnce(
          Object.assign(new Error('Try again'), { code }),
        );
        await queue.click();
        await expect
          .element(page.getByText(code, { exact: true }))
          .toBeVisible();
        await expect.element(queue).toBeEnabled();
        expect(enqueueJob).toHaveBeenCalledOnce();
      }

      checkPrintQueue.mockReturnValueOnce(pending);
      await queue.click();
      await expect
        .poll(() => checkPrintQueue.mock.calls.length)
        .toBe(retry ? 3 : 2);
      await screen.rerender({ devices: [henry, changed, xl] });
      finish();

      await expect
        .element(page.getByText(/The plate changed while it was sliced/u))
        .toBeVisible();
      expect(enqueueJob).toHaveBeenCalledTimes(retry ? 1 : 0);
      await expect.element(status()).not.toMatchTextContent(/waiting/u);
    },
  );

  it('starts nothing when the bed shrinks while the printer’s storages are read', async () => {
    let storages: (page: unknown) => void = () => undefined;
    const printDeviceFile = vi.fn(() =>
      Promise.resolve({
        command: { command_id: 'c1', ok: true },
        path: 'usb/a.gcode',
      }),
    );
    const client = {
      listDeviceStorages: () =>
        new Promise((resolve) => {
          storages = resolve;
        }),
      printDeviceFile,
    };
    const api: PrepareApi = {
      ...prepareOn(
        // The print path calls these two operations of the client and no other.
        client as unknown as ModuleHost['client'],
        {
          submitJob: () => Promise.resolve(placedJob),
          readJob: () => Promise.resolve(slicedJob),
          cancelJob: () =>
            Promise.resolve({ ...slicedJob, state: 'canceled' as const }),
          checkPrintQueue: () => Promise.resolve(undefined),
          enqueueJob: () => Promise.reject(new Error('printing queues no job')),
          ...presetOperations,
        },
      ),
      destinations: testPrepare.destinations,
      read: testPrepare.read,
      save: testPrepare.save,
    };
    await page.viewport(1440, 900);
    const screen = await render(PreparePanel, { props: props(api) });
    await expect.element(status()).toMatchTextContent('1 part');

    await page.getByRole('button', { name: 'Print', exact: true }).click();
    await expect
      .element(page.getByTestId('print-button'))
      .toMatchTextContent('Sending');
    const small = {
      ...henry,
      build_volume: { x_mm: 100, y_mm: 100, z_mm: 20 },
    };
    await screen.rerender({ devices: [small, charlie, xl] });
    await expect.element(status()).toMatchTextContent('bed 100 × 100 mm');

    storages({
      reported: true,
      items: [
        {
          name: 'usb',
          mountpoint: '/usb',
          read_only: false,
          type: 'USB',
          free_space: 1,
        },
      ],
    });
    await expect
      .element(page.getByText(/The plate changed while it was sliced/u))
      .toBeVisible();
    expect(printDeviceFile).not.toHaveBeenCalled();
  });

  it('sends nothing when the printer starts printing while the plate is sliced', async () => {
    // Henry is chosen, so only its state changes when it starts printing.
    const remember = memory();
    remember.write('plate.printer', 'henry');
    let finish: (job: Job) => void = () => undefined;
    const api = recording({
      submit: () =>
        new Promise<Job>((resolve) => {
          finish = resolve;
        }),
    });
    await page.viewport(1440, 900);
    const screen = await render(PreparePanel, {
      props: props(api, { remember }),
    });
    await expect.element(status()).toMatchTextContent('1 part');

    await page.getByRole('button', { name: 'Print', exact: true }).click();
    await expect.poll(() => api.submit.mock.calls.length).toBe(1);
    const busy = { ...henry, state: { ...henry.state, '/state': 'PRINTING' } };
    await screen.rerender({ devices: [busy, charlie, xl] });

    await expect
      .element(page.getByTestId('printer-picker'))
      .toMatchTextContent('Henry');

    finish(placedJob);
    await expect
      .element(page.getByText(/The plate changed while it was sliced/u))
      .toBeVisible();
    expect(api.print).not.toHaveBeenCalled();
  });

  it('keeps the printer Print was pressed for when the list reorders', async () => {
    const api = recording({
      submit: () => new Promise<Job>(() => undefined),
    });
    await page.viewport(1440, 900);
    const screen = await render(PreparePanel, { props: props(api) });
    await expect.element(status()).toMatchTextContent('1 part');
    await page.getByRole('button', { name: 'Print', exact: true }).click();
    await expect.poll(() => api.submit.mock.calls.length).toBe(1);

    // Henry starting a print would put Xavier first in the list.
    const busy = { ...henry, state: { ...henry.state, '/state': 'PRINTING' } };
    await screen.rerender({ devices: [busy, charlie, xl] });
    await expect
      .element(page.getByTestId('printer-picker'))
      .toMatchTextContent('Henry');
  });

  it('reads no queued file once the workspace has closed', async () => {
    let read: (file: File) => void = () => undefined;
    const api = recording({
      read: () =>
        new Promise<File>((resolve) => {
          read = resolve;
        }),
    });
    await page.viewport(1440, 900);
    const screen = await render(PreparePanel, { props: props(api) });
    await expect.poll(() => api.read.mock.calls.length).toBe(1);

    const queued = modelFile('queued.stl');
    const opened = vi.spyOn(queued, 'arrayBuffer');
    const dataTransfer = new DataTransfer();
    dataTransfer.items.add(queued);
    page
      .getByLabelText('3D build plate view')
      .element()
      .dispatchEvent(new DragEvent('drop', { bubbles: true, dataTransfer }));
    await screen.unmount();
    const stored = modelFile('from-storage.stl');
    const storedOpened = vi.spyOn(stored, 'arrayBuffer');
    read(stored);

    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(storedOpened).not.toHaveBeenCalled();
    expect(opened).not.toHaveBeenCalled();
  });
});

describe('the objects of the plate', () => {
  it('lists the objects beside a wide plate, and slices each with its own settings', async () => {
    const api = recording();
    await page.viewport(1440, 900);
    await render(PreparePanel, { props: props(api) });
    await expect.element(status()).toMatchTextContent('1 part');

    const toggle = page.getByTestId('objects-toggle');
    await expect.element(toggle).toHaveAttribute('aria-expanded', 'true');
    const list = page.getByTestId('object-list');
    await list.getByTestId('object-select').first().click();
    await page.getByTestId('add-setting').click();
    await page.getByRole('option', { name: 'Infill', exact: true }).click();
    const infill = page.getByLabelText('Infill', { exact: true });
    await infill.fill('35');
    infill.element().dispatchEvent(new Event('change', { bubbles: true }));
    await page.getByTestId('add-modifier').click();
    await page.getByRole('menuitem', { name: 'Box' }).nth(2).click();

    await page
      .getByRole('button', { name: 'More ways to finish the plate' })
      .click();
    await page.getByRole('menuitem', { name: 'Slice only' }).click();
    await expect.poll(() => api.submit.mock.calls.length).toBe(1);
    const [storage, name, body] = api.save.mock.calls[0] ?? [];
    expect(storage).toBe('local');
    expect(name).toMatch(/^bracket-plate-[0-9a-f]{32}\.3mf$/u);
    expect(api.submit.mock.calls[0]?.[0].path).toBe(name);
    if (!(body instanceof Blob)) throw new Error('no project was saved');
    const { parts } = await readMeshFile(new File([body], 'plate.3mf'));
    expect(parts[0]?.settings).toEqual({ fill_density: '35%' });
    expect(parts[0]?.modifiers?.map((one) => one.type)).toEqual([
      'SupportBlocker',
    ]);

    // Undo takes the modifier back, and the plate slices again.
    await userEvent.keyboard('{Control>}z{/Control}');
    await expect
      .element(page.getByTestId('modifier-select'))
      .not.toBeInTheDocument();
  });

  it('keeps the list closed beside a narrow plate until it is asked for', async () => {
    await page.viewport(700, 900);
    await render(PreparePanel, { props: props(recording()) });
    await expect.element(status()).toMatchTextContent('1 part');
    const toggle = page.getByTestId('objects-toggle');
    await expect.element(toggle).toHaveAttribute('aria-expanded', 'false');
    await expect
      .element(page.getByTestId('object-list'))
      .not.toBeInTheDocument();
    await toggle.click();
    await expect.element(page.getByTestId('object-list')).toBeVisible();
    await expect.element(toggle).toHaveAttribute('aria-expanded', 'true');
  });
});

const drop = (files: readonly File[]): void => {
  const dataTransfer = new DataTransfer();
  for (const file of files) dataTransfer.items.add(file);
  page
    .getByLabelText('3D build plate view')
    .element()
    .dispatchEvent(new DragEvent('drop', { bubbles: true, dataTransfer }));
};

const faults = () => page.getByTestId('file-faults');

describe('what the import test found', () => {
  it.each<[string, () => File | Promise<File>, RegExp]>([
    [
      'a 3MF with only modifiers',
      failing.modifierOnly,
      /modifier-only\.3mf: The 3MF holds no printable part, only modifiers or supports\./u,
    ],
    [
      'a ZIP with no 3D model',
      failing.noModel,
      /no-model\.3mf: This is not a 3MF model\. The archive holds no 3D model\./u,
    ],
    [
      'a damaged ZIP',
      failing.damaged,
      /corrupt-zip\.3mf: The file is damaged or is not a ZIP archive/u,
    ],
    [
      'an STL with no triangles',
      failing.zeroTriangles,
      /zero-triangles\.stl: The STL file holds no triangles\./u,
    ],
    [
      'an STL cut short',
      failing.truncated,
      /truncated\.stl: The STL file is shorter than its triangle count says/u,
    ],
  ])('names why %s cannot be added', async (_name, make, message) => {
    await page.viewport(1440, 900);
    await render(PreparePanel, {
      props: props(recording(), { source: undefined }),
    });
    drop([await make()]);
    await expect.element(faults()).toMatchTextContent(message);
    expect(faults().element().textContent).not.toMatch(/valid STL, 3MF/u);
    // One file's reason shows at once, with no Show button.
    await expect.element(faults().getByRole('listitem')).toBeVisible();
    expect(
      faults().getByRole('button', { name: 'Show' }).elements(),
    ).toHaveLength(0);
    await expect.element(status()).toMatchTextContent('0 parts');
  });

  it('names one import limit, not all of them', async () => {
    await page.viewport(1440, 900);
    await render(PreparePanel, {
      props: props(recording(), { source: undefined }),
    });
    drop([await loadFixture('too-many-triangles.3mf')]);
    await expect
      .element(faults())
      .toMatchTextContent(/The model has more than 300,000 triangles\./u);
    expect(faults().element().textContent).not.toMatch(/20 MiB|64 MiB/u);
  });

  it('lists every failing file of a batch in one alert that fits a short phone screen', async () => {
    await page.viewport(390, 550);
    await render(PreparePanel, {
      props: props(recording(), { source: undefined }),
    });
    const long = `${'a-very-long-part-name-'.repeat(11)}end.stl`;
    expect(long.length).toBe(249);
    drop([...(await failingBatch()), failing.zeroTriangles(long)]);

    await expect.element(status()).toMatchTextContent('1 part');
    await expect
      .element(faults())
      .toMatchTextContent("10 files couldn't be added");
    expect(page.getByRole('alert').elements()).toHaveLength(1);

    const plate = page
      .getByRole('region', { name: 'Build plate' })
      .element()
      .getBoundingClientRect();
    const box = () => faults().element().getBoundingClientRect();
    // Closed, the alert is one line over the plate, with its title whole.
    const show = faults().getByRole('button', { name: 'Show' });
    await expect.element(show).toHaveAttribute('aria-expanded', 'false');
    const hiddenList = faults().element().querySelector('ul');
    expect(hiddenList?.checkVisibility()).toBe(false);
    expect(box().height).toBeLessThan(plate.height * 0.3);
    const title = faults()
      .element()
      .querySelector<HTMLElement>('[data-slot="alert-title"]');
    if (!title) throw new Error('The alert has no title');
    expect(title.scrollWidth).toBeLessThanOrEqual(title.clientWidth);

    // Open, it names every file, wraps the long name, and scrolls only down.
    await show.click();
    await expect
      .element(faults().getByRole('button', { name: 'Hide' }))
      .toHaveAttribute('aria-expanded', 'true');
    const items = faults().getByRole('listitem');
    expect(items.elements()).toHaveLength(10);
    for (const name of ['truncated.stl', 'png-as-stl.stl', 'cycle.3mf', long])
      expect(
        items.elements().some((item) => item.textContent.startsWith(name)),
        name,
      ).toBe(true);
    expect(box().left).toBeGreaterThanOrEqual(plate.left);
    expect(box().right).toBeLessThanOrEqual(Math.min(plate.right, 390));
    expect(box().bottom - plate.top).toBeLessThanOrEqual(plate.height / 2 + 1);
    // The list scrolls inside a region that the keyboard reaches in every
    // engine, so each reason can be read without a pointer.
    const region = faults().getByRole('region', {
      name: "Files that couldn't be added",
    });
    expect(region.element().getAttribute('tabindex')).toBe('0');
    faults().getByRole('button', { name: 'Dismiss' }).element().focus();
    await userEvent.tab();
    expect(document.activeElement).toBe(region.element());
    const list = region.element();
    expect(list.scrollWidth).toBeLessThanOrEqual(list.clientWidth);
    expect(list.getBoundingClientRect().height).toBeLessThanOrEqual(
      plate.height / 4 + 1,
    );
    list.scrollTop = list.scrollHeight;
    const last = items.elements().at(-1)?.getBoundingClientRect();
    if (!last) throw new Error('The list is empty');
    expect(last.bottom).toBeLessThanOrEqual(
      list.getBoundingClientRect().bottom + 1,
    );
    expect(document.documentElement.scrollWidth).toBeLessThanOrEqual(390);

    // Dismiss closes it and leaves focus on Add, not on the page.
    await faults().getByRole('button', { name: 'Dismiss' }).click();
    await expect.element(faults()).not.toBeInTheDocument();
    expect(document.activeElement).toBe(
      page.getByRole('button', { name: 'Add' }).element(),
    );
    await expect.element(status()).toMatchTextContent('1 part');
  });

  it('gives every control of the toolbar a name from the catalogue', async () => {
    await page.viewport(1440, 900);
    await render(PreparePanel, {
      props: props(recording(), { source: undefined }),
    });
    drop([await loadFixture('prusa-volumes.3mf'), failing.zeroTriangles()]);
    await expect.element(status()).toMatchTextContent('1 part');
    await expect
      .element(page.getByLabelText('Build plate tools'))
      .toBeVisible();

    // A key with no text in the catalogue is shown as the key itself, a
    // dotted name such as `slicer.plate.undo`.
    const rawKey = /^[a-z][\w-]*(?:\.[\w-]+)+$/u;
    const names: string[] = [];
    const workspace = page.getByTestId('prepare-panel').element();
    for (const element of workspace.querySelectorAll<HTMLElement>(
      'button, input, [role], [aria-label], [title]',
    )) {
      for (const attribute of ['aria-label', 'title', 'placeholder'])
        names.push(element.getAttribute(attribute)?.trim() ?? '');
      names.push(element.textContent.trim());
      if (element instanceof HTMLInputElement)
        for (const label of element.labels ?? [])
          names.push(label.textContent.trim());
    }
    const undo = page.getByRole('button', { name: 'Undo', exact: true });
    await expect.element(undo).toBeInTheDocument();
    // The object list names each object by its file, which is dotted too.
    expect(
      names.filter((name) => rawKey.test(name) && name !== 'prusa-volumes.3mf'),
    ).toEqual([]);

    // The same holds in Czech.
    registerCatalogue('com.github.aux.prusa3d.server-slicing', 'cs', czech);
    locale.set('cs');
    try {
      await expect
        .element(page.getByRole('button', { name: 'Zpět', exact: true }))
        .toBeInTheDocument();
      const czechNames = [...workspace.querySelectorAll('[aria-label]')].map(
        (element) => element.getAttribute('aria-label') ?? '',
      );
      expect(
        czechNames.filter(
          (name) => rawKey.test(name) && name !== 'prusa-volumes.3mf',
        ),
      ).toEqual([]);
    } finally {
      locale.set('en');
    }
  });
});
