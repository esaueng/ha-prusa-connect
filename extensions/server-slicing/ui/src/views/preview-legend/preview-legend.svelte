<!--
  The Preview's legend, a panel that folds away over the 3D view. It chooses
  what the colours mean, says what each colour is, and shows or hides each
  feature, the travel moves, the retractions, the seams and the model. In the
  feature scheme each row has the feature's time and its share of the print.
-->
<script lang="ts">
  import {
    formatDuration,
    formatNumber,
    type MessageParams,
  } from '@prusa/connect-ui/i18n';
  import {
    Checkbox,
    Collapsible,
    CollapsibleContent,
    CollapsibleTrigger,
    Label,
    Select,
    SelectContent,
    SelectItem,
    SelectTrigger,
    SelectValue,
  } from '@prusa/connect-ui/primitives';
  import { onMount } from 'svelte';

  import type { Translate } from '../../api';
  import {
    cssOf,
    FEATURE_COLOURS,
    RANGE_COLOURS,
    TOOL_COLOURS,
  } from '../../preview/palette';
  import type { PreviewStore } from '../../preview/preview.svelte';
  import { isScheme, SCHEMES, UNITS } from '../../preview/schemes';

  let { preview, t }: { preview: PreviewStore; t: Translate } = $props();

  const id = $props.id();
  let open = $state(true);

  const percent = (share: number): string =>
    formatNumber(share, { style: 'percent', maximumFractionDigits: 1 });

  /** The number a range step stands for, in the scheme's unit. */
  const valueText = (value: number): string => {
    const unit = UNITS[preview.scheme];
    if (preview.scheme === 'flow')
      return t('slicer.preview.flowValue', {
        flow: formatNumber(value, { maximumFractionDigits: 1 }),
      });
    if (unit === 'percent')
      return formatNumber(value / 100, {
        style: 'percent',
        maximumFractionDigits: 0,
      });
    return formatNumber(value, {
      style: 'unit',
      unit: unit ?? 'millimeter',
      unitDisplay: 'short',
      maximumFractionDigits:
        preview.scheme === 'height' || preview.scheme === 'width' ? 2 : 0,
    });
  };

  /** The range from its highest step down, the way the slicer lists it. */
  const steps = $derived(
    RANGE_COLOURS.map((colour, at) => ({
      colour,
      value:
        preview.range.min +
        ((preview.range.max - preview.range.min) * at) /
          (RANGE_COLOURS.length - 1),
    })).reverse(),
  );

  const tools = $derived(
    Array.from({ length: preview.path?.toolCount ?? 0 }, (_, tool) => {
      const named = preview.path?.summary.colours[tool];
      return {
        tool,
        swatch:
          named ??
          cssOf(TOOL_COLOURS[tool % TOOL_COLOURS.length] ?? [0.7, 0, 0]),
      };
    }),
  );

  const toggles = $derived([
    { key: 'travel', on: preview.travel, label: 'slicer.preview.show.travel' },
    {
      key: 'retractions',
      on: preview.retractions,
      label: 'slicer.preview.show.retractions',
    },
    { key: 'seams', on: preview.seams, label: 'slicer.preview.show.seams' },
    { key: 'model', on: preview.model, label: 'slicer.preview.show.model' },
  ] as const);

  const summary = $derived.by(
    (): { key: string; params: MessageParams } | undefined => {
      const seconds = preview.stats.seconds;
      return seconds
        ? {
            key: 'slicer.preview.legendTime',
            params: { time: formatDuration(seconds) },
          }
        : undefined;
    },
  );

  onMount(() => {
    // A phone opens with the legend folded, so the toolpath is in view.
    if (window.matchMedia('(max-width: 40rem)').matches) open = false;
  });
</script>

