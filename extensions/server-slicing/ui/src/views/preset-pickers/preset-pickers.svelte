<!--
  The three presets the plate is sliced with: the printer preset, mapped from
  the printer of the fleet unless one is chosen by hand, and the print and
  filament presets that fit it, the person's own first. The print and the
  filament each carry the actions of the person's own presets.
-->
<script lang="ts">
  import type { FaultText } from '@prusa/connect-ui/i18n';
  import { Combobox, FaultAlert, Label } from '@prusa/connect-ui/primitives';
  import type { Snippet } from 'svelte';

  import type { PrinterPreset, Translate } from '../../api';
  import type { PresetChoice } from '../../plate/presets';
  import type { SettingSection } from '../../settings/types';

  let {
    printers,
    chosenPrinter,
    autoPrinter,
    prints,
    print,
    filaments,
    filament,
    loading,
    fault,
    t,
    actions,
    onPrinter,
    onPrint,
    onFilament,
  }: {
    printers: readonly PrinterPreset[];
    /** The printer preset chosen by hand, undefined while it is mapped. */
    chosenPrinter: string | undefined;
    /** The printer preset the fleet's printer maps to. */
    autoPrinter: string | undefined;
    prints: readonly PresetChoice[];
    print: string | undefined;
    filaments: readonly PresetChoice[];
    filament: string | undefined;
    /** What fits the printer preset is being read. */
    loading: boolean;
    fault: FaultText | undefined;
    t: Translate;
    /** The actions of the print or the filament preset. */
    actions: Snippet<[SettingSection]>;
    onPrinter: (id: string | undefined) => void;
    onPrint: (id: string) => void;
    onFilament: (id: string) => void;
  } = $props();

  const id = $props.id();

  const NO_SLICER = 'server-slicing/NO_SLICER';

  const nameOf = (preset: string | undefined): string =>
    printers.find((one) => one.id === preset)?.name ?? '';

  // Presets come from the vendor bundle of an installed PrusaSlicer 2. With
  // none installed the server refuses the list, and no printer can match.
  const noSlicer = $derived(fault?.code === NO_SLICER);

  // A printer the page cannot match to one preset for certain waits for the
  // person to choose.
  const autoText = $derived.by(() => {
    if (noSlicer) return t('slicer.presets.noSlicer');
    return autoPrinter === undefined
      ? t('slicer.presets.choose')
      : t('slicer.presets.auto', { name: nameOf(autoPrinter) });
  });

  const emptyText = $derived.by(() => {
    if (noSlicer) return t('slicer.presets.noSlicer');
    return loading ? t('slicer.presets.loading') : t('slicer.presets.none');
  });

  const printerItems = $derived(
    printers.map((one) => ({
      value: one.id,
      label:
        one.source === 'profile'
          ? t('slicer.presets.saved', { name: one.name })
          : one.name,
    })),
  );

  const labelOf = (one: PresetChoice): string => {
    if (one.source === 'user')
      return t('slicer.presets.own', { name: one.name });
    if (one.source === 'profile')
      return t('slicer.presets.saved', { name: one.name });
    return one.detail ? `${one.name} · ${one.detail}` : one.name;
  };

  const itemsOf = (choices: readonly PresetChoice[]) =>
    choices.map((one) => ({ value: one.id, label: labelOf(one) }));
</script>

<div class="grid gap-3" data-part="preset-pickers">
  <div class="grid gap-1">
    <Label for="{id}-printer">{t('slicer.presets.printer')}</Label>
    <Combobox
      id="{id}-printer"
      items={printerItems}
      value={chosenPrinter}
      label={t('slicer.presets.printer')}
      placeholder={autoText}
      noneLabel={autoText}
      onPick={(value: string | undefined) => {
        onPrinter(value);
      }}
    />
    {#if noSlicer}
      <p class="text-xs text-muted-foreground" data-part="printer-no-slicer">
        {t('slicer.presets.noSlicerNote')}
      </p>
    {:else if chosenPrinter === undefined && autoPrinter !== undefined}
      <p class="text-xs text-muted-foreground" data-part="printer-auto">
        {t('slicer.presets.autoNote')}
      </p>
    {:else if chosenPrinter === undefined}
      <p class="text-xs text-muted-foreground" data-part="printer-unmatched">
        {t('slicer.presets.chooseNote')}
      </p>
    {/if}
  </div>

  <!-- The note above says what a missing slicer means and what to do. -->
  {#if !noSlicer}
    <FaultAlert {fault} />
  {/if}

  {#each [{ section: 'print' as const, choices: prints, value: print, pick: onPrint }, { section: 'filament' as const, choices: filaments, value: filament, pick: onFilament }] as row (row.section)}
    <div class="grid gap-1">
      <Label for="{id}-{row.section}"
        >{t(`slicer.presets.${row.section}`)}</Label
      >
      <div class="flex items-center gap-1">
        <div class="min-w-0 flex-1">
          <Combobox
            id="{id}-{row.section}"
            items={itemsOf(row.choices)}
            value={row.value}
            label={t(`slicer.presets.${row.section}`)}
            placeholder={emptyText}
            onPick={(value: string | undefined) => {
              if (value !== undefined) row.pick(value);
            }}
          />
        </div>
        {@render actions(row.section)}
      </div>
    </div>
  {/each}
</div>
