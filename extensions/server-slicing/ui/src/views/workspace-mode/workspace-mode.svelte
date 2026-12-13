<!--
  The switch at the start of the workspace's top bar: Prepare places the
  parts, Preview shows the G-code they were sliced into. Preview opens once
  the plate has a finished slice. A dot on it says the plate changed since.
-->
<script lang="ts">
  import { Layers, LayoutGrid } from '@lucide/svelte';
  import { ToggleGroup, ToggleGroupItem } from '@prusa/connect-ui/primitives';

  import type { Translate } from '../../api';
  import type { WorkspaceView } from './types';

  let {
    view,
    available,
    stale = false,
    t,
    onChange,
  }: {
    view: WorkspaceView;
    /** The plate has a finished slice to show. */
    available: boolean;
    /** The plate changed after its slice. */
    stale?: boolean;
    t: Translate;
    onChange: (view: WorkspaceView) => void;
  } = $props();

  const id = $props.id();
</script>

<ToggleGroup
  type="single"
  value={view}
  aria-label={t('slicer.preview.mode')}
  data-part="workspace-mode"
  onValueChange={(value: string) => {
    if (value === 'prepare' || value === 'preview') onChange(value);
  }}
>
  <ToggleGroupItem value="prepare">
    <LayoutGrid aria-hidden="true" /><span class="@max-4xl/plate:sr-only"
      >{t('slicer.preview.prepare')}</span
    >
  </ToggleGroupItem>
  <ToggleGroupItem
    value="preview"
    disabled={!available}
    aria-describedby={stale ? `${id}-stale` : undefined}
  >
    <Layers aria-hidden="true" /><span class="@max-4xl/plate:sr-only"
      >{t('slicer.preview.preview')}</span
    >
    {#if stale}
      <span class="size-1.5 rounded-xs bg-warning" aria-hidden="true"></span>
    {/if}
  </ToggleGroupItem>
</ToggleGroup>
<!-- Outside the button, so it describes it without being part of its name. -->
<span id="{id}-stale" hidden>{t('slicer.preview.stale')}</span>
