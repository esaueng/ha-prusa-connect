<!--
  A printer over its own picture, on a wall of them: its name and state, and
  the print with its bar, how far it is and what is left of it. A printer that
  reports no progress has no print to measure, and its strip is one line.

  It is drawn on a dark scrim, so it takes no colour of the theme for its text.
-->
<script lang="ts">
  import type { Snippet } from 'svelte';

  import {
    PRINTER_STATE_LABEL_KEY,
    PRINTER_STATE_PROGRESS_TONE,
  } from '../../domain';
  import { formatDuration, formatUnit, t } from '../../i18n';
  import { Badge, Progress } from '../../primitives';
  import { stateBadgeVariant } from './presentation';
  import type { PrinterRow } from './types';

  let {
    row,
    name,
  }: {
    row: Pick<PrinterRow, 'name' | 'state' | 'progress' | 'remaining'>;
    /** The name as the caller draws it, such as a link. */
    name?: Snippet | undefined;
  } = $props();

  const left = $derived(
    row.remaining === undefined ? '' : formatDuration(row.remaining),
  );
</script>

<div data-part="print-strip" class="flex flex-col gap-1.5 text-sm text-white">
  <div class="flex min-w-0 items-center justify-between gap-2">
    <div class="min-w-0 flex-1 truncate font-medium" title={row.name}>
      {#if name}{@render name()}{:else}{row.name}{/if}
    </div>
    <Badge variant={stateBadgeVariant(row.state)}>
      {t(PRINTER_STATE_LABEL_KEY[row.state])}
    </Badge>
  </div>
  {#if row.progress !== null}
    <div class="flex items-center gap-3 font-mono text-xs tabular-nums">
      <Progress
        value={row.progress}
        tone={PRINTER_STATE_PROGRESS_TONE[row.state]}
        size="sm"
        surface="picture"
        class="flex-1"
        aria-label={t('camera.progress', { name: row.name })}
      />
      <span class="shrink-0">{formatUnit(row.progress, '%')}</span>
      {#if left !== ''}
        <span class="shrink-0 text-white/80" data-part="print-left">
          {left}
        </span>
      {/if}
    </div>
  {/if}
</div>
