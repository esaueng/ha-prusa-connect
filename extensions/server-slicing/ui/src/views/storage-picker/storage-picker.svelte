<!--
  Adds models that are already on this server to the plate: one folder of a
  storage at a time, its folders first and then its models, the newest at the
  top. Several models of a folder are chosen together. A double click adds
  one at once.
-->
<script lang="ts">
  import { Box, Folder } from '@lucide/svelte';
  import { formatBytes, formatDateTime } from '@prusa/connect-ui/i18n';
  import {
    Button,
    Checkbox,
    Dialog,
    DialogContent,
    DialogFooter,
    DialogHeader,
    DialogTitle,
    EmptyState,
    FaultAlert,
    FileThumbnail,
    FolderTrail,
    Label,
    ListingSearch,
    ListingSkeleton,
    Select,
    SelectContent,
    SelectItem,
    SelectTrigger,
    SelectValue,
  } from '@prusa/connect-ui/primitives';
  import { onMount, untrack } from 'svelte';

  import type { Translate } from '../../api';
  import type { PrepareApi, StoredModel } from '../prepare-panel/prepare-api';
  import { StoredModels } from './stored-models.svelte';

  let {
    api,
    t,
    onAdd,
    onClose,
  }: {
    api: Pick<PrepareApi, 'sources' | 'browse'>;
    t: Translate;
    /** The chosen models, as `<storage>:<path>` references. */
    onAdd: (refs: string[]) => void;
    onClose: () => void;
  } = $props();

  const models = new StoredModels(untrack(() => api));
  let query = $state('');

  const label = $derived(
    models.sources?.find((one) => one.name === models.storage)?.label ?? '',
  );
  const crumbs = $derived([
    { label, path: '' },
    ...models.path
      .split('/')
      .filter(Boolean)
      .map((name, at, all) => ({
        label: name,
        path: all.slice(0, at + 1).join('/'),
      })),
  ]);
  const shown = $derived.by(() => {
    const needle = query.trim().toLowerCase();
    return models.items?.filter((one) =>
      one.name.toLowerCase().includes(needle),
    );
  });

  const open = (path: string): void => {
    query = '';
    if (models.storage !== undefined) void models.open(models.storage, path);
  };

  const add = (paths: readonly string[]): void => {
    const { storage } = models;
    if (storage === undefined || paths.length === 0) return;
    onAdd(paths.map((path) => `${storage}:${path}`));
  };

  onMount(() => {
    void models.start();
    return () => {
      models.dispose();
    };
  });
</script>

{#snippet detail(one: StoredModel)}
  <span class="truncate font-mono text-xs text-muted-foreground">
    {[formatBytes(one.size), formatDateTime(one.modified)].join(' · ')}
  </span>
{/snippet}

<Dialog
  open
  onOpenChange={(next: boolean) => {
    if (!next) onClose();
  }}
>
  <!-- Portalled out of the page, so the panel carries the module's name for
       the utilities inside it. -->
  <DialogContent
    data-module="com.github.aux.prusa3d.server-slicing"
    size="lg"
    class="max-h-dialog-height"
  >
    <DialogHeader>
      <DialogTitle>{t('slicer.stored.title')}</DialogTitle>
    </DialogHeader>
    <div class="grid min-w-0 gap-3" data-part="storage-picker">
      <div class="flex min-w-0 flex-wrap items-center gap-3">
        {#if models.sources && models.sources.length > 1}
          <Select
            value={models.storage ?? ''}
            onValueChange={(value: string) => {
              query = '';
              void models.open(value, '');
            }}
          >
            <SelectTrigger aria-label={t('slicer.stored.storage')}>
              <SelectValue>{label}</SelectValue>
            </SelectTrigger>
            <SelectContent>
              {#each models.sources as one (one.name)}
                <SelectItem value={one.name} label={one.label}
                  >{one.label}</SelectItem
                >
              {/each}
            </SelectContent>
          </Select>
        {/if}
        <div class="min-w-0 flex-1">
          <ListingSearch
            value={query}
            onValue={(value: string) => {
              query = value;
            }}
            label={t('slicer.stored.search')}
            placeholder={t('slicer.stored.search')}
          />
        </div>
      </div>
      {#if models.path !== ''}
        <FolderTrail {crumbs} label={t('slicer.stored.folder')} onOpen={open} />
      {/if}
      <FaultAlert fault={models.fault} />
      <div class="list min-w-0 overflow-y-auto border border-border">
        {#if models.fault}
          <p class="p-4 text-sm text-muted-foreground">
            {t('slicer.stored.unread')}
          </p>
        {:else if models.sources?.length === 0}
          <EmptyState
            size="sm"
            icon={Folder}
            heading={t('slicer.stored.noStorage')}
          />
        {:else if shown === undefined}
          <ListingSkeleton label={t('slicer.stored.reading')} rows={5} />
        {:else if shown.length === 0}
          <EmptyState
            size="sm"
            icon={Box}
            heading={t(query ? 'slicer.stored.noMatch' : 'slicer.stored.empty')}
            description={query ? undefined : t('slicer.stored.emptyNote')}
          />
        {:else}
          <ul class="grid min-w-0 divide-y divide-border">
            {#each shown as one (one.path)}
              <li class="min-w-0">
                {#if one.folder}
                  <Button
                    variant="ghost"
                    class="h-auto! w-full justify-start! gap-3 rounded-none! px-3! py-2!"
                    data-part="stored-folder"
                    onclick={() => {
                      open(one.path);
                    }}
                  >
                    <Folder aria-hidden="true" />
                    <span class="truncate">{one.name}</span>
                  </Button>
                {:else}
                  {@const chosen = models.chosen.includes(one.path)}
                  <!-- A double click adds the one model; its checkbox and the
                       button under the list do the same from the keyboard. -->
                  <Label
                    class={[
                      'flex min-w-0 cursor-pointer items-center gap-3 px-3 py-2 hover:bg-accent',
                      chosen && 'bg-accent',
                    ]}
                    data-part="stored-model"
                    ondblclick={() => {
                      add([one.path]);
                    }}
                  >
                    <Checkbox
                      checked={chosen}
                      onCheckedChange={() => {
                        models.toggle(one.path);
                      }}
                    />
                    <FileThumbnail
                      name={one.name}
                      thumbnailUrl={one.thumbnailUrl}
                      glyph={Box}
                    />
                    <span class="grid min-w-0">
                      <span class="truncate text-sm font-medium"
                        >{one.name}</span
                      >
                      {@render detail(one)}
                    </span>
                  </Label>
                {/if}
              </li>
            {/each}
          </ul>
        {/if}
      </div>
    </div>
    <DialogFooter>
      <Button variant="secondary" size="md" onclick={onClose}
        >{t('slicer.stored.cancel')}</Button
      >
      <Button
        size="md"
        disabled={models.chosen.length === 0}
        onclick={() => {
          add(models.chosen);
        }}>{t('slicer.stored.add', { count: models.chosen.length })}</Button
      >
    </DialogFooter>
  </DialogContent>
</Dialog>

<style>
  .list {
    block-size: 22rem;
    max-block-size: 50svh;
  }
</style>
