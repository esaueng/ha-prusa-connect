<!--
  The five settings of the Simple mode: the layer height, the supports, the
  infill, the walls and the brim, and the storage the files are saved in.
  Each change writes the PrusaSlicer settings it stands for over the presets.
-->
<script lang="ts">
  import { Minus, Plus } from '@lucide/svelte';
  import { formatNumber } from '@prusa/connect-ui/i18n';
  import {
    Button,
    Label,
    Select,
    SelectContent,
    SelectItem,
    SelectTrigger,
    SelectValue,
    Slider,
    Switch,
    ToggleGroup,
    ToggleGroupItem,
  } from '@prusa/connect-ui/primitives';

  import type { Translate } from '../../api';
  import {
    BRIM_MM,
    layerHeightsFor,
    type PrintSettings,
    SUPPORTS,
  } from '../../plate/print-settings';
  import type { Destination } from '../prepare-panel/prepare-api';

  let {
    shown,
    nozzleMM,
    presetBrimMM,
    destinations,
    storage,
    t,
    onChange,
    onStorage,
  }: {
    /** What the job slices with, after every change. */
    shown: PrintSettings;
    /** The nozzle of the printer preset, which bounds the layer height. */
    nozzleMM?: number | undefined;
    /** The brim of the presets, which the switch turns back on. */
    presetBrimMM: number | undefined;
    destinations: readonly Destination[];
    storage: Destination | undefined;
    t: Translate;
    onChange: (settings: PrintSettings) => void;
    onStorage: (name: string) => void;
  } = $props();

  const id = $props.id();
  const layers = $derived(
    [
      ...new Set([
        ...layerHeightsFor(nozzleMM),
        ...(shown.layer_height_mm === undefined ? [] : [shown.layer_height_mm]),
      ]),
    ].sort((a, b) => a - b),
  );
  const walls = $derived(shown.walls ?? 2);

  /** The brim the switch turns on: the presets' own, or BRIM_MM. */
  const brimOn = (): number =>
    presetBrimMM !== undefined && presetBrimMM > 0 ? presetBrimMM : BRIM_MM;

  const millimetres = (value: number): string =>
    formatNumber(value, { minimumFractionDigits: 2, maximumFractionDigits: 2 });
</script>

<div
  class="settings-grid grid items-center gap-x-4 gap-y-3"
  data-part="simple-settings"
>
  <span id="{id}-layer" class="text-sm">{t('slicer.plate.layer')}</span>
  <ToggleGroup
    type="single"
    variant="outline"
    aria-labelledby="{id}-layer"
    value={shown.layer_height_mm === undefined
      ? ''
      : String(shown.layer_height_mm)}
    onValueChange={(value: string) => {
      if (value) onChange({ layer_height_mm: Number(value) });
    }}
  >
    {#each layers as layer (layer)}
      <ToggleGroupItem value={String(layer)} class="font-mono text-xs"
        >{millimetres(layer)}</ToggleGroupItem
      >
    {/each}
  </ToggleGroup>

  <span id="{id}-supports" class="text-sm">{t('slicer.plate.supports')}</span>
  <ToggleGroup
    type="single"
    variant="outline"
    aria-labelledby="{id}-supports"
    value={shown.supports ?? ''}
    onValueChange={(value: string) => {
      const supports = SUPPORTS.find((one) => one === value);
      if (supports) onChange({ supports });
    }}
  >
    {#each SUPPORTS as supports (supports)}
      <ToggleGroupItem value={supports} class="text-xs"
        >{t(`slicer.plate.supports.${supports}`)}</ToggleGroupItem
      >
    {/each}
  </ToggleGroup>

  <span id="{id}-infill" class="text-sm">{t('slicer.plate.infill')}</span>
  <div class="flex items-center gap-3">
    <Slider
      type="single"
      min={0}
      max={100}
      step={5}
      aria-labelledby="{id}-infill"
      value={shown.infill_percent ?? 0}
      onValueChange={(value: number) => {
        onChange({ infill_percent: value });
      }}
      class="flex-1"
    />
    <span class="w-10 text-end font-mono text-xs tabular-nums">
      {formatNumber((shown.infill_percent ?? 0) / 100, { style: 'percent' })}
    </span>
  </div>

  <span id="{id}-walls" class="text-sm">{t('slicer.plate.walls')}</span>
  <div
    class="flex items-center gap-1"
    role="group"
    aria-labelledby="{id}-walls"
  >
    <Button
      variant="secondary"
      size="icon-sm"
      label={t('slicer.plate.fewerWalls')}
      disabled={walls <= 1}
      onclick={() => {
        onChange({ walls: walls - 1 });
      }}><Minus /></Button
    >
    <output class="w-8 text-center font-mono text-sm tabular-nums"
      >{walls}</output
    >
    <Button
      variant="secondary"
      size="icon-sm"
      label={t('slicer.plate.moreWalls')}
      disabled={walls >= 20}
      onclick={() => {
        onChange({ walls: walls + 1 });
      }}><Plus /></Button
    >
  </div>

  <Label for="{id}-brim">{t('slicer.plate.brim')}</Label>
  <Switch
    id="{id}-brim"
    checked={(shown.brim_width_mm ?? 0) > 0}
    onCheckedChange={(on: boolean) => {
      onChange({ brim_width_mm: on ? brimOn() : 0 });
    }}
  />

  <Label for="{id}-storage">{t('slicer.plate.storage')}</Label>
  <Select
    value={storage?.name ?? ''}
    onValueChange={(value: string) => {
      onStorage(value);
    }}
  >
    <SelectTrigger
      id="{id}-storage"
      class="w-full"
      disabled={destinations.length === 0}
    >
      <SelectValue>{storage?.label ?? ''}</SelectValue>
    </SelectTrigger>
    <SelectContent>
      {#each destinations as one (one.name)}
        <SelectItem value={one.name} label={one.label}>{one.label}</SelectItem>
      {/each}
    </SelectContent>
  </Select>
</div>

<style>
  .settings-grid {
    grid-template-columns: auto minmax(0, 1fr);
  }
</style>
