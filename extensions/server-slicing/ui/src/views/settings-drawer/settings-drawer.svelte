<!--
  The settings drawer at the right of the plate. It holds the presets, then
  PrusaSlicer's three modes: Simple draws the five settings a print is mostly
  chosen by, Advanced the settings of PrusaSlicer's Advanced mode as its Print
  and Filament tabs group them, and Expert every setting a job may change. A
  search lists the matching settings of either preset in any mode. On a
  `narrow` plate it draws Simple alone and says the others need a wider
  screen. Escape closes it; opened from its toggle, it takes the focus.
-->
<script lang="ts">
  import { X } from '@lucide/svelte';
  import {
    Button,
    ListingSearch,
    ToggleGroup,
    ToggleGroupItem,
  } from '@prusa/connect-ui/primitives';
  import { onMount, type Snippet } from 'svelte';

  import type { Translate } from '../../api';
  import type { Values } from '../../plate/presets';
  import { type DrawerMode, MODES } from '../../settings/visible';
  import { SettingPages } from '../setting-pages';

  let {
    id,
    mode,
    values,
    modified,
    extruders,
    narrow = false,
    focus = false,
    t,
    presets,
    simple,
    onMode,
    onChange,
    onResetAll,
    onClose,
  }: {
    /** The id the toolbar's button names in aria-controls. */
    id: string;
    mode: DrawerMode;
    /** What the job slices with, after every change. */
    values: Values;
    /** The settings whose value differs from the presets'. */
    modified: ReadonlySet<string>;
    extruders: number;
    /** The plate is as narrow as a phone's, too narrow for the long lists. */
    narrow?: boolean;
    /** Takes the focus when it opens, as it does when a person opens it. */
    focus?: boolean;
    t: Translate;
    /** The preset pickers. */
    presets: Snippet;
    /** The five settings of the Simple mode. */
    simple: Snippet;
    onMode: (mode: DrawerMode) => void;
    onChange: (key: string, value: string | undefined) => void;
    onResetAll: () => void;
    onClose: () => void;
  } = $props();

  let query = $state('');
  let heading = $state<HTMLElement>();
  const shown = $derived<DrawerMode>(narrow ? 'simple' : mode);

  onMount(() => {
    if (focus) heading?.focus();
  });

  /**
   * Escape closes the drawer, except in a field, where it belongs to the
   * field: the search empties itself with it.
   */
  const escapeCloses = (drawer: HTMLElement): (() => void) => {
    const keyed = (event: KeyboardEvent): void => {
      if (event.key !== 'Escape' || event.defaultPrevented) return;
      if (
        event.target instanceof HTMLElement &&
        event.target.closest('input, textarea, select') !== null
      )
        return;
      // The plate reads Escape too, to leave a tool; this one is the drawer's.
      event.preventDefault();
      onClose();
    };
    drawer.addEventListener('keydown', keyed);
    return () => {
      drawer.removeEventListener('keydown', keyed);
    };
  };
</script>

<aside
  {id}
  class="drawer absolute inset-y-0 end-0 z-10 grid min-h-0 w-116 max-w-full shrink-0 border-s border-border bg-card @4xl/plate:static"
  aria-label={t('slicer.settings.title')}
  data-part="settings-drawer"
  data-mode={shown}
  {@attach escapeCloses}
>
  <header class="flex items-center gap-2 border-b border-border px-3 py-2">
    <h2
      bind:this={heading}
      class="min-w-0 flex-1 truncate text-sm font-semibold"
      tabindex="-1"
    >
      {t('slicer.settings.title')}
    </h2>
    <Button
      variant="ghost"
      size="icon-sm"
      label={t('slicer.settings.close')}
      onclick={onClose}><X /></Button
    >
  </header>

  <div class="grid content-start gap-4 overflow-y-auto p-3">
    {@render presets()}

    {#if narrow}
      <p class="text-xs text-muted-foreground" data-part="settings-wide-only">
        {t('slicer.settings.wideOnly')}
      </p>
    {:else}
      <ToggleGroup
        type="single"
        variant="outline"
        aria-label={t('slicer.settings.mode')}
        value={mode}
        onValueChange={(value: string) => {
          const next = MODES.find((one) => one === value);
          if (next) onMode(next);
        }}
      >
        {#each MODES as one (one)}
          <ToggleGroupItem value={one} class="flex-1 text-xs" data-part="mode"
            >{t(`slicer.settings.modes.${one}`)}</ToggleGroupItem
          >
        {/each}
      </ToggleGroup>
    {/if}

    {#if shown !== 'simple'}
      <ListingSearch
        value={query}
        onValue={(value: string) => {
          query = value;
        }}
        label={t('slicer.settings.search')}
        placeholder={t('slicer.settings.searchPlaceholder')}
      />
    {/if}

    {#if shown === 'simple'}
      {@render simple()}
    {:else}
      <SettingPages
        mode={shown}
        {query}
        {values}
        {modified}
        {extruders}
        {t}
        {onChange}
      />
    {/if}
  </div>

  <footer
    class="flex items-center justify-between gap-3 border-t border-border px-3 py-2"
  >
    <p class="text-xs text-muted-foreground" aria-live="polite">
      {t('slicer.settings.changed', { count: modified.size })}
    </p>
    <Button variant="link" disabled={modified.size === 0} onclick={onResetAll}
      >{t('slicer.settings.resetAll')}</Button
    >
  </footer>
</aside>

<style>
  .drawer {
    grid-template-rows: auto minmax(0, 1fr) auto;
  }
</style>