<Collapsible bind:open>
  <div
    class="legend grid max-h-full min-h-0 w-112 max-w-full border border-border bg-card text-sm"
    data-part="preview-legend"
  >
    <CollapsibleTrigger variant="inline" class="px-2">
      <span class="text-foreground">{t('slicer.preview.legend')}</span>
      {#if summary}
        <span class="ms-auto font-mono text-xs font-normal"
          >{t(summary.key, summary.params)}</span
        >
      {/if}
    </CollapsibleTrigger>
    <CollapsibleContent class="min-h-0 overflow-y-auto border-t border-border">
      <div class="grid gap-2 p-2">
        <div class="grid gap-1">
          <Label for="{id}-scheme">{t('slicer.preview.colourBy')}</Label>
          <Select
            value={preview.scheme}
            onValueChange={(value: string) => {
              if (isScheme(value)) preview.scheme = value;
            }}
          >
            <SelectTrigger id="{id}-scheme" size="sm" class="w-full">
              <SelectValue
                >{t(`slicer.preview.scheme.${preview.scheme}`)}</SelectValue
              >
            </SelectTrigger>
            <SelectContent>
              {#each SCHEMES as scheme (scheme)}
                <SelectItem
                  value={scheme}
                  label={t(`slicer.preview.scheme.${scheme}`)}
                  >{t(`slicer.preview.scheme.${scheme}`)}</SelectItem
                >
              {/each}
            </SelectContent>
          </Select>
        </div>

        <ul class="grid" data-part="legend-rows">
          {#if preview.scheme === 'feature'}
            {#each preview.legend as row (row.feature)}
              <li class="row grid items-center gap-2 py-0.5">
                <Checkbox
                  id="{id}-{row.feature}"
                  checked={preview.shows(row.feature)}
                  onCheckedChange={(checked: boolean) => {
                    preview.show(row.feature, checked);
                  }}
                />
                <span
                  class="swatch size-3"
                  style="--swatch: {cssOf(FEATURE_COLOURS[row.feature])}"
                ></span>
                <Label for="{id}-{row.feature}" class="min-w-0"
                  ><span class="truncate"
                    >{t(`slicer.preview.feature.${row.feature}`)}</span
                  ></Label
                >
                <span class="font-mono text-xs text-muted-foreground"
                  >{formatDuration(row.seconds)}</span
                >
                <span class="text-end font-mono text-xs text-muted-foreground"
                  >{percent(row.share)}</span
                >
              </li>
            {/each}
          {:else if preview.scheme === 'tool'}
            {#each tools as one (one.tool)}
              <li class="flex items-center gap-2 py-0.5">
                <span class="swatch size-3" style="--swatch: {one.swatch}"
                ></span>
                <span
                  >{t('slicer.preview.toolNumber', {
                    tool: formatNumber(one.tool + 1),
                  })}</span
                >
              </li>
            {/each}
          {:else}
            {#each steps as step, at (at)}
              <li class="flex items-center gap-2">
                <span
                  class="swatch h-4 w-3"
                  style="--swatch: {cssOf(step.colour)}"
                ></span>
                <span class="font-mono text-xs">{valueText(step.value)}</span>
              </li>
            {/each}
          {/if}
        </ul>

        <ul class="grid border-t border-border pt-2" data-part="legend-toggles">
          {#each toggles as toggle (toggle.key)}
            <li class="flex items-center gap-2 py-0.5">
              <Checkbox
                id="{id}-{toggle.key}"
                checked={toggle.on}
                onCheckedChange={(checked: boolean) => {
                  preview[toggle.key] = checked;
                }}
              />
              <Label for="{id}-{toggle.key}">{t(toggle.label)}</Label>
              {#if toggle.key === 'travel' && preview.travelSeconds > 0}
                <span class="ms-auto font-mono text-xs text-muted-foreground"
                  >{formatDuration(preview.travelSeconds)}</span
                >
              {/if}
            </li>
          {/each}
        </ul>
      </div>
    </CollapsibleContent>
  </div>
</Collapsible>

<style>
  .legend {
    grid-template-rows: auto minmax(0, 1fr);
  }

  .row {
    grid-template-columns: auto auto minmax(0, 1fr) auto calc(
        var(--spacing) * 14
      );
  }

  .swatch {
    background-color: var(--swatch);
    border-radius: var(--radius-xs);
  }
</style>
