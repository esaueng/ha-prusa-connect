<!--
  The one row of tools over the 3D view: whatever the page puts first (the
  Prepare and Preview switch); add a model; move, rotate, scale, lay flat,
  cut, measure, paint (with its choice of supports or the seam), and the menu that
  arranges, copies and splits; undo, redo
  and the view; then whatever the page puts at the end (the printer, the
  settings and the Print button), and the menu that leads to the versions,
  the jobs and the API. Without `editing` the row keeps only the view and the
  two ends, for the Preview.
-->
<script lang="ts">
  import {
    Box,
    Brush,
    ChevronDown,
    Copy,
    Ellipsis,
    LayoutGrid,
    Move,
    PanelBottom,
    Plus,
    Redo2,
    Ruler,
    Rotate3d,
    Scale3d,
    Scissors,
    Split,
    Square,
    Undo2,
  } from '@lucide/svelte';
  import {
    Button,
    DropdownMenu,
    DropdownMenuCheckboxItem,
    DropdownMenuContent,
    DropdownMenuItem,
    DropdownMenuSeparator,
    DropdownMenuTrigger,
    Input,
    Label,
    Separator,
    ToggleGroup,
    ToggleGroupItem,
  } from '@prusa/connect-ui/primitives';
  import type { Snippet } from 'svelte';

  import type { Translate } from '../../api';
  import type { PaintBrush } from '../../plate/paint-brush.svelte';
  import { PAINT_TOOLS } from '../../plate/paint';
  import {
    PLATE_MODES,
    type Plate,
    SCALE_PERCENT,
  } from '../../plate/plate.svelte';
  import type { ToolbarLink } from './types';

  let {
    plate,
    brush,
    top,
    adding = false,
    links,
    t,
    onAdd,
    onView,
    onArrange,
    onCopy,
    onSplit,
    editing = true,
    leading,
    trailing,
  }: {
    plate: Plate;
    /** What the paint tools are set to, which the Paint tool chooses between. */
    brush?: PaintBrush;
    /** The view looks straight down at the bed. */
    top: boolean;
    /** A model is being read, so Add waits. */
    adding?: boolean;
    /** The pages of this module the ⋯ menu leads to. */
    links: readonly ToolbarLink[];
    t: Translate;
    onAdd: () => void;
    onView: (top: boolean) => void;
    /** Arranges by outline; with `turn`, parts may be turned to fit. */
    onArrange: (scope: 'all' | 'selection', turn: boolean) => void;
    onCopy: () => void;
    /** Splits the one selected object into objects or into parts. */
    onSplit: (into: 'objects' | 'parts') => void;
    /** The tools that change the plate are shown. */
    editing?: boolean;
    leading?: Snippet;
    trailing?: Snippet;
  } = $props();

  const id = $props.id();
  /**
   * The tools take less room on a narrow plate, so they fit on one row with
   * Add. A touch screen keeps its touch targets, whatever the width.
   */
  const NARROW_TOOL = '@max-4xl/plate:min-w-8 @max-4xl/plate:px-1.5';
  /** Arrange may turn parts about Z to fit more on the bed. */
  let turnToFit = $state(false);
  const none = $derived(plate.parts.length === 0);

  /** Applies a typed scale; a value the plate refuses puts the shown one back. */
  const scaled = (event: Event): void => {
    if (!(event.currentTarget instanceof HTMLInputElement)) return;
    const input = event.currentTarget;
    if (Number.isFinite(input.valueAsNumber) && input.validity.valid)
      plate.scale(input.valueAsNumber);
    input.value = String(plate.selectionScale ?? '');
  };
  const unselected = $derived(plate.selected.length === 0);
</script>

<div
  class="flex min-w-0 flex-wrap items-center gap-x-1 gap-y-1 border-b border-border bg-card px-2 py-1"
  role="toolbar"
  aria-label={t('slicer.plate.tools')}
  data-part="plate-toolbar"
