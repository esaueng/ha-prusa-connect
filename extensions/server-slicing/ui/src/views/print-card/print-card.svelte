<!--
  What became of the plate after Print: the printer it went to, how far the
  print on it is and when it ends, and the way to its page, where the camera
  and the controls are. A plate added to a queue says so instead. It is
  announced once; the progress is only read off the bar.
-->
<script lang="ts">
  import { X } from '@lucide/svelte';
  import { formatDuration, formatNumber } from '@prusa/connect-ui/i18n';
  import { Button, Progress } from '@prusa/connect-ui/primitives';

  import type { Translate } from '../../api';
  import { goTo, printerHref } from '../../go';
  import type { PrinterChoice } from '../../plate/printers';

  let {
    printer,
    name,
    queued = false,
    t,
    onClose,
  }: {
    /** The printer as it is now, or undefined once it is gone. */
    printer: PrinterChoice | undefined;
    /** Its name when the plate was sent. */
    name: string;
    /** The plate waits in the printer's queue. */
    queued?: boolean;
    t: Translate;
    onClose: () => void;
  } = $props();

  const id = $props.id();
  /** The progress of this print, once the printer reports one. */
  const progress = $derived(queued ? undefined : printer?.progress);
  const left = $derived(
    queued || !printer?.remainingMs
      ? undefined
      : t('slicer.sent.left', {
          time: formatDuration(printer.remainingMs / 1000),
        }),
  );
</script>

<div
  class="pointer-events-auto grid w-96 max-w-full gap-2 border border-border border-s-primary bg-card p-3 text-sm text-foreground"
  data-part="print-card"
>
  <div class="flex min-w-0 items-center gap-2">
    <span id="{id}-title" class="min-w-0 flex-1 truncate font-medium"
      >{t(
        queued ? 'slicer.plate.notice.queued' : 'slicer.plate.notice.printing',
        { printer: name },
      )}</span
    >
    <Button
      variant="ghost"
      size="icon-sm"
      label={t('slicer.sent.close')}
      onclick={onClose}><X /></Button
    >
  </div>
  {#if !queued}
    <div class="grid gap-1" aria-live="off">
      <Progress
        value={progress ?? null}
        size="sm"
        aria-labelledby="{id}-title"
      />
      <p class="font-mono text-xs text-muted-foreground">
        {progress === undefined
          ? t('slicer.sent.starting')
          : [formatNumber(progress / 100, { style: 'percent' }), left]
              .filter(Boolean)
              .join(' · ')}
      </p>
    </div>
  {/if}
  <Button size="md" class="justify-self-start">
    {#snippet child({ props })}
      <a
        {...props}
        href={printerHref(printer?.id ?? '')}
        onclick={(event: MouseEvent) => {
          if (event.metaKey || event.ctrlKey || event.shiftKey || !printer)
            return;
          event.preventDefault();
          goTo(printerHref(printer.id));
        }}>{t(queued ? 'slicer.sent.open' : 'slicer.sent.watch')}</a
      >
    {/snippet}
  </Button>
</div>
