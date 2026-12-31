<!-- One printer, at the size a reader looks at when there are few of them. -->
<script module lang="ts">
  const sentences =
    typeof Intl.Segmenter === 'function'
      ? new Intl.Segmenter('en', { granularity: 'sentence' })
      : undefined;
</script>

<script lang="ts">
  import { filamentPreview } from './filament-colors';
  import { displayedFilamentOf } from './filament-preferences';
  import {
    capabilityFor,
    type LifecycleVerb,
    PRINTER_STATE_LABEL_KEY,
    PRINTER_STATE_PROGRESS_TONE,
    projectLifecycleVerb,
  } from '../../domain';
  import { formatDuration, t } from '../../i18n';
  import {
    ABOVE_ROW_LINK,
    Badge,
    Card,
    CardContent,
    CardHeader,
    CardTitle,
    ClippedName,
    ChamberIcon,
    ConfirmDialog,
    DropdownMenuItem,
    HeatbedIcon,
    NozzleIcon,
    PrinterIcon,
    Progress,
    RowActions,
    SpoolIcon,
    TemperatureReading,
  } from '../../primitives';
  import {
    retiredReasonOf,
    SEVERITY_LABEL_KEY,
    severityBadgeVariant,
    stateBadgeVariant,
    cardToneOf,
    formatRemainingCompact,
    jobFallbackOf,
    printActivityOf,
  } from './presentation';
  import type { PrinterCardProps } from './types';

  let {
    row,
    shows,
    actions,
    picture: Picture,
    line,
    onMenuOpenChange,
  }: PrinterCardProps = $props();

  // The row carries no capability list, so each verb is offered as if the
  // printer had it and the state alone decides. A host that sends no verb, or
  // a reader who may only look, is offered none.
  const available = (verb: LifecycleVerb): boolean =>
    actions?.command !== undefined &&
    row.observeOnly !== true &&
    projectLifecycleVerb(verb, {
      capabilities: [capabilityFor(verb)],
      state: row.state,
    }).kind === 'available';
  const canPause = $derived(available('pause_print'));
  const canResume = $derived(available('resume_print'));
  const canStop = $derived(available('stop_print'));

  // One reading's cell in the strip, and the reading.
  const BOX = 'flex min-w-0 items-center justify-center px-1.5 py-1';
  const VALUE = 'flex min-w-0 items-center truncate tabular-nums';

  // Only a printer with a chamber gets its box, so an MK4 shows no dash.
  const showChamber = $derived(shows('chamber') && row.chamber !== undefined);

  const titleId = $props.id();

  const preview = filamentPreview();
  const filament = $derived(displayedFilamentOf(row, preview));

  const issueSummary = $derived(
    row.statusNote !== undefined
      ? (sentences
          ?.segment(row.statusNote.trim())
          .containing(0)
          ?.segment.trim() ?? row.statusNote)
      : row.statusNote,
  );

  const progress = $derived(row.progress);
  const hasPrintProgress = $derived(
    progress !== null || printActivityOf(row) === 'active',
  );
  const showProgressBar = $derived(hasPrintProgress && shows('progress'));

  const stateLabel = $derived(t(PRINTER_STATE_LABEL_KEY[row.state]));

  const noJobLine = $derived(jobFallbackOf(row));

  // An idle printer's state already says there is no print, and a printer
  // that has nothing to say about one leaves no empty line.
  const showsPrint = $derived.by(() => {
    if (showProgressBar) return true;
    if (!shows('job')) return false;
    if (row.jobName !== undefined) return true;
    if (row.state === 'IDLE' && !row.retired && shows('state')) return false;
    return noJobLine !== undefined;
  });

  // The bar names the print it measures.
  const progressLabel = $derived(
    t('printers.progressLabel', { name: row.jobName ?? row.name }),
  );

  const send = (verb: LifecycleVerb): void => {
    void actions?.command?.(row.id, capabilityFor(verb));
  };

  // The menu shuts as the item is picked, so the card holds the questions.
  let removing = $state(false);
  let stopping = $state(false);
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

<Card
  data-slot="printer-card"
  role="region"
  aria-labelledby={titleId}
  tone={cardToneOf(row.tier)}
  density="snug"
  class="@container/printer-card relative isolate overflow-hidden"
