<!--
  The one row over the workspace: whatever the page puts first (the Prepare
  and Preview switch); add a model from this device or from Storage; undo,
  redo and the view; then whatever the page puts at the end (the settings),
  and the menu that leads to the versions, the jobs and the API. Without
  `editing` the row keeps only the view and the two ends, for the Preview. On
  a `narrow` plate, such as a phone's, undo, redo and the view are in the More
  tools menu of the tools instead.
-->
<script lang="ts">
  import {
    Box,
    ChevronDown,
    Ellipsis,
    FileUp,
    FolderOpen,
    Plus,
    Redo2,
    Square,
    Undo2,
  } from '@lucide/svelte';
  import {
    Button,
    DropdownMenu,
    DropdownMenuContent,
    DropdownMenuItem,
    DropdownMenuTrigger,
    Separator,
    ToggleGroup,
    ToggleGroupItem,
  } from '@prusa/connect-ui/primitives';
  import type { Snippet } from 'svelte';

  import type { Translate } from '../../api';
  import type { Plate } from '../../plate/plate.svelte';
  import type { ToolbarLink } from './types';

  let {
    plate,
    top,
    adding = false,
    links,
    t,
    onAdd,
    onAddStored,
    onView,
    editing = true,
    narrow = false,
    leading,
    trailing,
  }: {
    plate: Plate;
    /** The view looks straight down at the bed. */
    top: boolean;
    /** A model is being read, so Add waits. */
    adding?: boolean;
    /** The pages of this module the ⋯ menu leads to. */
    links: readonly ToolbarLink[];
    t: Translate;
    /** Adds files from the person's device. */
    onAdd: () => void;
    /** Adds a file from a storage of this server. */
    onAddStored?: (() => void) | undefined;
    onView: (top: boolean) => void;
    /** The tools that change the plate are shown. */
    editing?: boolean;
    /** The plate is too narrow for every control on one row, as on a phone. */
    narrow?: boolean;
    leading?: Snippet;
    trailing?: Snippet;
  } = $props();
</script>

{#snippet divider()}
  <!-- A vertical separator fills its parent, so the parent sets its height. -->
  {#if !narrow}
    <div class="mx-1 flex h-6"><Separator orientation="vertical" /></div>
  {/if}
{/snippet}

<div
  class="flex min-w-0 flex-wrap items-center gap-1 border-b border-border bg-card px-2 py-1"
  role="toolbar"
  aria-label={t('slicer.plate.bar')}
  data-part="plate-toolbar"
>
  {#if leading}
    {@render leading()}
    {@render divider()}
  {/if}

  {#if editing}
    <div class="flex items-stretch gap-px">
      <!-- On a narrow plate the button is no wider than its icon needs. -->
      <Button
        variant="secondary"
        size="md"
        class={{ 'px-2.5!': narrow }}
        disabled={adding}
        data-part="plate-add"
        onclick={onAdd}
      >
        <Plus aria-hidden="true" /><span class={{ 'sr-only': narrow }}
          >{t('slicer.plate.add')}</span
        >
      </Button>
      {#if onAddStored}
        <DropdownMenu>
          <DropdownMenuTrigger>
            {#snippet child({ props })}
              <Button
                {...props}
                variant="secondary"
                size="icon-md"
                disabled={adding}
                label={t('slicer.plate.addFrom')}
                data-part="plate-add-from"><ChevronDown /></Button
              >
            {/snippet}
          </DropdownMenuTrigger>
          <DropdownMenuContent align="start">
            <DropdownMenuItem onSelect={onAdd}
              ><FileUp />{t('slicer.plate.addFromDevice')}</DropdownMenuItem
            >
            <DropdownMenuItem onSelect={onAddStored}
              ><FolderOpen />{t(
                'slicer.plate.addFromStorage',
              )}</DropdownMenuItem
            >
          </DropdownMenuContent>
        </DropdownMenu>
      {/if}
    </div>
    {@render divider()}
  {/if}

  {#if editing && !narrow}
    <Button
      variant="ghost"
      size="icon-md"
      label={t('slicer.plate.undo')}
      disabled={!plate.canUndo}
      onclick={() => {
        plate.undo();
      }}><Undo2 /></Button
    >
    <Button
      variant="ghost"
      size="icon-md"
      label={t('slicer.plate.redo')}
      disabled={!plate.canRedo}
      onclick={() => {
        plate.redo();
      }}><Redo2 /></Button
    >
  {/if}
  {#if !(narrow && editing)}
    <ToggleGroup
      type="single"
      value={top ? 'top' : 'angled'}
      aria-label={t('slicer.plate.view')}
      onValueChange={(value: string) => {
        if (value) onView(value === 'top');
      }}
    >
      <ToggleGroupItem value="angled" aria-label={t('slicer.plate.angled')}
        ><Box aria-hidden="true" /></ToggleGroupItem
      >
      <ToggleGroupItem value="top" aria-label={t('slicer.plate.top')}
        ><Square aria-hidden="true" /></ToggleGroupItem
      >
    </ToggleGroup>
  {/if}

  <!-- A narrow plate gives the printer and the settings a row of their own, in
       both views, so the printer keeps its name. -->
  <div
    class={[
      'ms-auto flex min-w-0 items-center justify-end gap-1',
      narrow && 'flex-1 basis-96 flex-wrap',
    ]}
  >
    {@render trailing?.()}
    <DropdownMenu>
      <DropdownMenuTrigger>
        {#snippet child({ props })}
          <Button
            {...props}
            variant="ghost"
            size="icon-md"
            label={t('slicer.plate.more')}><Ellipsis /></Button
          >
        {/snippet}
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end">
        {#each links as link (link.href)}
          <DropdownMenuItem>
            {#snippet child({ props })}
              <a {...props} href={link.href}>{link.label}</a>
            {/snippet}
          </DropdownMenuItem>
        {/each}
      </DropdownMenuContent>
    </DropdownMenu>
  </div>
</div>
