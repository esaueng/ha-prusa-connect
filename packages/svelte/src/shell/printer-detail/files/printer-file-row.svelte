<script lang="ts">
  import ChevronRightIcon from '@lucide/svelte/icons/chevron-right';
  import HardDriveDownloadIcon from '@lucide/svelte/icons/hard-drive-download';
  import PlayIcon from '@lucide/svelte/icons/play';

  import { formatBytes, formatDateTime, t } from '../../../i18n';
  import { fileRowPreview } from '../../../primitives/file-thumbnail/variants';
  import {
    ABOVE_ROW_LINK,
    Badge,
    Button,
    ClippedName,
    FileThumbnail,
    LINKED_ROW,
    ROW_LINK,
    SelectCheckbox,
    TableCell,
    TableRow,
    THUMBNAIL_ROW_MIN_HEIGHT,
  } from '../../../primitives';
  import fileIcon from '../../storage/assets/file.svg';
  import folderIcon from '../../storage/assets/folder.svg';
  import PrinterFileActions from './printer-file-actions.svelte';
  import PrinterFileRow from './printer-file-row.svelte';
  import type { PrinterFileEntry, PrinterFileRowContext } from './types';

  // One size on a phone-width pane, as in the list of Storage, and none where
  // the pane has room for the name alone.
  const PHONE_PREVIEW =
    '@max-sm/printer-file-listing:size-printer-print-preview @max-3xs/printer-file-listing:hidden';

  // A phone-width pane has room for the box and a badge, and little more. The
  // steps in are half as wide there and end at the second folder, and a badge
  // without room wraps.
  const BADGE =
    'shrink-0 @max-sm/printer-file-listing:shrink @max-sm/printer-file-listing:wrap-anywhere @max-sm/printer-file-listing:whitespace-normal';
  const step = (count: number) => `calc(var(--spacing) * ${String(count)})`;

  let {
    entry,
    depth,
    thumbnailSize = 0,
    row,
  }: {
    entry: PrinterFileEntry;
    /** How far in a disclosed folder's children are drawn. */
    depth: number;
    thumbnailSize?: number;
    row: PrinterFileRowContext;
  } = $props();

  const print = $derived(row.printControl(entry));
  const open = $derived(row.isOpen(entry));
  const children = $derived(open ? row.childrenOf(entry) : undefined);
</script>

