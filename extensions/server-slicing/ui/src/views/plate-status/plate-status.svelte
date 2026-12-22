<!--
  The bar under the workspace, always in view: how many parts there are and
  which are selected, the keys, the printer's bed and why Print is off, then
  the job being sliced while one is, and the buttons that slice and print.
  The Preview puts the figures of its slice where the parts and the keys are.
  On a narrow plate the buttons take a row of their own.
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
    progress,
    actions,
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
    /** The job being sliced. */
    progress?: Snippet | undefined;
    /** The buttons that finish the plate. */
    actions?: Snippet | undefined;
    t: Translate;
  } = $props();
</script>

<div
  class="flex min-w-0 flex-wrap items-center justify-end gap-x-4 gap-y-2 border-t border-border bg-card px-3 py-2"
  data-part="plate-status"
>
  <div
    class="flex min-w-0 flex-1 basis-64 flex-wrap items-center gap-x-4 gap-y-1 text-muted-foreground"
  >
    <!-- The figures are in the font of figures, and the sentence after them
         is not. -->
    <div class="contents font-mono text-xs">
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
        <span class="hidden @7xl/plate:inline">{t('slicer.plate.keys')}</span>
      {/if}
      {#if bed}
        <span class="@max-2xl/plate:hidden">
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
      {#if waiting !== undefined}
        <span>{t('slicer.plate.waiting', { count: waiting })}</span>
      {/if}
    </div>
    <span
      id={blockedId}
      class="text-sm text-warning-text"
      role="status"
      aria-live="polite">{blocked ?? warning ?? ''}</span
    >
  </div>
  {@render progress?.()}
  {@render actions?.()}
</div>
