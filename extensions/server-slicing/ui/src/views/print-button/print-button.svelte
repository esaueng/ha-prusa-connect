<!--
  The button that finishes the plate. It prints on an idle printer, or adds
  the plate to the queue of a busy one, and shows the print time once the
  plate as it is now has been sliced. Its menu slices without printing,
  downloads the G-code or saves the placed STL.
-->
<script lang="ts">
  import {
    ChevronDown,
    Download,
    Layers,
    ListPlus,
    Play,
    Save,
  } from '@lucide/svelte';
  import { formatDuration } from '@prusa/connect-ui/i18n';
  import {
    Button,
    DropdownMenu,
    DropdownMenuCheckboxItem,
    DropdownMenuContent,
    DropdownMenuItem,
    DropdownMenuSeparator,
    DropdownMenuTrigger,
  } from '@prusa/connect-ui/primitives';
  import { onMount } from 'svelte';

  import type { Translate } from '../../api';
  import type { FlowStep } from '../../plate/plate-flow.svelte';
  import { canRecheckQueue, type PrintDecision } from '../../plate/printers';

  let {
    decision,
    estimate,
    step,
    canSlice,
    canSave,
    autoSlice = false,
    describedBy,
    t,
    onCheckQueue,
    onPrint,
    onSliceOnly,
    onDownload,
    onSaveStl,
    onAutoSlice,
  }: {
    decision: PrintDecision;
    /** The print time of the plate as it is, in seconds, from a finished slice. */
    estimate: number | undefined;
    step: FlowStep;
    /** The plate can be sliced, whatever the printer is doing. */
    canSlice: boolean;
    /** The plate can be saved as an STL. */
    canSave: boolean;
    /** The plate is sliced on its own once it stops changing. */
    autoSlice?: boolean;
    /** The id of the sentence that says why the button is off. */
    describedBy?: string | undefined;
    t: Translate;
    onCheckQueue?: ((signal: AbortSignal) => void) | undefined;
    onPrint: () => void;
    onSliceOnly: () => void;
    onDownload: () => void;
    onSaveStl: () => void;
    onAutoSlice?: ((on: boolean) => void) | undefined;
  } = $props();

  const request = new AbortController();
  const checkQueue = (): void => {
    onCheckQueue?.(request.signal);
  };
  onMount(() => {
    checkQueue();
    return () => request.abort();
  });

  const busy = $derived(step !== 'idle');
  // Without the Print queue module there is no queue to add to, so the button
  // says what the plate waits for: to print.
  const queues = $derived(
    decision.action === 'queue' && decision.block !== 'queueInstall',
  );
  const label = $derived(
    busy
      ? t(`slicer.plate.step.${step}`)
      : t(queues ? 'slicer.plate.queue' : 'slicer.plate.print'),
  );
</script>

<!-- The retry of a queue check wraps below Print when the row is short of
     room, as on a phone, rather than running off the screen. -->
<div
  class="flex min-w-0 flex-wrap items-stretch justify-end gap-px"
  data-part="print-button"
>
  <!-- Print and its menu stay together. -->
  <div class="flex items-stretch gap-px">
    <Button
      size="field"
      pending={busy}
      disabled={decision.block !== undefined}
      aria-describedby={decision.block === undefined ? undefined : describedBy}
      onclick={onPrint}
    >
      {#if !busy}
        {#if queues}<ListPlus aria-hidden="true" />{:else}<Play
            aria-hidden="true"
          />{/if}
      {/if}
      {label}
      {#if estimate !== undefined && !busy}
        <span class="font-mono text-xs font-normal">
          <span class="sr-only">{t('slicer.plate.estimate')}</span>
          {formatDuration(estimate)}
        </span>
      {/if}
    </Button>
    <DropdownMenu>
      <DropdownMenuTrigger>
        {#snippet child({ props })}
          <Button
            {...props}
            size="icon-lg"
            label={t('slicer.plate.printOptions')}><ChevronDown /></Button
          >
        {/snippet}
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end">
        <DropdownMenuItem disabled={!canSlice || busy} onSelect={onSliceOnly}>
          <Layers />{t('slicer.plate.sliceOnly')}
        </DropdownMenuItem>
        <DropdownMenuItem disabled={!canSlice || busy} onSelect={onDownload}>
          <Download />{t('slicer.plate.downloadGcode')}
        </DropdownMenuItem>
        <DropdownMenuItem disabled={!canSave || busy} onSelect={onSaveStl}>
          <Save />{t('slicer.plate.saveStl')}
        </DropdownMenuItem>
        {#if onAutoSlice}
          <DropdownMenuSeparator />
          <DropdownMenuCheckboxItem
            checked={autoSlice}
            onCheckedChange={onAutoSlice}
            closeOnSelect={false}
            data-part="auto-slice"
            >{t('slicer.plate.autoSlice')}</DropdownMenuCheckboxItem
          >
        {/if}
      </DropdownMenuContent>
    </DropdownMenu>
  </div>
  {#if canRecheckQueue(decision.block) && onCheckQueue}
    <Button
      size="field"
      variant="ghost"
      onclick={checkQueue}
      aria-describedby={describedBy}
    >
      {t('slicer.plate.retryQueue')}
    </Button>
  {/if}
</div>
