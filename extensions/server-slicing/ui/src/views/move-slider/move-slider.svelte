<!--
  The slider along the bottom of the Preview. It plays the moves of the top
  layer one by one, from its first to its last, and says where the nozzle is
  at the end of the last move shown: its position, the feature and the speed.
-->
<script lang="ts">
  import { formatNumber } from '@prusa/connect-ui/i18n';
  import { Slider } from '@prusa/connect-ui/primitives';

  import type { Translate } from '../../api';
  import type { ToolPosition } from '../../preview/preview.svelte';
  import { FEATURES, TRAVEL } from '../../preview/toolpath';

  let {
    count,
    value,
    tool,
    t,
    onChange,
  }: {
    /** How many moves the top layer has. */
    count: number;
    /** How many of them are shown. */
    value: number;
    tool: ToolPosition | undefined;
    t: Translate;
    onChange: (moves: number) => void;
  } = $props();

  const mm = (value: number): string =>
    formatNumber(value, { minimumFractionDigits: 2, maximumFractionDigits: 2 });

  const feature = $derived.by(() => {
    if (!tool) return '';
    if (tool.kind === TRAVEL) return t('slicer.preview.feature.travel');
    const name = FEATURES[tool.kind - 1];
    return name ? t(`slicer.preview.feature.${name}`) : '';
  });
</script>

<div
  class="grid min-w-0 gap-1 border-t border-border bg-card px-3 py-1.5"
  data-part="move-slider"
>
  <Slider
    type="single"
    min={0}
    max={Math.max(1, count)}
    step={1}
    {value}
    disabled={count === 0}
    aria-label={t('slicer.preview.moves')}
    onValueChange={(next: number) => {
      onChange(next);
    }}
  />
  <p
    class="flex min-w-0 flex-wrap gap-x-3 font-mono text-xs text-muted-foreground"
    aria-live="off"
  >
    <span class="text-foreground"
      >{t('slicer.preview.moveOf', {
        move: formatNumber(value),
        count: formatNumber(count),
      })}</span
    >
    {#if tool}
      <span data-part="tool-position"
        >{t('slicer.preview.position', {
          x: mm(tool.x),
          y: mm(tool.y),
          z: mm(tool.z),
        })}</span
      >
      <span>{feature}</span>
      <span
        >{t('slicer.preview.speedValue', {
          speed: formatNumber(tool.speed, { maximumFractionDigits: 0 }),
        })}</span
      >
    {/if}
  </p>
</div>
