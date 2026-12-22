<!--
  What became of a model in Storage: its prints, then the slices they ran. A
  slice says how often it was printed, and a print leads to its own page.
-->
<script lang="ts">
  import {
    PRINTER_STATE_LABEL_KEY,
    PRINTER_STATE_TONE,
    type PrinterStateTone,
    printStateOf,
  } from '@prusa/connect-ui/domain';
  import {
    formatDateTime,
    formatDuration,
    formatUnit,
  } from '@prusa/connect-ui/i18n';
  import {
    Badge,
    type BadgeVariant,
    Card,
    CardContent,
    DataRow,
    EmptyState,
    FaultAlert,
    FileThumbnail,
    RowList,
    Skeleton,
  } from '@prusa/connect-ui/primitives';
  import FileCodeIcon from '@lucide/svelte/icons/file-code';
  import HistoryIcon from '@lucide/svelte/icons/history';
  import LayersIcon from '@lucide/svelte/icons/layers';

  import type { Job, Translate } from '../../api';
  import { fileHref, outputOf, projectOf } from '../../jobs';
  import type { ModelHistory, ModelPrint } from '../../model-history.svelte';
  import { JobActions } from '../job-actions';
  import { JobState } from '../job-state';

  let {
    view,
    devices,
    hrefOf,
    thumbnailOf,
    t,
  }: {
    view: Pick<
      ModelHistory,
      'load' | 'fault' | 'jobs' | 'prints' | 'more' | 'cancel'
    >;
    devices: readonly { id: string; name?: string }[];
    /** The page of one slicing job. */
    hrefOf: (job: Job) => string;
    thumbnailOf: (storage: string, path: string) => string | undefined;
    t: Translate;
  } = $props();

  const badges: Record<PrinterStateTone, BadgeVariant> = {
    active: 'stateActive',
    busy: 'stateBusy',
    moving: 'stateMoving',
    ready: 'stateReady',
    finished: 'stateFinished',
    stopped: 'stateStopped',
    paused: 'statePaused',
    attention: 'stateAttention',
    fault: 'stateFault',
    idle: 'stateIdle',
    quiet: 'stateQuiet',
    offline: 'stateOffline',
  };

  const stateOf = ({ print }: ModelPrint) =>
    printStateOf({
      state: print.state,
      ended: print.ended !== undefined,
      outcome: print.outcome,
    });

  const printerOf = ({ print }: ModelPrint): string =>
    devices.find((device) => device.id === print.device_id)?.name ??
    t('slicer.model.gonePrinter');

  const tookOf = ({ print }: ModelPrint): string | undefined =>
    print.ended === undefined
      ? undefined
      : formatDuration(
          Math.max(
            1,
            Math.round(
              (Date.parse(print.ended) - Date.parse(print.started)) / 1000,
            ),
          ),
        );

  const printedOf = (job: Job): string | undefined =>
    view.prints &&
    t('slicer.model.printed', {
      count: view.prints.filter((one) => one.job.id === job.id).length,
    });
</script>

{#snippet heading(text: string)}
  <h2 class="text-sm font-medium">{text}</h2>
{/snippet}

<div class="flex min-w-0 flex-col gap-4" data-part="model-slices">
  {#if view.fault}
    <FaultAlert fault={view.fault} />
  {/if}
  {#if view.load === 'loading'}
    <Card>
      <CardContent
        class="flex flex-col gap-2"
        role="status"
        aria-label={t('slicer.model.loading')}
      >
        <Skeleton class="h-12 w-full" />
        <Skeleton class="h-12 w-full" />
      </CardContent>
    </Card>
  {:else if view.load === 'ready' && view.jobs.length === 0}
    <Card>
      <CardContent>
        <EmptyState
          icon={LayersIcon}
          heading={t('slicer.model.empty')}
          headingLevel="h2"
          description={t('slicer.model.emptyHint')}
        />
      </CardContent>
    </Card>
  {:else if view.load === 'ready'}
    <!-- A read of the prints that failed says so above, and no card says that
         there are none. -->
    {#if view.prints ?? !view.fault}
      <Card data-part="model-prints">
        <CardContent class="flex flex-col gap-3">
          {@render heading(t('slicer.model.prints'))}
          {#if view.prints === undefined}
            <Skeleton class="h-12 w-full" />
          {:else if view.prints.length === 0}
            <EmptyState
              icon={HistoryIcon}
              heading={t('slicer.model.noPrints')}
              headingLevel="h3"
              description={t('slicer.model.noPrintsHint')}
            />
          {:else}
            <RowList>
              {#each view.prints as one (one.print.id)}
                {@const state = stateOf(one)}
                {#snippet badge()}
                  <Badge variant={badges[PRINTER_STATE_TONE[state]]}>
                    {t(PRINTER_STATE_LABEL_KEY[state])}
                  </Badge>
                {/snippet}
                <DataRow
                  href={`/jobs/${encodeURIComponent(one.print.id)}`}
                  primary={formatDateTime(one.print.started)}
                  wrapValues
                  data-print={one.print.id}
                  secondaryValues={[
                    badge,
                    printerOf(one),
                    tookOf(one),
                    one.job.result?.filament_type,
                  ]}
                />
              {/each}
            </RowList>
          {/if}
          {#if view.more}
            <p class="text-xs text-muted-foreground">
              {t('slicer.model.more')}
            </p>
          {/if}
        </CardContent>
      </Card>
    {/if}
    <Card>
      <CardContent class="flex flex-col gap-3">
        {@render heading(t('slicer.model.slices'))}
        <RowList>
          {#each view.jobs as job (job.id)}
            {@const result = job.result}
            {#snippet state()}<JobState {job} {t} />{/snippet}
            {#snippet picture()}
              <FileThumbnail
                name={outputOf(job) ?? projectOf(job)}
                glyph={FileCodeIcon}
                thumbnailUrl={result &&
                  thumbnailOf(result.storage, result.path)}
              />
            {/snippet}
            <DataRow
              href={result
                ? fileHref(result.storage, result.path)
                : hrefOf(job)}
              primary={outputOf(job) ?? projectOf(job)}
              leading={picture}
              wrapValues
              data-job={job.id}
              secondaryValues={[
                result ? printedOf(job) : state,
                formatDateTime(job.created_at),
                result?.printer_model,
                result?.filament_type,
                result?.estimated_seconds
                  ? formatDuration(result.estimated_seconds)
                  : undefined,
                result?.filament_g
                  ? formatUnit(result.filament_g, 'g', {
                      maximumFractionDigits: 1,
                    })
                  : undefined,
              ]}
            >
              {#snippet actions()}
                <JobActions
                  {job}
                  detailHref={hrefOf(job)}
                  onCancel={(id: string) => void view.cancel(id)}
                  {t}
                />
              {/snippet}
            </DataRow>
          {/each}
        </RowList>
        <p class="text-xs text-muted-foreground">{t('slicer.model.kept')}</p>
      </CardContent>
    </Card>
  {/if}
</div>
