<!--
  The tools that change the plate, in one column at the start edge of the 3D
  view, each with its name under its icon: move, rotate, scale, lay flat, cut,
  measure and paint, then the menu that arranges, copies and splits. On a
  `narrow` plate, such as a phone's, they are one row of icons over the view:
  move, rotate, scale and arrange, and a More tools menu that holds the rest.
  Painting needs a wider screen, and the menu says so.
-->
<script lang="ts">
  import {
    Box,
    Brush,
    ChevronDown,
    Copy,
    LayoutGrid,
    type LucideIcon,
    Move,
    PanelBottom,
    Redo2,
    Rotate3d,
    Ruler,
    Scale3d,
    Scissors,
    Split,
    Square,
    Undo2,
    Wrench,
  } from '@lucide/svelte';
  import {
    Button,
    DropdownMenu,
    DropdownMenuCheckboxItem,
    DropdownMenuContent,
    DropdownMenuItem,
    DropdownMenuLabel,
    DropdownMenuRadioGroup,
    DropdownMenuRadioItem,
    DropdownMenuSeparator,
    DropdownMenuTrigger,
    Separator,
    ToggleGroup,
    ToggleGroupItem,
  } from '@prusa/connect-ui/primitives';

  import type { Translate } from '../../api';
  import { PAINT_TOOLS } from '../../plate/paint';
  import type { PaintBrush } from '../../plate/paint-brush.svelte';
  import {
    PLATE_MODES,
    type Plate,
    type PlateMode,
  } from '../../plate/plate.svelte';

  let {
    plate,
    brush,
    top,
    narrow = false,
    t,
    onView,
    onArrange,
    onCopy,
    onSplit,
  }: {
    plate: Plate;
    /** What the paint tools are set to, which the Paint tool chooses between. */
    brush?: PaintBrush;
    /** The view looks straight down at the bed. */
    top: boolean;
    /** The plate is too narrow for every tool with its name, as on a phone. */
    narrow?: boolean;
    t: Translate;
    onView: (top: boolean) => void;
    /** Arranges by outline; with `turn`, parts may be turned to fit. */
    onArrange: (scope: 'all' | 'selection', turn: boolean) => void;
    onCopy: () => void;
    /** Splits the one selected object into objects or into parts. */
    onSplit: (into: 'objects' | 'parts') => void;
  } = $props();

  interface Tool {
    readonly mode: PlateMode;
    readonly key: string;
    readonly icon: LucideIcon;
    /** The tool is in the row of a phone too, not only in More tools. */
    readonly first?: boolean;
  }

  const TOOLS: readonly Tool[] = [
    { mode: 'move', key: 'slicer.plate.move', icon: Move, first: true },
    { mode: 'rotate', key: 'slicer.plate.rotate', icon: Rotate3d, first: true },
    {
      mode: 'scale',
      key: 'slicer.plate.scaleTool',
      icon: Scale3d,
      first: true,
    },
    { mode: 'layflat', key: 'slicer.plate.layFlat', icon: PanelBottom },
    { mode: 'cut', key: 'slicer.plate.cut', icon: Scissors },
    { mode: 'measure', key: 'slicer.plate.measure', icon: Ruler },
    { mode: 'paint', key: 'slicer.paint.tool', icon: Brush },
  ];

  /** Arrange may turn parts about Z to fit more on the bed. */
  let turnToFit = $state(false);
  const none = $derived(plate.parts.length === 0);
  const unselected = $derived(plate.selected.length === 0);
  const tools = $derived(
    TOOLS.filter(
      (tool) =>
        (!narrow || tool.first === true) &&
        (tool.mode !== 'paint' || brush !== undefined),
    ),
  );

  const choose = (value: string): void => {
    const mode = PLATE_MODES.find((one) => one === value);
    if (mode) plate.mode = mode;
  };

  // A tool of the column fills it, its name under its icon. The library's
  // sizes are for a row, so the column sets its own over them.
  const COLUMN =
    'grid! h-auto! w-full justify-items-center gap-1! rounded-sm! px-0! py-1.5! text-xs!';
</script>

<div
  class={[
    'border-border bg-card',
    narrow
      ? 'flex min-w-0 flex-wrap items-center gap-1 border-b px-2 py-1'
      : 'grid w-24 shrink-0 content-start gap-1 overflow-y-auto border-e p-1',
  ]}
  role="toolbar"
  aria-label={t('slicer.plate.tools')}
  aria-orientation={narrow ? 'horizontal' : 'vertical'}
  data-part="plate-tools"