>
  {#if leading}
    {@render leading()}
    <!-- A vertical separator fills its parent, so the parent sets its height.
         A narrow plate leaves it out, so the tools fit on fewer rows. -->
    <div class="mx-1 flex h-6 @max-4xl/plate:hidden">
      <Separator orientation="vertical" />
    </div>
  {/if}

  {#if editing}
    <!-- On a narrow plate the label is hidden, and the button is no wider
         than its icon needs, so the tools fit on fewer rows. -->
    <Button
      variant="ghost"
      size="md"
      class="@max-4xl/plate:px-2"
      disabled={adding}
      data-part="plate-add"
      onclick={onAdd}
    >
      <Plus aria-hidden="true" /><span class="@max-4xl/plate:sr-only"
        >{t('slicer.plate.add')}</span
      >
    </Button>

    <!-- A vertical separator fills its parent, so the parent sets its height.
         A narrow plate leaves it out, so the tools fit on fewer rows. -->
    <div class="mx-1 flex h-6 @max-4xl/plate:hidden">
      <Separator orientation="vertical" />
    </div>

    <ToggleGroup
      type="single"
      value={plate.mode}
      onValueChange={(value: string) => {
        const mode = PLATE_MODES.find((one) => one === value);
        if (mode) plate.mode = mode;
      }}
    >
      <ToggleGroupItem class={NARROW_TOOL} value="move" disabled={none}>
        <Move aria-hidden="true" /><span class="@max-4xl/plate:sr-only"
          >{t('slicer.plate.move')}</span
        >
      </ToggleGroupItem>
      <ToggleGroupItem
        class={NARROW_TOOL}
        value="rotate"
        disabled={none}
        data-part="plate-rotate"
      >
        <Rotate3d aria-hidden="true" /><span class="@max-4xl/plate:sr-only"
          >{t('slicer.plate.rotate')}</span
        >
      </ToggleGroupItem>
      <ToggleGroupItem
        class={NARROW_TOOL}
        value="scale"
        disabled={none}
        data-part="plate-scale-tool"
      >
        <Scale3d aria-hidden="true" /><span class="@max-4xl/plate:sr-only"
          >{t('slicer.plate.scaleTool')}</span
        >
      </ToggleGroupItem>
      <ToggleGroupItem class={NARROW_TOOL} value="layflat" disabled={none}>
        <PanelBottom aria-hidden="true" /><span class="@max-4xl/plate:sr-only"
          >{t('slicer.plate.layFlat')}</span
        >
      </ToggleGroupItem>
      <ToggleGroupItem
        class={NARROW_TOOL}
        value="cut"
        disabled={none}
        data-part="plate-cut"
      >
        <Scissors aria-hidden="true" /><span class="@max-4xl/plate:sr-only"
          >{t('slicer.plate.cut')}</span
        >
      </ToggleGroupItem>
      <ToggleGroupItem
        class={NARROW_TOOL}
        value="measure"
        disabled={none}
        data-part="plate-measure"
      >
        <Ruler aria-hidden="true" /><span class="@max-4xl/plate:sr-only"
          >{t('slicer.plate.measure')}</span
        >
      </ToggleGroupItem>
      {#if brush}
        <ToggleGroupItem
          class={NARROW_TOOL}
          value="paint"
          disabled={none}
          data-part="plate-paint"
        >
          <Brush aria-hidden="true" /><span class="@max-4xl/plate:sr-only"
            >{t('slicer.paint.tool')}</span
          >
        </ToggleGroupItem>
      {/if}
    </ToggleGroup>

    {#if brush && plate.mode === 'paint'}
      <ToggleGroup
        type="single"
        size="sm"
        value={brush.tool}
        aria-label={t('slicer.paint.what')}
        data-part="paint-tool"
        onValueChange={(value: string) => {
          const tool = PAINT_TOOLS.find((one) => one === value);
          if (tool) brush.tool = tool;
        }}
      >
        <ToggleGroupItem value="supports"
          >{t('slicer.paint.supports')}</ToggleGroupItem
        >
        <ToggleGroupItem value="seam">{t('slicer.paint.seam')}</ToggleGroupItem>
      </ToggleGroup>
    {/if}

    <DropdownMenu>
      <DropdownMenuTrigger>
        {#snippet child({ props })}
          <Button
            {...props}
            variant="ghost"
            size="md"
            class="@max-4xl/plate:px-2"
            disabled={none}
          >
            <LayoutGrid aria-hidden="true" /><span
              class="@max-4xl/plate:sr-only">{t('slicer.plate.arrange')}</span
            ><ChevronDown aria-hidden="true" />
          </Button>
        {/snippet}
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start">
        <DropdownMenuItem
          onSelect={() => {
            onArrange('all', turnToFit);
          }}><LayoutGrid />{t('slicer.plate.arrangeAll')}</DropdownMenuItem
        >
        <DropdownMenuItem
          disabled={unselected}
          onSelect={() => {
            onArrange('selection', turnToFit);
          }}
          ><LayoutGrid />{t('slicer.plate.arrangeSelection')}</DropdownMenuItem
        >
        <DropdownMenuCheckboxItem
          bind:checked={turnToFit}
          closeOnSelect={false}
          data-part="arrange-turn"
          >{t('slicer.plate.arrangeTurn')}</DropdownMenuCheckboxItem
        >
        <DropdownMenuSeparator />
        <DropdownMenuItem disabled={unselected} onSelect={onCopy}
          ><Copy />{t('slicer.plate.copy')}</DropdownMenuItem
        >
        <DropdownMenuSeparator />
        <DropdownMenuItem
          disabled={plate.selected.length !== 1}
          onSelect={() => {
            onSplit('objects');
          }}><Split />{t('slicer.plate.splitObjects')}</DropdownMenuItem
        >
        <DropdownMenuItem
          disabled={plate.selected.length !== 1}
          onSelect={() => {
            onSplit('parts');
          }}><Split />{t('slicer.plate.splitParts')}</DropdownMenuItem
        >
      </DropdownMenuContent>
    </DropdownMenu>

    {#if !unselected}
      <div class="flex items-center gap-2 ps-1" data-part="plate-scale">
        <Label for="{id}-scale"
          ><span class="whitespace-nowrap">{t('slicer.plate.scale')}</span
          ></Label
        >
        <!-- The input fills its box, so the box sets its width. -->
        <div class="w-20">
          <Input
            id="{id}-scale"
            type="number"
            min={SCALE_PERCENT.min}
            max={SCALE_PERCENT.max}
            step="any"
            value={plate.selectionScale ?? ''}
            onchange={scaled}
          />
        </div>
      </div>
    {/if}

    <!-- A vertical separator fills its parent, so the parent sets its height. -->
    <div class="mx-1 flex h-6"><Separator orientation="vertical" /></div>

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
  <ToggleGroup
    type="single"
    value={top ? 'top' : 'angled'}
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

  <div class="ms-auto flex min-w-0 flex-wrap items-center justify-end gap-1">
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
