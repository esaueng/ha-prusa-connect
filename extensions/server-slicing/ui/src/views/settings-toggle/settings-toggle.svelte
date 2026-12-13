<!--
  The toolbar's button that opens and closes the settings drawer. It names
  what the plate is sliced with: the layer height, the material and the
  infill. It reads what the presets need when it is drawn, so the workspace
  draws it again for each printer and preset.
-->
<script lang="ts">
  import { SlidersHorizontal } from '@lucide/svelte';
  import { Button } from '@prusa/connect-ui/primitives';
  import { onMount } from 'svelte';

  import type { Translate } from '../../api';

  let {
    open,
    controls,
    summary,
    t,
    onToggle,
    onLoad,
  }: {
    open: boolean;
    /** The id of the drawer. */
    controls: string;
    /** What the plate is sliced with, in a few words. */
    summary: string;
    t: Translate;
    onToggle: () => void;
    /** Reads what the presets need. */
    onLoad?: ((signal: AbortSignal) => void) | undefined;
  } = $props();

  onMount(() => {
    const controller = new AbortController();
    onLoad?.(controller.signal);
    return () => {
      controller.abort();
    };
  });
</script>

<Button
  variant="ghost"
  size="md"
  class="min-w-0"
  aria-expanded={open}
  aria-controls={controls}
  data-part="settings-toggle"
  onclick={onToggle}
>
  <SlidersHorizontal aria-hidden="true" />
  <span class="sr-only">{t('slicer.plate.settings')}</span>
  <span class="truncate font-mono text-xs text-foreground @max-2xl/plate:hidden"
    >{summary}</span
  >
</Button>
