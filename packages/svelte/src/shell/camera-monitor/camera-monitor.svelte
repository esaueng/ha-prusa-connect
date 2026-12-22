<!--
  The large view of a camera, the same from wherever it is opened: the picture
  as large as the window allows, and the print beside it, or under it on a
  phone. It starts live, because a person who enlarges a picture came to watch.

  The print is read and stopped here through the same controls as on the
  printer's Now tab, so what a person may do and what is asked first are one
  rule. A printer with no print on its bed shows its state and nothing else.
-->
<script lang="ts">
  import ExternalLinkIcon from '@lucide/svelte/icons/external-link';
  import FileCode2Icon from '@lucide/svelte/icons/file-code-2';
  import { BitsConfig } from 'bits-ui';

  import { seconds } from '../../data';
  import {
    BED_PATH,
    BED_TARGET_PATH,
    CHAMBER_PATH,
    CHAMBER_TARGET_PATH,
    NOZZLE_PATH,
    NOZZLE_TARGET_PATH,
    PRINTER_STATE_LABEL_KEY,
    PRINTER_STATE_PROGRESS_TONE,
  } from '../../domain';
  import { formatDate, formatDuration, formatUnit, t } from '../../i18n';
  import {
    Badge,
    Button,
    ChamberIcon,
    ClippedName,
    Dialog,
    DialogContent,
    DialogDescription,
    DialogTitle,
    FileThumbnail,
    HeatbedIcon,
    NozzleIcon,
    Progress,
    TemperatureReading,
    ToggleGroup,
    ToggleGroupItem,
  } from '../../primitives';
  import CameraPlayer from '../camera-player/camera-player.svelte';
  import PrintControls from '../printer-detail/status/print-controls.svelte';
  import {
    jobOf,
    PRINTER_STATE_VARIANT,
    readingAt,
    stateOf,
    wireStateOf,
  } from '../printer-detail/status/presentation';
  import { jobFallbackOf, stateBadgeVariant } from '../printers/presentation';
  import type { CameraMonitorProps } from './types';

  let {
    camera,
    feeds,
    name,
    printer,
    href,
    onSwitch,
    onClose,
    within,
  }: CameraMonitorProps = $props();

  const feed = $derived(feeds.find((row) => row.camera.name === camera));

  let panel = $state<HTMLElement | null>(null);

  const reading = (path: string): number | undefined =>
    printer && readingAt(printer.telemetry, printer.device, path);

  const reported = $derived(
    printer && stateOf(printer.telemetry, printer.device),
  );
  const shape = $derived(
    reported === undefined ? undefined : PRINTER_STATE_VARIANT[reported],
  );
  // A print is on the bed: running, held up by a problem, or just finished.
  const active = $derived(shape === 'running' || shape === 'trouble');
  const job = $derived(
    printer && (active || shape === 'finished')
      ? jobOf(printer.telemetry, printer.device)
      : undefined,
  );
  const progress = $derived(
    shape === 'finished' ? 100 : (job?.progress ?? null),
  );
  const left = $derived(
    shape === 'running' && job?.remainingSeconds !== undefined
      ? formatDuration(job.remainingSeconds)
      : '',
  );
  // To the minute, and counted from now, so it holds while the view is open.
  const finishes = $derived(
    shape === 'running' && job?.remainingSeconds !== undefined
      ? formatDate(seconds.now + job.remainingSeconds * 1000, {
          timeStyle: 'short',
        })
      : undefined,
  );

  const heat = $derived(
    [
      {
        id: 'nozzle',
        label: t('camera.monitor.nozzle'),
        icon: nozzleIcon,
        current: reading(NOZZLE_PATH),
        target: reading(NOZZLE_TARGET_PATH),
      },
      {
        id: 'bed',
        label: t('camera.monitor.bed'),
        icon: bedIcon,
        current: reading(BED_PATH),
        target: reading(BED_TARGET_PATH),
      },
      {
        id: 'chamber',
        label: t('camera.monitor.chamber'),
        icon: chamberIcon,
        current: reading(CHAMBER_PATH),
        target: reading(CHAMBER_TARGET_PATH),
      },
    ].filter((row) => row.current !== undefined),
  );
</script>

