// The preset pickers when the server has no PrusaSlicer 2 to read presets
// from: they say so, and they do not blame the printer.
import { createRawSnippet } from 'svelte';
import { page } from 'vitest/browser';
import { describe, expect, it } from 'vitest';
import { render } from 'vitest-browser-svelte';

import { t } from '../../test/fakes';
import PresetPickers from './preset-pickers.svelte';

const none = createRawSnippet(() => ({ render: () => '<span></span>' }));

const setup = (code: string | undefined, noSlicer: boolean) =>
  render(PresetPickers, {
    props: {
      printers: [],
      chosenPrinter: undefined,
      autoPrinter: undefined,
      prints: [],
      print: undefined,
      filaments: [],
      filament: undefined,
      loading: false,
      noSlicer,
      fault: { code, title: 'Refused', detail: 'The server said no' },
      t,
      actions: none,
      onPrinter: () => undefined,
      onPrint: () => undefined,
      onFilament: () => undefined,
    },
  });

describe('the preset pickers', () => {
  it('say that no PrusaSlicer 2 is installed when the server has none', async () => {
    await setup('server-slicing/NO_SLICER', true);
    await expect
      .element(page.getByText(t('slicer.presets.noSlicerNote')))
      .toBeVisible();
    await expect
      .element(page.getByText(t('slicer.presets.chooseNote')))
      .not.toBeInTheDocument();
    await expect.element(page.getByRole('alert')).not.toBeInTheDocument();
    await expect
      .element(page.getByRole('combobox', { name: t('slicer.presets.print') }))
      .toHaveAttribute('placeholder', t('slicer.presets.noSlicer'));
  });

  it('show any other refusal as a fault and ask for a printer preset', async () => {
    await setup('server-slicing/INVALID', false);
    await expect.element(page.getByRole('alert')).toBeVisible();
    await expect
      .element(page.getByText(t('slicer.presets.chooseNote')))
      .toBeVisible();
    await expect
      .element(page.getByText(t('slicer.presets.noSlicerNote')))
      .not.toBeInTheDocument();
  });

  it("keep a fault of the person's own presets beside the missing slicer", async () => {
    await setup(undefined, true);
    await expect.element(page.getByRole('alert')).toBeVisible();
    await expect
      .element(page.getByText(t('slicer.presets.noSlicerNote')))
      .toBeVisible();
  });
});
