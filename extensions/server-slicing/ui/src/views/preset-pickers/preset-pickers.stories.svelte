<script module lang="ts">
  import { defineMeta } from '@storybook/addon-svelte-csf';

  import { filamentChoices, printChoices } from '../../plate/presets';
  import { t } from '../../test/fakes';
  import { compatibleOf, CORE_ONE, presetList } from '../../test/presets';
  import PresetPickers from './preset-pickers.svelte';

  const fits = compatibleOf(CORE_ONE);
  const own = [
    {
      id: 'a1',
      kind: 'print' as const,
      name: 'Strong walls',
      base: 'vendor:0.20mm SPEED @COREONE',
      values: { perimeters: '5' },
    },
  ];

  const { Story } = defineMeta({
    title: 'Server slicing/PresetPickers',
    component: PresetPickers,
    args: {
      printers: presetList.printers,
      chosenPrinter: undefined,
      autoPrinter: CORE_ONE,
      prints: printChoices(fits, own),
      print: 'user:a1',
      filaments: filamentChoices(fits, fits.default_print, own),
      filament: fits.default_filament,
      loading: false,
      noSlicer: false,
      fault: undefined,
      t,
      onPrinter: () => undefined,
      onPrint: () => undefined,
      onFilament: () => undefined,
    },
  });
</script>

{#snippet none()}{/snippet}

<Story name="Mapped printer" args={{ actions: none }} />
<Story
  name="Printer chosen by hand"
  args={{ actions: none, chosenPrinter: presetList.printers[2]?.id }}
/>
<Story
  name="Loading"
  args={{
    actions: none,
    prints: [],
    filaments: [],
    print: undefined,
    filament: undefined,
    loading: true,
  }}
/>
<Story
  name="Failed"
  args={{
    actions: none,
    prints: [],
    filaments: [],
    print: undefined,
    filament: undefined,
    fault: {
      code: 'server-slicing/INVALID',
      title: 'The module did not accept that',
      detail: 'the preset is not in the bundle',
    },
  }}
/>
<Story
  name="No PrusaSlicer 2 installed"
  args={{
    noSlicer: true,
    printers: [],
    autoPrinter: undefined,
    actions: none,
    prints: [],
    filaments: [],
    print: undefined,
    filament: undefined,
    fault: {
      code: 'server-slicing/NO_SLICER',
      title: 'No installed slicer can slice it',
      detail:
        'STL jobs with saved INI profiles need an installed PrusaSlicer 2.x',
    },
  }}
/>