{#snippet nozzleIcon()}
  <NozzleIcon aria-hidden="true" class="me-1" />
{/snippet}
{#snippet bedIcon()}
  <HeatbedIcon aria-hidden="true" class="me-1" />
{/snippet}
{#snippet chamberIcon()}
  <ChamberIcon aria-hidden="true" class="me-1" />
{/snippet}

{#snippet print()}
  {#if job !== undefined && (job.name !== undefined || progress !== null)}
    <section
      class="flex flex-col gap-3"
      aria-label={t('camera.monitor.print')}
      data-part="monitor-print"
    >
      {#if job.name !== undefined}
        <div class="flex min-w-0 items-center gap-3">
          <FileThumbnail
            name={job.name}
            glyph={FileCode2Icon}
            size="print"
            class="shrink-0"
            thumbnailUrl={job.path === undefined
              ? undefined
              : printer?.thumbnailFor?.(job.path)}
          />
          <ClippedName
            name={job.name}
            class="min-w-0 flex-1 font-mono text-sm"
          />
        </div>
      {/if}
      {#if progress !== null}
        <div class="flex items-center gap-3">
          <Progress
            value={progress}
            tone={reported === undefined
              ? 'primary'
              : PRINTER_STATE_PROGRESS_TONE[reported]}
            class="flex-1"
            aria-label={t('camera.progress', { name })}
          />
          <span class="shrink-0 font-mono text-lg tabular-nums">
            {formatUnit(progress, '%')}
          </span>
        </div>
      {/if}
      {#if left !== ''}
        <dl class="grid grid-cols-2 gap-3 text-sm">
          <div>
            <dt class="text-xs text-muted-foreground">
              {t('camera.monitor.left')}
            </dt>
            <dd class="font-mono tabular-nums">{left}</dd>
          </div>
          <div>
            <dt class="text-xs text-muted-foreground">
              {t('camera.monitor.finishes')}
            </dt>
            <dd class="font-mono tabular-nums">{finishes}</dd>
          </div>
        </dl>
      {/if}
    </section>
  {:else if active && reported !== undefined}
    {@const fallback = jobFallbackOf({
      state: reported,
      jobRunning: printer?.device.job?.running,
    })}
    {#if fallback !== undefined}
      <p class="text-sm text-muted-foreground">{fallback}</p>
    {/if}
  {/if}
{/snippet}

<Dialog
  open={feed !== undefined}
  onOpenChange={(next: boolean) => {
    if (!next) onClose();
  }}
>
  {#if feed !== undefined}
    <BitsConfig defaultPortalTo={within ?? 'body'}>
      <DialogContent
        size="picture"
        portalTo={within}
        bind:ref={panel}
        data-part="camera-monitor"
        onOpenAutoFocus={(event: Event) => {
          // The first control is on the picture, and its tooltip would take
          // the first Escape.
          event.preventDefault();
          panel
            ?.querySelector<HTMLElement>('[data-slot="dialog-close"]')
            ?.focus();
        }}
      >
        <div class="@container/monitor">
          <div class="monitor">
            <div class="flex flex-wrap items-center gap-2 p-4 pe-12">
              <DialogTitle class="max-w-full wrap-anywhere">
                {name}
              </DialogTitle>
              <DialogDescription class="sr-only">
                {t('camera.monitor.about', { camera: feed.camera.name })}
              </DialogDescription>
              {#if reported !== undefined}
                <Badge variant={stateBadgeVariant(reported)}>
                  {t(PRINTER_STATE_LABEL_KEY[reported])}
                </Badge>
              {/if}
            </div>
            <div class="picture flex aspect-video min-w-0 flex-col">
              {#key feed.camera.name}
                <CameraPlayer
                  {feed}
                  {name}
                  alt={t('camera.monitor.alt', { name })}
                  fit="fill"
                  flush
                  startLive
                />
              {/key}
            </div>
            <div class="flex min-w-0 flex-col gap-5 p-4 @3xl/monitor:pbs-1">
              {#if feeds.length > 1}
                <ToggleGroup
                  type="single"
                  variant="outline"
                  size="sm"
                  class="flex-wrap"
                  value={feed.camera.name}
                  onValueChange={onSwitch}
                  aria-label={t('camera.monitor.cameras')}
                >
                  {#each feeds as row (row.camera.name)}
                    <ToggleGroupItem value={row.camera.name}>
                      {row.camera.name}
                    </ToggleGroupItem>
                  {/each}
                </ToggleGroup>
              {/if}

              {#if printer?.statusNote !== undefined}
                <p class="text-sm text-warning-text">{printer.statusNote}</p>
              {/if}

              {@render print()}

              {#if active && heat.length > 0}
                <dl class="grid grid-cols-2 gap-2 font-mono text-xs">
                  {#each heat as row (row.id)}
                    <div
                      class="flex min-w-0 items-center justify-center rounded-sm border border-border px-1.5 py-1"
                    >
                      <dt class="sr-only">{row.label}</dt>
                      <dd class="flex min-w-0 items-center tabular-nums">
                        <TemperatureReading
                          icon={row.icon}
                          current={row.current}
                          target={row.target}
                          chamber={row.id === 'chamber'}
                        />
                      </dd>
                    </div>
                  {/each}
                </dl>
              {/if}

              {#if active && printer !== undefined}
                <PrintControls
                  device={printer.device}
                  commands={printer.commands}
                  state={wireStateOf(printer.telemetry, printer.device)}
                  path={job?.path}
                />
              {/if}

              {#if href !== undefined}
                <div class="@3xl/monitor:mbs-auto">
                  <!-- A link drawn as the button, because it goes somewhere. -->
                  <Button variant="secondary" size="sm">
                    {#snippet child({ props })}
                      <a {...props} {href}>
                        <ExternalLinkIcon aria-hidden="true" />
                        {t('camera.monitor.printer')}
                      </a>
                    {/snippet}
                  </Button>
                </div>
              {/if}
            </div>
          </div>
        </div>
      </DialogContent>
    </BitsConfig>
  {/if}
</Dialog>

<style>
  /* The name leads, the picture has the whole width under it, and the print
     comes last. With the room for a column, the picture takes the start side
     and the rest stands beside it. */
  .monitor {
    display: grid;
    grid-template-columns: minmax(0, 1fr);
  }

  @container monitor (min-width: 48rem) {
    .monitor {
      grid-template-columns: minmax(0, 1fr) calc(var(--spacing) * 80);
      grid-template-rows: auto minmax(0, 1fr);
    }
    .picture {
      grid-row: 1 / -1;
      grid-column: 1;
      align-self: start;
    }
  }
</style>
