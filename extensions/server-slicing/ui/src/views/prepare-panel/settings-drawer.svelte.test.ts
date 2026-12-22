// The settings drawer of the workspace: its modes, the search, the marker of
// a changed setting, the person's own presets, and what of it is kept.
import { page, userEvent } from 'vitest/browser';
import { describe, expect, it, vi } from 'vitest';
import { render } from 'vitest-browser-svelte';

import { t } from '../../test/fakes';
import { StateBackend } from '../../test/module-state';
import { CORE_ONE, OwnPresetServer, refusalOf } from '../../test/presets';
import { sliceOnly } from '../../test/workspace';
import { readChoices, choicesKey } from '../../plate/print-settings';
import {
  movedId,
  OLD_INDEX_KEY,
  oldPresetKey,
} from '../../plate/user-presets.svelte';
import type { Job } from '../../api';
import type { PrepareApi } from './prepare-api';
import {
  charlie,
  henry,
  memory,
  printer,
  testPrepare,
  xl,
} from './prepare-fixtures';
import PreparePanel from './prepare-panel.svelte';

const recording = (presets = new OwnPresetServer()) => ({
  ...testPrepare,
  ownPresets: presets,
  // The job runs until the test ends, so the plate stays in Prepare with its
  // drawer while a test reads the settings it was sliced with.
  job: (_id: string, signal: AbortSignal) =>
    new Promise<Job>((_resolve, reject) => {
      signal.addEventListener('abort', () => {
        reject(new Error('aborted'));
      });
    }),
  submit: vi.fn(testPrepare.submit),
  compatible: vi.fn(testPrepare.compatible),
  values: vi.fn(testPrepare.values),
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

const drawer = () => page.getByTestId('settings-drawer');
const status = () => page.getByTestId('plate-status');

/** The field of one setting, once the drawer draws it. */
const field = async (key: string) => {
  const selector = `[data-part="settings-drawer"] [data-setting="${key}"]`;
  await expect.poll(() => document.querySelector(selector)).not.toBeNull();
  const found = document.querySelector(selector);
  if (!(found instanceof HTMLElement)) throw new Error(`no field ${key}`);
  return page.elementLocator(found);
};

/** A server whose list of the person's own presets cannot be read. */
class FailingList extends OwnPresetServer {
  override readonly list = () =>
    Promise.reject(refusalOf('server-slicing/UNAVAILABLE', 503));
}

describe('the settings drawer', () => {
  it("says no PrusaSlicer 2 is installed when the person's own presets fail too", async () => {
    const remember = memory();
    remember.write('plate.drawer', 'open');
    const api = {
      ...recording(new FailingList()),
      presets: () => Promise.reject(refusalOf('server-slicing/NO_SLICER', 409)),
    };
    await page.viewport(1440, 900);
    await render(PreparePanel, { props: props(api, { remember }) });

    await expect
      .element(drawer().getByText(t('slicer.presets.noSlicerNote')))
      .toBeVisible();
    await expect
      .element(drawer().getByText(t('slicer.presets.chooseNote')))
      .not.toBeInTheDocument();
    // The fault of the person's own presets still shows.
    await expect.element(drawer().getByRole('alert')).toBeVisible();
  });

  it('refreshes the stale drawer when the preset was moved and edited elsewhere', async () => {
    const remember = memory();
    remember.write('plate.drawer', 'open');
    const old = 'old';
    const draft = {
      kind: 'print',
      name: 'Old print preset',
      base: 'vendor:0.20mm SPEED @COREONE',
      values: {},
    } as const;
    remember.write(OLD_INDEX_KEY, JSON.stringify([old]));
    remember.write(oldPresetKey(old), JSON.stringify(draft));
    const choice = choicesKey('henry');
    remember.write(choice, JSON.stringify({ print: `user:${old}` }));

    const server = new OwnPresetServer();
    server.refusePut = () => refusalOf('server-slicing/INVALID', 400);
    await page.viewport(1440, 900);
    await render(PreparePanel, {
      props: props(recording(server), { remember }),
    });
    await drawer().getByText('Manage unavailable personal presets').click();
    await drawer()
      .getByRole('button', { name: 'Delete Old print preset?' })
      .click();

    server.refusePut = undefined;
    const id = movedId(old);
    await server.put(id, draft, undefined, true);
    await server.put(id, { ...draft, name: 'Edited print preset' });
    await page
      .getByRole('alertdialog')
      .getByRole('button', { name: 'Delete', exact: true })
      .click();

    await expect
      .element(drawer().getByText('Manage unavailable personal presets'))
      .not.toBeInTheDocument();
    expect(server.presets.map((preset) => preset.name)).toEqual([
      'Edited print preset',
    ]);
    expect(server.deleted.has(id)).toBe(false);
    await expect
      .element(drawer().getByRole('combobox', { name: 'Print preset' }))
      .toHaveValue('Edited print preset (yours)');
    expect(readChoices(remember.read(choice)).print).toBe(`user:${id}`);
    expect(remember.read(oldPresetKey(old))).toBe('');
  });

  it('deletes unavailable personal presets and discards a rejected migration', async () => {
    const remember = memory();
    remember.write('plate.drawer', 'open');
    remember.write(OLD_INDEX_KEY, JSON.stringify(['broken']));
    remember.write(
      oldPresetKey('broken'),
      JSON.stringify({
        kind: 'print',
        name: 'Old print preset',
        base: 'profile:missing',
        values: {},
      }),
    );
    const server = new OwnPresetServer();
    server.presets.push({
      id: 'stored',
      name: 'Stored print preset',
      kind: 'print',
      base: 'profile:missing',
      values: {},
      problem: 'Stored base preset is missing',
    });
    for (const printer of ['COREONE', 'MK4S']) {
      server.presets.push({
        id: printer,
        name: `Valid ${printer} preset`,
        kind: 'print',
        base: `vendor:0.20mm SPEED @${printer}`,
        values: {},
      });
    }
    server.refusePut = () =>
      refusalOf('server-slicing/INVALID', 400, 'The base preset is missing');
    const api = recording(server);
    api.compatible.mockRejectedValue(new Error('The catalog was unavailable'));
    await page.viewport(1440, 900);
    await render(PreparePanel, { props: props(api, { remember }) });

    await expect.element(drawer()).toHaveAttribute('data-mode', 'simple');
    await drawer().getByText('Manage unavailable personal presets').click();
    await expect
      .element(drawer().getByText('The base preset is missing'))
      .toBeVisible();
    await expect
      .element(drawer().getByRole('button', { name: /^Delete Valid/u }))
      .not.toBeInTheDocument();

    for (const name of ['Old print preset', 'Stored print preset']) {
      await drawer()
        .getByRole('button', { name: `Delete ${name}?` })
        .click();
      await page
        .getByRole('alertdialog')
        .getByRole('button', { name: 'Delete', exact: true })
        .click();
      await expect
        .element(drawer().getByText(name, { exact: true }))
        .not.toBeInTheDocument();
    }
    expect(server.presets.map((preset) => preset.id)).toEqual([
      'COREONE',
      'MK4S',
    ]);
    expect(server.deleted).toEqual(new Set([movedId('broken'), 'stored']));
    expect(remember.read(oldPresetKey('broken'))).toBe('');
    expect(remember.read(OLD_INDEX_KEY)).toBe('[]');
  });

  it('stands open beside a wide plate until it is closed, and keeps that and the mode chosen', async () => {
    const remember = memory();
    await page.viewport(1440, 900);
    const shown = await render(PreparePanel, {
      props: props(recording(), { remember }),
    });
    await expect.element(status()).toMatchTextContent('1 part');
    await expect.element(drawer()).toHaveAttribute('data-mode', 'simple');
    const toggle = page.getByTestId('settings-toggle');
    await expect.element(toggle).toHaveAttribute('aria-expanded', 'true');
    // The toggle names the layer, the material and the infill.
    await expect.element(toggle).toMatchTextContent('0.2 mm · PLA · 15 %');
    await expect
      .element(page.getByRole('radio', { name: 'Everywhere' }))
      .toBeVisible();
    await page.getByRole('radio', { name: 'Advanced' }).click();
    await expect.element(drawer()).toHaveAttribute('data-mode', 'advanced');
    await expect
      .element(page.getByRole('button', { name: 'Layers and perimeters' }))
      .toBeVisible();
    await page.getByRole('button', { name: 'Close the settings' }).click();
    await expect.element(drawer()).not.toBeInTheDocument();
    expect(remember.read('plate.drawer')).toBe('closed');
    await shown.unmount();

    // The next visit starts as this one was left.
    await render(PreparePanel, { props: props(recording(), { remember }) });
    await expect.element(status()).toMatchTextContent('1 part');
    await expect.element(drawer()).not.toBeInTheDocument();
    await toggle.click();
    await expect.element(drawer()).toHaveAttribute('data-mode', 'advanced');
    expect(remember.read('plate.drawer')).toBe('open');
  });

  it('opens over a narrow plate only when asked, whatever a wide one was left as', async () => {
    const remember = memory();
    remember.write('plate.drawer', 'open');
    await page.viewport(700, 900);
    await render(PreparePanel, { props: props(recording(), { remember }) });
    await expect.element(status()).toMatchTextContent('1 part');
    await expect.element(drawer()).not.toBeInTheDocument();
    await page.getByTestId('settings-toggle').click();
    await expect.element(drawer()).toBeVisible();
    await page.getByRole('button', { name: 'Close the settings' }).click();
    await expect.element(drawer()).not.toBeInTheDocument();
    // How a wide plate opens is not changed by it.
    expect(remember.read('plate.drawer')).toBe('open');
  });

  it('finds a setting of either preset, in any mode, by its words', async () => {
    const remember = memory();
    remember.write('plate.settingsMode', 'advanced');
    await page.viewport(1440, 900);
    await render(PreparePanel, { props: props(recording(), { remember }) });

    const search = page.getByRole('searchbox', { name: 'Search the settings' });
    await search.fill('nozzle temperature');
    await expect.element(await field('temperature')).toBeVisible();
    // A search names a setting by its full label, out of its group.
    await expect
      .element(await field('temperature'))
      .toMatchTextContent('Nozzle temperature');
    await search.fill('perimeter generator');
    await expect.element(await field('perimeter_generator')).toBeVisible();
    await search.fill('no setting is called this');
    await expect.element(page.getByText(/No setting matches/u)).toBeVisible();
    await userEvent.keyboard('{Escape}');
    await expect
      .element(page.getByRole('button', { name: 'Layers and perimeters' }))
      .toBeVisible();
  });

  it('marks a changed setting, sends it, and gives the preset’s back', async () => {
    const remember = memory();
    remember.write('plate.settingsMode', 'advanced');
    const api = recording();
    await page.viewport(1440, 900);
    await render(PreparePanel, { props: props(api, { remember }) });
    await expect.element(status()).toMatchTextContent('1 part');

    await page.getByRole('button', { name: 'Layers and perimeters' }).click();
    const walls = (await field('perimeters')).getByRole('textbox');
    await expect.element(walls).toHaveValue('2');
    await walls.fill('4');
    walls.element().dispatchEvent(new Event('change', { bubbles: true }));
    await expect
      .element(await field('perimeters'))
      .toHaveAttribute('data-modified', 'true');
    await expect.element(drawer()).toMatchTextContent('1 setting changed');

    // A value PrusaSlicer does not take is not applied.
    const again = (await field('perimeters')).getByRole('textbox');
    await again.fill('-3');
    again.element().dispatchEvent(new Event('change', { bubbles: true }));
    await expect.element(again).toHaveAttribute('aria-invalid', 'true');

    await sliceOnly();
    await expect.poll(() => api.submit.mock.calls.length).toBe(1);
    expect(api.submit.mock.calls[0]?.[0].overrides).toEqual({
      perimeters: '4',
    });

    await (
      await field('perimeters')
    )
      .getByRole('button', { name: "Use the preset's Perimeters" })
      .click();
    await expect
      .element(await field('perimeters'))
      .not.toHaveAttribute('data-modified');
    expect(readChoices(remember.read(choicesKey('henry'))).changes).toEqual({});
  });

  it("saves the changes as the person's own preset, renames it and deletes it", async () => {
    const core = new StateBackend();
    const first = await core.open();
    first.remembered.write('plate.settingsMode', 'advanced');
    const server = new OwnPresetServer();
    const api = recording(server);
    await page.viewport(1440, 900);
    const shown = await render(PreparePanel, {
      props: props(api, { remember: first.remembered }),
    });
    await expect.element(status()).toMatchTextContent('1 part');

    await page.getByRole('button', { name: 'Layers and perimeters' }).click();
    const walls = (await field('perimeters')).getByRole('textbox');
    await walls.fill('5');
    walls.element().dispatchEvent(new Event('change', { bubbles: true }));

    await page.getByRole('button', { name: 'Print preset actions' }).click();
    await page.getByRole('menuitem', { name: 'Save as preset' }).click();
    await page.getByRole('textbox', { name: 'Name' }).fill('Strong walls');
    await page
      .getByRole('dialog')
      .getByRole('button', { name: 'Save as preset' })
      .click();
    await expect
      .element(page.getByRole('combobox', { name: 'Print preset' }))
      .toHaveValue('Strong walls (yours)');
    // The change is the preset's now, so nothing is marked changed.
    await expect.element(drawer()).toMatchTextContent('No setting changed');
    await expect.element(walls).toHaveValue('5');

    await sliceOnly();
    await expect.poll(() => api.submit.mock.calls.length).toBe(1);
    expect(api.submit.mock.calls[0]?.[0]).toMatchObject({
      presets: {
        printer: CORE_ONE,
        print: 'vendor:0.20mm SPEED @COREONE',
      },
      overrides: { perimeters: '5' },
    });
    await core.settled();
    expect(core.refused).toEqual([]);
    // The preset is the server's, and the module store holds none.
    expect(server.presets).toMatchObject([
      { name: 'Strong walls', values: { perimeters: '5' } },
    ]);
    expect(
      [...core.records.values()].some((value) =>
        String(value).includes('Strong walls'),
      ),
    ).toBe(false);
    await shown.unmount();

    // The preset is there the next time the page opens.
    const again = await core.open();
    await render(PreparePanel, {
      props: props(recording(server), { remember: again.remembered }),
    });
    await expect
      .element(page.getByRole('combobox', { name: 'Print preset' }))
      .toHaveValue('Strong walls (yours)');

    await page.getByRole('button', { name: 'Print preset actions' }).click();
    await page.getByRole('menuitem', { name: 'Rename' }).click();
    await page.getByRole('textbox', { name: 'Name' }).fill('Five walls');
    await page
      .getByRole('dialog')
      .getByRole('button', { name: 'Rename' })
      .click();
    await expect
      .element(page.getByRole('combobox', { name: 'Print preset' }))
      .toHaveValue('Five walls (yours)');
    expect(server.presets.map((one) => one.name)).toEqual(['Five walls']);

    await page.getByRole('button', { name: 'Print preset actions' }).click();
    await page.getByRole('menuitem', { name: 'Delete' }).click();
    await page
      .getByRole('alertdialog')
      .getByRole('button', { name: 'Delete' })
      .click();
    await expect
      .element(page.getByRole('combobox', { name: 'Print preset' }))
      .toHaveValue('0.20mm SPEED @COREONE');
    expect(server.presets).toEqual([]);
    await page.getByRole('button', { name: 'Layers and perimeters' }).click();
    await expect
      .element((await field('perimeters')).getByRole('textbox'))
      .toHaveValue('2');
  });

  // A plate that chose a preset kept in the module store lost it once the
  // preset was moved to the server under another id.
  it('keeps a plate on its own preset when the preset moves to the server', async () => {
    const remember = memory();
    remember.write('plate.settingsMode', 'advanced');
    const old = '00000000000a';
    remember.write(OLD_INDEX_KEY, JSON.stringify([old]));
    remember.write(
      oldPresetKey(old),
      JSON.stringify({
        kind: 'print',
        name: 'Five walls',
        base: 'vendor:0.20mm SPEED @COREONE',
        values: { perimeters: '5' },
      }),
    );
    remember.write(
      choicesKey('henry'),
      JSON.stringify({ print: `user:${old}`, changes: {} }),
    );
    const server = new OwnPresetServer();
    const api = recording(server);
    await page.viewport(1440, 900);
    await render(PreparePanel, { props: props(api, { remember }) });
    await expect.element(status()).toMatchTextContent('1 part');
    await expect
      .element(page.getByRole('combobox', { name: 'Print preset' }))
      .toHaveValue('Five walls (yours)');
    expect(server.presets.map((one) => one.id)).toEqual([movedId(old)]);
    expect(readChoices(remember.read(choicesKey('henry'))).print).toBe(
      `user:${movedId(old)}`,
    );

    await sliceOnly();
    await expect.poll(() => api.submit.mock.calls.length).toBe(1);
    expect(api.submit.mock.calls[0]?.[0]).toMatchObject({
      presets: { print: 'vendor:0.20mm SPEED @COREONE' },
      overrides: { perimeters: '5' },
    });
  });

  it('drops the changes of one preset with the vendor’s preset', async () => {
    const remember = memory();
    remember.write('plate.settingsMode', 'expert');
    remember.write(
      choicesKey('henry'),
      JSON.stringify({ changes: { perimeters: '4', temperature: '230' } }),
    );
    await page.viewport(1440, 900);
    await render(PreparePanel, { props: props(recording(), { remember }) });
    await expect.element(drawer()).toMatchTextContent('2 settings changed');

    await page.getByRole('button', { name: 'Filament preset actions' }).click();
    await page
      .getByRole('menuitem', { name: "Use the vendor's preset" })
      .click();
    await expect.element(drawer()).toMatchTextContent('1 setting changed');
    expect(readChoices(remember.read(choicesKey('henry'))).changes).toEqual({
      perimeters: '4',
    });
  });

  it('slices with a printer preset chosen by hand', async () => {
    const remember = memory();
    remember.write('plate.drawer', 'open');
    const api = recording();
    await page.viewport(1440, 900);
    await render(PreparePanel, { props: props(api, { remember }) });
    await expect.element(page.getByTestId('printer-auto')).toBeVisible();

    await page.getByRole('combobox', { name: 'Printer preset' }).click();
    await page
      .getByRole('option', { name: 'Original Prusa MK4S HF0.4 nozzle' })
      .click();
    await expect
      .element(page.getByTestId('printer-auto'))
      .not.toBeInTheDocument();
    await sliceOnly();
    await expect.poll(() => api.submit.mock.calls.length).toBe(1);
    expect(api.submit.mock.calls[0]?.[0].presets).toEqual({
      printer: 'vendor:Original Prusa MK4S HF0.4 nozzle',
      print: 'vendor:0.20mm SPEED @MK4S',
      filament: 'vendor:Prusament PLA @MK4S',
    });
  });

  it('slices with no printer preset until one is chosen for a printer it cannot match', async () => {
    const remember = memory();
    remember.write('plate.drawer', 'open');
    const voron = printer('voron', 'Vera', 'IDLE', { model: 'Voron 2.4' });
    const api = recording();
    await page.viewport(1440, 900);
    await render(PreparePanel, {
      props: props(api, { remember, devices: [voron] }),
    });
    await expect.element(status()).toMatchTextContent('1 part');
    await expect.element(page.getByTestId('printer-unmatched')).toBeVisible();
    await expect
      .element(page.getByRole('button', { name: 'Print', exact: true }))
      .toBeDisabled();
    expect(api.compatible).not.toHaveBeenCalled();

    await page.getByRole('combobox', { name: 'Printer preset' }).click();
    await page
      .getByRole('option', { name: 'Prusa CORE One HF0.4 nozzle' })
      .click();
    await expect.poll(() => api.compatible.mock.calls[0]?.[0]).toBe(CORE_ONE);
    await expect
      .element(page.getByRole('button', { name: 'Print', exact: true }))
      .toBeEnabled();
  });
});
