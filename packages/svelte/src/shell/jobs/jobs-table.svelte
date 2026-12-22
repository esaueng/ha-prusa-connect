<script lang="ts">
  import FileCode2Icon from '@lucide/svelte/icons/file-code-2';

  import { PRINTER_STATE_LABEL_KEY } from '../../domain';
  import { formatDateTime, formatDuration, formatUnit, t } from '../../i18n';
  import {
    ABOVE_ROW_LINK,
    Badge,
    ClippedName,
    FileThumbnail,
    LINKED_ROW,
    Progress,
    ROW_LINK,
    SortableTableHead,
    Table,
    TableBody,
    TableCaption,
    TableCell,
    TableHead,
    TableHeader,
    TableRow,
    THUMBNAIL_ROW_MIN_HEIGHT,
    PrinterGlyphIcon,
  } from '../../primitives';
  import { stateBadgeVariant } from '../printers/presentation';
  import JobsRowActions from './jobs-row-actions.svelte';
  import { progressTone } from './presentation';
  import type { JobFieldId, JobRow, JobSort, JobSortColumn } from './types';

  let {
    rows,
    shows,
    sort,
    onSort,
    printAgainOf,
    thumbnailFor,
  }: {
    rows: readonly JobRow[];
    shows: (field: JobFieldId) => boolean;
    sort: JobSort;
    onSort: (column: JobSortColumn, order: 'asc' | 'desc') => void;
    /** The Print again press for one row, or undefined where the row offers none. */
    printAgainOf?: ((row: JobRow) => (() => void) | undefined) | undefined;
    thumbnailFor?: ((row: JobRow) => string | undefined) | undefined;
  } = $props();

  const directionOf = (
    column: JobSortColumn,
  ): 'ascending' | 'descending' | undefined => {
    if (sort.column !== column) return undefined;

    return sort.ascending ? 'ascending' : 'descending';
  };
</script>