>
  <!-- The group picks its one Tab stop when it mounts, among the tools
       that are not disabled. An empty plate disables them all, and the
       group kept no stop once a part arrived, so Tab passed it by. It is
       drawn again when the plate stops or starts being empty. -->
  {#key none}
    <ToggleGroup
      type="single"
      orientation={narrow ? 'horizontal' : 'vertical'}
      class={narrow ? undefined : 'grid! w-full gap-1'}
      aria-label={t('slicer.plate.tool')}
      value={plate.mode}
      onValueChange={choose}
    >
      {#each tools as tool (tool.mode)}
        <ToggleGroupItem
          class={narrow ? undefined : COLUMN}
          value={tool.mode}
          disabled={none}
          data-part="plate-tool-{tool.mode}"
        >
          <tool.icon aria-hidden="true" /><span class={{ 'sr-only': narrow }}
            >{t(tool.key)}</span
          >
        </ToggleGroupItem>
      {/each}
    </ToggleGroup>
  {/key}

  {#if brush && plate.mode === 'paint'}
    <ToggleGroup
      type="single"
      size="sm"
      variant="outline"
      orientation={narrow ? 'horizontal' : 'vertical'}
      class={narrow ? undefined : 'grid! w-full gap-1'}
      value={brush.tool}
      aria-label={t('slicer.paint.what')}
      data-part="paint-tool"
      onValueChange={(value: string) => {
        const tool = PAINT_TOOLS.find((one) => one === value);
        if (tool) brush.tool = tool;
      }}
    >
      {#each PAINT_TOOLS as tool (tool)}
        <ToggleGroupItem
          class={narrow
            ? undefined
            : 'w-full rounded-sm! border-l! px-0! text-xs!'}
          value={tool}
          >{t(
            tool === 'supports' ? 'slicer.paint.supports' : 'slicer.paint.seam',
          )}</ToggleGroupItem
        >
      {/each}
    </ToggleGroup>
  {/if}

  {#if !narrow}
    <Separator />
  {/if}

  <DropdownMenu>
    <DropdownMenuTrigger>
      {#snippet child({ props })}
        {#if narrow}
          <Button
            {...props}
            variant="ghost"
            size="icon-md"
            disabled={none}
            label={t('slicer.plate.arrange')}><LayoutGrid /></Button
          >
        {:else}
          <Button
            {...props}
            variant="ghost"
            size="md"
            class={COLUMN}
            disabled={none}
          >
            <LayoutGrid aria-hidden="true" />
            <span class="inline-flex items-center gap-0.5"
              >{t('slicer.plate.arrange')}<ChevronDown
                class="size-3"
                aria-hidden="true"
              /></span
            >
          </Button>
        {/if}
      {/snippet}
    </DropdownMenuTrigger>
    <DropdownMenuContent align="start" side={narrow ? 'bottom' : 'right'}>
      <DropdownMenuItem
        onSelect={() => {
          onArrange('all', turnToFit);
        }}><LayoutGrid />{t('slicer.plate.arrangeAll')}</DropdownMenuItem
      >
      <DropdownMenuItem
        disabled={unselected}
        onSelect={() => {
          onArrange('selection', turnToFit);
        }}><LayoutGrid />{t('slicer.plate.arrangeSelection')}</DropdownMenuItem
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

  {#if narrow}
    <DropdownMenu>
      <DropdownMenuTrigger>
        {#snippet child({ props })}
          <Button
            {...props}
            variant="ghost"
            size="icon-md"
            label={t('slicer.plate.moreTools')}
            data-part="more-tools"><Wrench /></Button
          >
        {/snippet}
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start">
        <DropdownMenuRadioGroup value={plate.mode} onValueChange={choose}>
          {#each TOOLS as tool (tool.mode)}
            {#if tool.first !== true && tool.mode !== 'paint'}
              <DropdownMenuRadioItem value={tool.mode} disabled={none}
                >{t(tool.key)}</DropdownMenuRadioItem
              >
            {/if}
          {/each}
        </DropdownMenuRadioGroup>
        {#if brush}
          <DropdownMenuItem disabled data-part="paint-wide-only">
            <Brush />
            <span class="grid">
              <span>{t('slicer.paint.tool')}</span>
              <span class="text-xs text-muted-foreground"
                >{t('slicer.plate.wideOnly')}</span
              >
            </span>
          </DropdownMenuItem>
        {/if}
        <DropdownMenuSeparator />
        <DropdownMenuItem
          disabled={!plate.canUndo}
          onSelect={() => {
            plate.undo();
          }}><Undo2 />{t('slicer.plate.undo')}</DropdownMenuItem
        >
        <DropdownMenuItem
          disabled={!plate.canRedo}
          onSelect={() => {
            plate.redo();
          }}><Redo2 />{t('slicer.plate.redo')}</DropdownMenuItem
        >
        <DropdownMenuSeparator />
        <DropdownMenuLabel>{t('slicer.plate.view')}</DropdownMenuLabel>
        <DropdownMenuRadioGroup
          value={top ? 'top' : 'angled'}
          onValueChange={(value: string) => {
            onView(value === 'top');
          }}
        >
          <DropdownMenuRadioItem value="angled"
            ><Box />{t('slicer.plate.angled')}</DropdownMenuRadioItem
          >
          <DropdownMenuRadioItem value="top"
            ><Square />{t('slicer.plate.top')}</DropdownMenuRadioItem
          >
        </DropdownMenuRadioGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  {/if}
</div>
