<!--
  The job the plate is sliced as, while it runs: what the server is doing,
  how far PrusaSlicer is, and a button that stops it. The stage is announced
  when it changes; the percent is only read off the bar, so a screen reader
  does not speak every step of it. The card sits in the plate's notice area,
  which is a live region, so the card turns that off for itself.
-->
<script lang="ts">
  import { X } from '@lucide/svelte';
  import { formatNumber } from '@prusa/connect-ui/i18n';
  import { Button, Progress } from '@prusa/connect-ui/primitives';

  import type { Translate } from '../../api';
  import type { Slicing } from '../../plate/plate-flow.svelte';

  let {
    slicing,
    t,
    onCancel,
  }: {
    slicing: Slicing;
    t: Translate;
    onCancel: () => void;
  } = $props();

  const id = $props.id();
  const stopping = $derived(slicing.stage === 'stopping');
  const stage = $derived(
    t(
      `slicer.progress.stage.${slicing.state === 'queued' ? 'queued' : (slicing.stage ?? 'reading')}`,
    ),
  );
  // The bar counts PrusaSlicer's own work. Before it starts and while it is
  // stopped the bar has no reading, and once the G-code is written it is full.
  const percent = $derived.by((): number | null => {
    if (slicing.stage === 'writing') return 100;
    return slicing.stage === 'slicing' ? (slicing.percent ?? null) : null;
  });
</script>

<div
  class="pointer-events-auto grid w-80 max-w-full gap-1.5 border-s-2 border-primary bg-card py-1.5 ps-3 pe-1 text-sm text-foreground"
  data-part="slice-progress"
  data-stage={slicing.stage ?? slicing.state}
  aria-live="off"
>
  <div class="flex min-w-0 items-center gap-2">
    <span
      id="{id}-stage"
      class="min-w-0 flex-1 truncate font-medium"
      role="status"
      aria-live="polite">{stage}</span
    >
    {#if percent !== null}
      <span class="font-mono text-xs tabular-nums" aria-hidden="true"
        >{formatNumber(percent / 100, { style: 'percent' })}</span
      >
    {/if}
    <Button
      variant="ghost"
      size="icon-sm"
      label={t('slicer.progress.cancel')}
      disabled={stopping}
      onclick={onCancel}><X /></Button
    >
  </div>
  <div class="pe-2">
    <Progress
      value={percent}
      size="sm"
      tone={stopping ? 'muted' : 'primary'}
      aria-labelledby="{id}-stage"
    />
  </div>
  {#if slicing.step && slicing.stage === 'slicing'}
    <span class="truncate pe-2 text-xs text-muted-foreground"
      >{slicing.step}</span
    >
  {/if}
</div>