{#snippet heading(label: string, column: JobSortColumn, className?: string)}
  <SortableTableHead
    {label}
    class={className}
    direction={directionOf(column)}
    onSort={(order: 'asc' | 'desc' | undefined) => {
      if (order !== undefined) onSort(column, order);
    }}
  />
{/snippet}

<!-- Lifted over the row's own overlay. -->
{#snippet printerLink(row: JobRow, linkClass: string, nameClass: string)}
  <a
    href={row.printerHref}
    title={row.printerName}
    class={[
      'max-w-full min-w-0 items-center gap-1.5 rounded-sm underline underline-offset-4 hover:text-link focus-visible:bg-accent focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background focus-visible:outline-none',
      linkClass,
      ABOVE_ROW_LINK,
    ]}
  >
    <PrinterGlyphIcon aria-hidden="true" class="size-3 shrink-0" />
    <span class={['min-w-0', nameClass]}>{row.printerName}</span>
  </a>
{/snippet}

{#snippet stateBadge(row: JobRow, className?: string)}
  <Badge
    variant={stateBadgeVariant(row.state)}
    mono={false}
    class={['font-mono', className]}
  >
    {t(PRINTER_STATE_LABEL_KEY[row.state])}
  </Badge>
{/snippet}

<!-- What stands beside the name comes as the pane gets room for it: the
     picture, Started, Progress, Duration, and last a column for the printer,
     whose name is under the file's until then. The state is there too in the
     narrowest pane, of a small phone or one with its text enlarged. Beside every column, a pane has
     room for the file's name on one line from 64rem up. A narrower one shows
     the whole name over as many lines as it needs, which also lets the table
     shrink to the pane. -->
<div class="jobs-table @container/jobs-table">
  <Table>
    <TableCaption class="sr-only">{t('jobs.caption')}</TableCaption>
    <TableHeader>
      <TableRow>
        {#if shows('preview')}
          <TableHead class="sr-only @max-md/jobs-table:hidden"
            >{t('jobs.preview')}</TableHead
          >
        {/if}
        {@render heading(t('jobs.file'), 'file')}
        {#if shows('printer')}{@render heading(
            t('jobs.printer'),
            'printer',
            '@max-jobs-printer/jobs-table:hidden',
          )}{/if}
        {#if shows('state')}{@render heading(
            t('jobs.state'),
            'state',
            '@max-2xs/jobs-table:hidden',
          )}{/if}
        {#if shows('started')}{@render heading(
            t('jobs.started'),
            'started',
            '@max-xl/jobs-table:hidden',
          )}{/if}
        {#if shows('duration')}{@render heading(
            t('jobs.duration'),
            'duration',
            '@max-3xl/jobs-table:hidden @5xl/jobs-table:w-(--jobs-duration-column)',
          )}{/if}
        {#if shows('progress')}{@render heading(
            t('jobs.progress'),
            'progress',
            '@max-2xl/jobs-table:hidden @5xl/jobs-table:w-1/12',
          )}{/if}
        <!-- The menu acts on the row the File column names. -->
        <TableHead class="sr-only">{t('jobs.actions')}</TableHead>
      </TableRow>
    </TableHeader>
    <TableBody>
      {#each rows as row (row.id)}
        <TableRow class={[THUMBNAIL_ROW_MIN_HEIGHT, LINKED_ROW]}>
          {#if shows('preview')}
            <TableCell roomy class="@max-md/jobs-table:hidden">
              <FileThumbnail
                name={row.fileName}
                glyph={FileCode2Icon}
                thumbnailUrl={thumbnailFor?.(row)}
                size="print"
                class={[
                  ABOVE_ROW_LINK,
                  'pointer-events-none enabled:pointer-events-auto',
                ]}
              />
            </TableCell>
          {/if}
          <TableCell class="@5xl/jobs-table:max-w-72">
            <a href={row.detailHref} class={['block rounded-sm', ROW_LINK]}>
              <ClippedName
                name={row.fileName}
                wraps
                class="font-mono text-sm @max-5xl/jobs-table:block @max-5xl/jobs-table:leading-tight @max-5xl/jobs-table:wrap-anywhere @max-5xl/jobs-table:whitespace-pre-wrap"
              />
            </a>
            {#if shows('state')}
              <div class="mt-1 @2xs/jobs-table:hidden">
                {@render stateBadge(
                  row,
                  'max-w-full wrap-anywhere @max-2xs/jobs-table:whitespace-normal',
                )}
              </div>
            {/if}
            {#if shows('printer')}
              <div
                class="mt-1 text-xs text-muted-foreground @jobs-printer/jobs-table:hidden"
              >
                {@render printerLink(
                  row,
                  'inline-flex',
                  'wrap-anywhere whitespace-normal',
                )}
              </div>
            {/if}
          </TableCell>
          {#if shows('printer')}
            <TableCell
              class="max-w-56 overflow-hidden @max-jobs-printer/jobs-table:hidden"
            >
              {@render printerLink(row, 'flex', 'truncate')}
            </TableCell>
          {/if}
          {#if shows('state')}
            <TableCell class="@max-2xs/jobs-table:hidden">
              {@render stateBadge(row)}
            </TableCell>
          {/if}
          {#if shows('started')}
            <TableCell
              class="whitespace-nowrap tabular-nums @max-xl/jobs-table:hidden"
            >
              {formatDateTime(row.started)}
            </TableCell>
          {/if}
          {#if shows('duration')}
            <TableCell
              class="text-start whitespace-nowrap tabular-nums @max-3xl/jobs-table:hidden"
            >
              {row.durationSeconds === undefined
                ? ''
                : formatDuration(row.durationSeconds)}
            </TableCell>
          {/if}
          {#if shows('progress')}
            <TableCell class="w-28 @max-2xl/jobs-table:hidden">
              <div class="flex items-center gap-2">
                <Progress
                  value={row.progress}
                  tone={progressTone(row)}
                  aria-label={t('jobs.progressFor', { name: row.fileName })}
                  class="flex-1"
                />
                <span class="shrink-0 tabular-nums">
                  {formatUnit(row.progress, '%', { maximumFractionDigits: 0 })}
                </span>
              </div>
            </TableCell>
          {/if}
          <!-- Lifted over the row's own overlay. -->
          <TableCell class={ABOVE_ROW_LINK}>
            <JobsRowActions {row} {printAgainOf} />
          </TableCell>
        </TableRow>
      {/each}
    </TableBody>
  </Table>
</div>

<style>
  .jobs-table {
    --jobs-duration-column: 15%;
  }
</style>
