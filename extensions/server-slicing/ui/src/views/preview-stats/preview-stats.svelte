<!--
  The figures of a sliced plate, for the status line under the Preview: the
  slicer's estimate, the filament in grams and metres, its cost when the
  profile prices the filament, and the layers. A figure the G-code does not
  give is left out, never shown as zero.
-->
<script lang="ts">
  import { formatDuration, formatNumber } from '@prusa/connect-ui/i18n';

  import type { Translate } from '../../api';
  import type { PrintStats } from '../../preview/preview.svelte';

  let { stats, t }: { stats: PrintStats; t: Translate } = $props();

  const figures = $derived(
    [
      stats.seconds
        ? t('slicer.preview.stats.time', {
            time: formatDuration(stats.seconds),
          })
        : undefined,
      stats.grams === undefined
        ? undefined
        : t('slicer.preview.stats.grams', {
            grams: formatNumber(stats.grams, { maximumFractionDigits: 2 }),
          }),
      stats.metres === undefined
        ? undefined
        : t('slicer.preview.stats.metres', {
            metres: formatNumber(stats.metres, { maximumFractionDigits: 2 }),
          }),
      stats.cost === undefined
        ? undefined
        : t('slicer.preview.stats.cost', {
            cost: formatNumber(stats.cost, {
              minimumFractionDigits: 2,
              maximumFractionDigits: 2,
            }),
          }),
      t('slicer.preview.stats.layers', { count: stats.layers }),
    ].filter((one) => one !== undefined),
  );
</script>

<span
  class="flex min-w-0 flex-wrap gap-x-4 text-foreground"
  data-part="preview-stats"
>
  {#each figures as figure (figure)}
    <span>{figure}</span>
  {/each}
</span>
