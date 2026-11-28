<!--
  The thin line under the 3D view: how many parts there are and which are
  selected, the keys, why the Print button is off, and the printer's bed.
  The Preview puts the figures of its slice where the parts and the keys are.
-->
<script lang="ts">
  import { formatNumber } from '@prusa/connect-ui/i18n';

  import type { Snippet } from 'svelte';

  import type { STLBed, Translate } from '../../api';

  let {
    parts,
    selected,
    selectedName,
    bed,
    printerName,
    waiting,
    blocked,
    warning,
    blockedId,
    summary,
    t,
  }: {
    parts: number;
    selected: number;
    /** The name of the one part selected, when one alone is. */
    selectedName: string | undefined;
    bed: STLBed | undefined;
    printerName: string | undefined;
    waiting?: number | undefined;
    /** Why the Print button is off, when it is. */
    blocked: string | undefined;
    /** Something to check that does not stop the print. */
    warning?: string | undefined;
    /** The id the Print button names this sentence by. */
    blockedId: string;
    /** Drawn in place of the parts and the keys. */
    summary?: Snippet | undefined;
    t: Translate;
  } = $props();
</script>

<div
  class="flex min-w-0 flex-wrap items-center gap-x-4 gap-y-1 border-t border-border bg-card px-3 py-1.5 font-mono text-xs text-muted-foreground"
  data-part="plate-status"
>
  {#if summary}
    {@render summary()}
  {:else}
    <span class="text-foreground"
      >{t('slicer.plate.parts', { count: parts })}</span
    >
    {#if selected > 0}
      <span class="truncate text-foreground">
        {selected === 1 && selectedName
          ? selectedName
          : t('slicer.plate.selected', { count: String(selected) })}
      </span>
    {/if}
    <span class="@max-4xl/plate:hidden">{t('slicer.plate.keys')}</span>
  {/if}
  {#if waiting !== undefined}
    <span>{t('slicer.plate.waiting', { count: waiting })}</span>
  {/if}
  <span
    id={blockedId}
    class="ms-auto truncate text-warning-text"
    role="status"
    aria-live="polite">{blocked ?? warning ?? ''}</span
  >
  {#if bed}
    <span>
      {[
        printerName,
        t('slicer.plate.bed', {
          width: formatNumber(bed.max_x - bed.min_x),
          depth: formatNumber(bed.max_y - bed.min_y),
        }),
      ]
        .filter(Boolean)
        .join(' · ')}
    </span>
  {/if}
</div>