>
  <CardHeader class="grid-cols-1">
    <div class="flex gap-3">
      {#if Picture}
        <Picture />
      {:else}
        <PrinterIcon
          model={row.artwork}
          reported={row.model}
          class="hidden size-14 shrink-0 @[22rem]/printer-card:block"
        />
      {/if}

      <div class="flex min-w-0 flex-1 flex-col gap-1.5">
        <!-- One height whether or not the card shows a model, a state or a
             menu here, so the readings below start level on every card. -->
        <div class="flex h-7 items-center justify-between gap-2">
          <p class="min-w-0 truncate text-xs text-muted-foreground">
            {row.model === row.name ? '' : row.model}
          </p>
          <span class="flex shrink-0 items-center gap-1">
            {#if row.retired}
              <Badge mono size="md" variant="secondary" class="shrink-0">
                {t('printers.retired')}
              </Badge>
            {:else if shows('state')}
              <Badge
                size="md"
                variant={stateBadgeVariant(row.state)}
                class="shrink-0"
              >
                {stateLabel}
              </Badge>
            {/if}
            <!-- A sibling of the stretched link and lifted above it. A
                 retired printer takes no command. -->
            {#if !row.retired && (canPause || canResume || canStop || row.removable)}
              <span class={[ABOVE_ROW_LINK, '-my-2.5']}>
                <RowActions name={row.name} onOpenChange={onMenuOpenChange}>
                  {#if canPause}
                    <DropdownMenuItem
                      onSelect={() => {
                        send('pause_print');
                      }}
                    >
                      {t('printers.action.pause')}
                    </DropdownMenuItem>
                  {/if}
                  {#if canResume}
                    <DropdownMenuItem
                      onSelect={() => {
                        send('resume_print');
                      }}
                    >
                      {t('printerDetailStatus.command.resume')}
                    </DropdownMenuItem>
                  {/if}
                  {#if canStop}
                    <DropdownMenuItem
                      onSelect={() => {
                        stopping = true;
                      }}
                    >
                      {t('printers.action.stop')}
                    </DropdownMenuItem>
                  {/if}
                  {#if row.removable}
                    <DropdownMenuItem
                      variant="destructive"
                      onSelect={() => {
                        removing = true;
                      }}
                    >
                      {t('printers.action.remove')}
                    </DropdownMenuItem>
                  {/if}
                </RowActions>
              </span>
            {/if}
          </span>
        </div>

        <CardTitle id={titleId} class="text-sm font-bold">
          <h2
            class={[
              'contents',
              row.tier === 'not-reporting' && 'text-muted-foreground',
            ]}
          >
            <a
              href={row.detailHref}
              title={row.name}
              class="block truncate after:absolute after:inset-0 focus-visible:outline-none focus-visible:after:ring-2 focus-visible:after:ring-ring focus-visible:after:ring-inset"
            >
              {row.name}
            </a>
          </h2>
        </CardTitle>
      </div>
    </div>
  </CardHeader>

  {#if shows('nozzle') || shows('bed') || showChamber || shows('material')}
    <CardContent>
      <!-- Directly under the name, so the readings of every card on a line
           stand at one height whatever each printer is doing. Four in a row
           are too narrow for a reading and its target until the card is wide,
           so they wrap two by two before that. -->
      <dl
        class={[
          'grid rounded-sm bg-surface font-mono text-xs',
          showChamber
            ? 'grid-cols-2 @[28rem]/printer-card:grid-cols-4'
            : 'grid-cols-3',
        ]}
      >
        {#if shows('nozzle')}
          <div class={BOX}>
            <dt class="sr-only">{t('printers.nozzle')}</dt>
            <dd class={VALUE}>
              <TemperatureReading
                icon={nozzleIcon}
                current={row.nozzle}
                target={row.nozzleTarget}
              />
            </dd>
          </div>
        {/if}
        {#if shows('bed')}
          <div class={BOX}>
            <dt class="sr-only">{t('printers.bed')}</dt>
            <dd class={VALUE}>
              <TemperatureReading
                icon={bedIcon}
                current={row.bed}
                target={row.bedTarget}
              />
            </dd>
          </div>
        {/if}
        {#if showChamber}
          <div class={BOX}>
            <dt class="sr-only">{t('printers.chamber')}</dt>
            <dd class={VALUE}>
              <TemperatureReading
                icon={chamberIcon}
                current={row.chamber}
                target={row.chamberTarget}
                chamber
              />
            </dd>
          </div>
        {/if}
        {#if shows('material')}
          <div class={BOX}>
            <dt class="sr-only">{t('printers.material')}</dt>
            <dd class={VALUE}>
              <SpoolIcon
                aria-hidden="true"
                class="me-1"
                filamentColor={filament.color?.[1]}
              />
              {#if filament.color}<span class="sr-only"
                  >{t(filament.color[2])}</span
                >{/if}
              {#if filament.material === undefined}&mdash;{:else}{filament.material}{/if}
            </dd>
          </div>
        {/if}
      </dl>
    </CardContent>
  {/if}

  {#if showsPrint}
    <CardContent class="mt-1 flex flex-col gap-2">
      <div
        class="flex h-4 items-baseline justify-between gap-3 font-mono text-xs leading-4 text-muted-foreground"
      >
        {#if shows('job')}
          {#if row.jobName === undefined}
            <span class="min-w-0 truncate">{noJobLine}</span>
          {:else}
            <ClippedName name={row.jobName} class="min-w-0" />
          {/if}
        {/if}
        <span class="ms-auto flex shrink-0 gap-2 whitespace-nowrap">
          {#if shows('job') && row.jobName !== undefined && row.remaining !== undefined && !row.retired}
            <span
              title={t('dashboard.printer.left', {
                time: formatDuration(row.remaining),
              })}
            >
              {formatRemainingCompact(row.remaining)}
            </span>
          {/if}
          {#if progress !== null && shows('progress')}
            <span class="text-foreground tabular-nums">{progress}%</span>
          {/if}
        </span>
      </div>
      {#if showProgressBar}
        <Progress
          value={progress}
          aria-label={progressLabel}
          tone={PRINTER_STATE_PROGRESS_TONE[row.state]}
          size="sm"
          class={[
            row.state === 'PRINTING' &&
              '[&>[data-slot=progress-indicator]]:bg-primary',
          ]}
        />
      {/if}
    </CardContent>
  {/if}

  <CardContent data-part="card-note" class="flex flex-1 flex-col gap-4">
    {#if row.retired}
      <p class="text-sm text-muted-foreground">
        {retiredReasonOf(row.retired.reason)}
      </p>
    {:else if shows('issue') && row.statusNote !== undefined}
      <div class="flex flex-col gap-1">
        <p
          class={[
            'flex items-start gap-2 text-sm',
            row.tier === 'critical' && 'text-destructive-text',
            row.tier === 'attention' && 'text-warning-text',
            row.tier !== 'critical' &&
              row.tier !== 'attention' &&
              'text-muted-foreground',
          ]}
        >
          {#if row.severity !== undefined}
            <Badge variant={severityBadgeVariant(row.severity)}>
              {t(SEVERITY_LABEL_KEY[row.severity])}
            </Badge>
          {/if}
          <span class="line-clamp-2 min-w-0">{issueSummary}</span>
          <a
            class={[
              ABOVE_ROW_LINK,
              'shrink-0 text-sm underline underline-offset-2 hover:text-foreground focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring',
            ]}
            href={row.detailHref}
            aria-label={t('printers.issues.moreFor', { name: row.name })}
            >{t('printers.issues.more')}</a
          >
        </p>
      </div>
    {/if}

    {#if line}
      <!-- Hidden without a line that has a text: no module says anything
           about most printers, and such a card must match a card with no
           `line` prop at all (I3, "no layout shift"). -->
      <div data-part="card-lines" class="flex flex-col gap-1">
        {@render line(row.id)}
      </div>
    {/if}
  </CardContent>
</Card>

<ConfirmDialog
  open={stopping}
  onOpenChange={(open: boolean) => {
    stopping = open;
  }}
  title={t('printerDetailStatus.stop.title')}
  description={t('printerDetailStatus.stop.detail')}
  confirmLabel={t('printerDetailStatus.stop.confirm')}
  onConfirm={() => {
    send('stop_print');
  }}
/>

<ConfirmDialog
  open={removing}
  onOpenChange={(open: boolean) => {
    removing = open;
  }}
  title={t('printers.remove.title', { name: row.name })}
  description={t('printers.remove.note', { name: row.name })}
  confirmLabel={t('printers.remove.confirm')}
  onConfirm={() => {
    void actions?.retire?.(row.id);
  }}
/>

<style>
  /* The card's fill reads --card, so the raised step is set here, on the
     card's own root, and covers nothing outside it. */
  :global([data-slot='printer-card']) {
    --card: var(--card-raised);
  }

  /* A card with nothing to add under its print ends there, without the gap
     an empty part would take. The lines of the modules hold an empty element
     for each module that says nothing, so they are looked into. */
  :global([data-part='card-lines']:not(:has(> :not(:empty)))),
  :global(
    [data-part='card-note']:not(
      :has(
        > :not(:empty, [data-part='card-lines']),
        > [data-part='card-lines'] > :not(:empty)
      )
    )
  ) {
    display: none;
  }
</style>
