<!--
  A listing's whole toolbar: what it is narrowed to, and how it is drawn.

  One layout for every listing, in one order: the search, the facets, the
  filter toggles, `afterFacets`, Clear filters, then `beforeControls` (the
  sort) pushed to the end of its line. Those wrap among themselves: the search
  grows to fill the first line and the facets carry on under it once they no
  longer fit beside it. `trailing` and the field picker and view switch sit
  apart from them, at the end of the first line, and drop to a line of their
  own only when they would leave the filters too narrow to use.

  A narrow toolbar draws two lines. The first is the search with the Filters
  button and the field picker, the second the sort and the view switch. The
  open filters and Clear filters stand under both. The wrappers are
  `display: contents` there, so every control is a child of the one row that
  wraps. The controls that stand elsewhere in a wide toolbar are written twice
  and one of the two is not displayed: moving them with `order` would send the
  keyboard focus back and forth between the lines.

  No wrapper is a size container of its own. Where one stops being a container
  because the toolbar got narrow, Chromium keeps the old answer to the
  toolbar's queries inside it when the toolbar gets wide again.
-->
<script lang="ts">
  import ListFilterIcon from '@lucide/svelte/icons/list-filter';
  import { Toggle as TogglePrimitive } from 'bits-ui';
  import { untrack } from 'svelte';

  import { formatNumber, t } from '../../i18n';
  import Button from '../button/button.svelte';
  import {
    CONTROL_FILL,
    CONTROL_RING,
    CONTROL_SIZES,
    CONTROL_TRIGGER,
  } from '../control-trigger/control-trigger';
  import FacetPopover from '../facet-popover/facet-popover.svelte';
  import { facetListSummary } from '../facet-popover/summary';
  import { CONTROL_ON } from '../facet-popover/variants';
  import FieldPicker from '../field-picker/field-picker.svelte';
  import ListingControls from '../listing-controls/listing-controls.svelte';
  import type { FacetDimension } from '../listing-state/types';
  import SelectFacet from '../select-facet/select-facet.svelte';
  import { clearFacets } from './clear-facets';
  import type { ListingToolbarProps } from './types';

  /** Past this many values the list gets a search box. */
  const SEARCHABLE_ABOVE = 8;

  const PANEL_WIDTH = 272;

  const uid = $props.id();

  let {
    search,
    afterFacets,
    counts,
    countsActive = 0,
    beforeControls,
    trailing,
    facets = [],
    filtersActive,
    onClearFilters,
    toggles = [],
    fields,
    fieldState,
    view,
    class: className,
  }: ListingToolbarProps = $props();

  const wordFor = (facet: FacetDimension, value: string): string =>
    facet.labelFor?.(value) ?? value;

  const optionsOf = (facet: FacetDimension) =>
    facet.values.map((value) => ({
      value,
      label: wordFor(facet, value),
      count: facet.counts?.get(value),
    }));

  const pick = (facet: FacetDimension, value: string): void => {
    if (facet.mode === 'single') {
      facet.onSelectedChange(
        value === '' || facet.selected.includes(value) ? [] : [value],
      );
      return;
    }
    facet.onSelectedChange(
      facet.selected.includes(value)
        ? facet.selected.filter((held) => held !== value)
        : [...facet.selected, value],
    );
  };

  const activeCount = $derived(
    facets.reduce((sum, facet) => sum + facet.selected.length, 0) +
      toggles.filter((flag) => flag.pressed).length +
      countsActive,
  );

  const foldable = $derived(
    facets.length > 0 || toggles.length > 0 || counts !== undefined,
  );

  // Whether the filters behind the Filters button are open.
  let filtersOpen = $state(false);

  // Which of the two field pickers is open. One that is not displayed any more
  // hands its open panel to the other, so a phone turned on its side keeps the
  // panel and the keyboard focus in it.
  let openPicker = $state<'narrow' | 'wide'>();
  // Zero while it is not displayed. The toolbar's own width would not tell: it
  // is read in whole pixels, and the breakpoint can fall inside one.
  let widePickerWidth = $state(0);
  const hasPicker = $derived(
    view !== undefined && fields !== undefined && fieldState !== undefined,
  );

  const setPicker = (which: 'narrow' | 'wide', open: boolean): void => {
    if (open) openPicker = which;
    else if (openPicker === which) openPicker = undefined;
  };

  $effect(() => {
    const drawn = widePickerWidth > 0 ? 'wide' : 'narrow';
    if (!hasPicker) openPicker = undefined;
    else if (untrack(() => openPicker) !== undefined) openPicker = drawn;
  });

  const narrowed = $derived(
    filtersActive ??
      (facets.some((facet) => facet.selected.length > 0) ||
        toggles.some((flag) => flag.pressed)),
  );

  const clearFilters = (): void => {
    if (onClearFilters) {
      onClearFilters();
      return;
    }
    clearFacets(facets);
    for (const flag of toggles) {
      if (flag.pressed) flag.onPressedChange(false);
    }
  };
</script>