<!-- A picture leaves a phone-width pane too little room for the name on one
     line, so the whole name stands beside it over several. -->
{#snippet rowName(className?: string)}
  <ClippedName
    name={row.nameOf(entry)}
    wraps
    class={[
      '@max-sm/printer-file-listing:block @max-sm/printer-file-listing:leading-tight @max-sm/printer-file-listing:wrap-anywhere @max-sm/printer-file-listing:whitespace-pre-wrap',
      className,
    ]}
  />
{/snippet}

{#snippet badges()}
  <!-- The row's own Flash button drops its label in a narrow container. -->
  {#if row.isFirmware(entry)}
    <Badge variant="outline" class={BADGE}>
      {t('printerDetail.files.badge.firmware')}
    </Badge>
  {:else if row.isModel(entry)}
    <Badge variant="outline" class={BADGE}>
      {t('printerDetailFiles.badge.modelOnly')}
    </Badge>
  {/if}
{/snippet}

<TableRow
  data-state={row.selection.has(entry.path) ? 'selected' : undefined}
  class={[THUMBNAIL_ROW_MIN_HEIGHT, entry.folder ? LINKED_ROW : undefined]}
>
  <TableCell class="w-11">
    <span class={['flex size-11 items-center justify-center', ABOVE_ROW_LINK]}>
      <SelectCheckbox
        selection={row.selection}
        key={entry.path}
        label={t('printerDetailFiles.select.row', {
          name: row.nameOf(entry),
        })}
      />
    </span>
  </TableCell>
  <TableCell>
    <div
      class="flex items-center gap-3 ps-(--indent) font-semibold @max-sm/printer-file-listing:ps-(--phone-indent)"
      style:--indent={step(depth * 4)}
      style:--phone-indent={step(Math.min(depth, 2) * 2)}
    >
      {#if row.discloses() && entry.folder}
        <!-- The row's own press walks into the folder. -->
        <Button
          variant="ghost"
          size="icon-md"
          class={['@max-md/printer-file-listing:hidden', ABOVE_ROW_LINK]}
          aria-expanded={open}
          label={open
            ? t('printerDetailFiles.tree.collapse', { name: row.nameOf(entry) })
            : t('printerDetailFiles.tree.expand', { name: row.nameOf(entry) })}
          onclick={() => row.onDisclose(entry)}
        >
          <ChevronRightIcon
            aria-hidden="true"
            class={['transition-transform', open && 'rotate-90']}
          />
        </Button>
      {:else}
        <span
          class="hidden size-9 shrink-0 @md/printer-file-listing:block"
          aria-hidden="true"
        ></span>
      {/if}
      <FileThumbnail
        name={row.nameOf(entry)}
        thumbnailUrl={row.thumbnailOf(entry)}
        glyphSrc={entry.folder ? folderIcon : fileIcon}
        size={entry.folder ? 'md' : 'wide'}
        class={[PHONE_PREVIEW, !entry.folder && fileRowPreview(thumbnailSize)]}
      />
      {#if entry.folder}
        <!-- eslint-disable-next-line svelte/no-restricted-html-elements -- a ROW_LINK button, the documented composition for a row that opens a folder -->
        <button
          type="button"
          class={['flex-1 text-start', ROW_LINK]}
          onclick={() => row.onOpenFolder(entry.path)}
        >
          {@render rowName()}
        </button>
      {:else}
        <!-- A badge goes under the name once the name is down to its tail,
             so a narrow column never trades the name for the badge. A name
             over several lines has no such floor and takes the whole line. -->
        <div class="flex flex-1 flex-wrap items-center gap-x-3 gap-y-1">
          {@render rowName('flex-1 @max-sm/printer-file-listing:basis-full')}
          {@render badges()}
        </div>
      {/if}
    </div>
  </TableCell>
  {#if row.shows('size')}
    <TableCell
      class="font-mono text-xs whitespace-nowrap @max-lg/printer-file-listing:hidden"
    >
      {entry.folder ? '' : formatBytes(entry.size)}
    </TableCell>
  {/if}
  <TableCell
    class="hidden whitespace-nowrap @4xl/printer-file-listing:table-cell"
  >
    {entry.modified === undefined ? '' : formatDateTime(entry.modified)}
  </TableCell>
  <TableCell class="text-end">
    <div class="flex items-center justify-end gap-1">
      {#if children !== undefined}
        <!-- Only an expanded folder carries a count, and only where the
             pane has room for it. -->
        <span
          class="shrink-0 text-xs text-muted-foreground @max-sm/printer-file-listing:hidden"
        >
          {t('printerDetailFiles.tree.items', { count: children.length })}
        </span>
      {/if}
      <!-- On the row while the pane has room; the row's menu holds it too. -->
      {#if print}
        <Button
          size="sm"
          class={['@max-sm/printer-file-listing:hidden', ABOVE_ROW_LINK]}
          disabled={print.disabled}
          aria-label={print.reason === undefined
            ? t('printerDetail.files.printFor', { name: row.nameOf(entry) })
            : t('printerDetailFiles.action.printRefusedFor', {
                name: row.nameOf(entry),
                reason: print.reason,
              })}
          {...print.reason === undefined ? {} : { title: print.reason }}
          onclick={() => row.onPrint(entry)}
        >
          <PlayIcon aria-hidden="true" />
          <!-- The word goes where the pane has no room for it. -->
          <span class="hidden @2xl/printer-file-listing:inline"
            >{t('printerDetailFiles.action.print')}</span
          >
        </Button>
      {/if}
      <!-- Where Print sits on a plate. -->
      {#if row.canFlash(entry)}
        <Button
          size="sm"
          class={['@max-md/printer-file-listing:hidden', ABOVE_ROW_LINK]}
          aria-label={t('printerDetail.files.flashFor', {
            name: row.nameOf(entry),
          })}
          onclick={() => {
            row.onFlash(entry);
          }}
        >
          <HardDriveDownloadIcon aria-hidden="true" />
          {t('printerDetail.files.action.flash')}
        </Button>
      {/if}
      <PrinterFileActions {entry} {row} />
    </div>
  </TableCell>
</TableRow>
{#if children !== undefined}
  {#each children as child (child.path)}
    <PrinterFileRow entry={child} depth={depth + 1} {row} {thumbnailSize} />
  {/each}
{/if}