{#snippet facetControls()}
  {#each facets as facet (facet.id)}
    <FacetPopover
      label={facet.label}
      size="sm"
      width={PANEL_WIDTH}
      swatches={facet.swatches}
      summary={facetListSummary(
        facet.selected.map((value) => wordFor(facet, value)),
      )}
    >
      {#if facet.panel}
        {@render facet.panel()}
      {:else}
        <SelectFacet
          options={optionsOf(facet)}
          selected={[...facet.selected]}
          onToggle={(value: string) => {
            pick(facet, value);
          }}
          mode={facet.mode}
          allLabel={facet.allLabel}
          searchable={facet.searchable ??
            facet.values.length > SEARCHABLE_ABOVE}
        />
      {/if}
    </FacetPopover>
  {/each}
  {#each toggles as flag (flag.id)}
    <!-- A filter in the facets' row, so it wears their box and their picked
         fill rather than the toggle's own look. -->
    <TogglePrimitive.Root
      data-slot="listing-toggle"
      data-on={flag.pressed ? true : undefined}
      class={[
        CONTROL_TRIGGER,
        CONTROL_FILL,
        CONTROL_RING,
        CONTROL_SIZES.sm,
        CONTROL_ON,
      ]}
      pressed={flag.pressed}
      onPressedChange={flag.onPressedChange}
    >
      {@render flag.icon?.()}
      {flag.label}
    </TogglePrimitive.Root>
  {/each}
{/snippet}

{#snippet clearButton()}
  <Button variant="ghost" size="sm" onclick={clearFilters}>
    {t('primitives.listing.clearFilters')}
  </Button>
{/snippet}

<!-- `items-start`: when the filters run onto further lines, `trailing` and
     the view switch stay level with the first one. -->
<div
  data-slot="listing-toolbar"
  class={['@container/toolbar flex flex-wrap items-start gap-2', className]}
>
  <!-- The basis is room for one facet or picker. With a search the side is
       never narrower than the search's own minimum: the other side wraps
       under this one rather than the search running under it. -->
  <div
    class={[
      'flex grow basis-24 flex-wrap items-center gap-2 @max-xl/toolbar:contents',
      search && 'min-w-40',
    ]}
  >
    {#if search}
      <!-- A block, so the search's own box (which holds its clear button)
           takes the whole width this gives it. -->
      <div
        class={[
          'max-w-sm min-w-40 grow basis-48 @max-xl/toolbar:max-w-none @max-xl/toolbar:min-w-0',
          // Wide enough that a sort or an act goes to the second line, and
          // no wider where the view switch still fits on the first.
          (beforeControls ?? trailing)
            ? '@max-xl/toolbar:basis-1/2'
            : '@max-xl/toolbar:basis-2/5',
        ]}
      >
        {@render search()}
      </div>
    {/if}
    <div class="contents @max-xl/toolbar:hidden">
      {@render facetControls()}
      {@render counts?.()}
    </div>
    {#if foldable}
      <div class="hidden shrink-0 @max-xl/toolbar:block">
        <Button
          variant="secondary"
          size="icon-lg"
          label={t('primitives.listing.filters', { count: activeCount })}
          aria-expanded={filtersOpen}
          aria-controls={filtersOpen ? `${uid}-filters` : undefined}
          class="relative"
          onclick={() => {
            filtersOpen = !filtersOpen;
          }}
        >
          <ListFilterIcon aria-hidden="true" class="size-icon-min" />
          {#if activeCount > 0}
            <span
              aria-hidden="true"
              class="absolute -end-1 -top-1 grid size-4 place-items-center rounded-full bg-primary font-mono text-xs leading-none text-primary-foreground tabular-nums"
            >
              {formatNumber(activeCount)}
            </span>
          {/if}
        </Button>
      </div>
    {/if}
    {@render afterFacets?.()}
    {#if view && fields && fieldState}
      <div class="hidden shrink-0 @max-xl/toolbar:block">
        <FieldPicker
          {fields}
          state={fieldState}
          bind:open={
            () => openPicker === 'narrow',
            (open: boolean) => setPicker('narrow', open)
          }
        />
      </div>
    {/if}
    {#if narrowed}
      <div class="contents @max-xl/toolbar:hidden">{@render clearButton()}</div>
    {/if}
    {#if beforeControls}
      <div
        data-slot="listing-toolbar-actions"
        class="ms-auto flex max-w-full flex-wrap items-center gap-2 @max-xl/toolbar:ms-0 @max-xl/toolbar:grow @max-xl/toolbar:basis-2/5"
      >
        {@render beforeControls()}
      </div>
    {/if}
  </div>

  {#if trailing !== undefined || view !== undefined}
    <div
      data-slot="listing-toolbar-actions"
      class="ms-auto flex shrink-0 items-center gap-2 @max-xl/toolbar:contents"
    >
      {#if trailing}
        <div
          class="contents @max-xl/toolbar:flex @max-xl/toolbar:grow @max-xl/toolbar:basis-2/5"
        >
          {@render trailing()}
        </div>
      {/if}
      {#if view}
        <ListingControls {view} class="@max-xl/toolbar:ms-auto">
          {#if fields && fieldState}
            <div
              bind:offsetWidth={widePickerWidth}
              class="shrink-0 @max-xl/toolbar:hidden"
            >
              <FieldPicker
                {fields}
                state={fieldState}
                bind:open={
                  () => openPicker === 'wide',
                  (open: boolean) => setPicker('wide', open)
                }
              />
            </div>
          {/if}
        </ListingControls>
      {/if}
    </div>
  {/if}

  {#if narrowed || (foldable && filtersOpen)}
    <div
      class="hidden basis-full flex-wrap items-center gap-2 @max-xl/toolbar:flex"
    >
      {#if foldable && filtersOpen}
        <div id={`${uid}-filters`} class="contents">
          {@render facetControls()}
          {@render counts?.()}
        </div>
      {/if}
      {#if narrowed}{@render clearButton()}{/if}
    </div>
  {/if}
</div>
