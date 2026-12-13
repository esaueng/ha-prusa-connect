<!--
  The Preview: the G-code of the plate's last slice on the plate's own bed,
  with the layer slider on the right, the move slider at the bottom and the
  legend over the view. While the G-code is read it says how far it is and
  can stop. When the plate has changed since the slice, a strip says so and
  offers to slice again.
-->
<script lang="ts">
  import { Layers, RefreshCw, Tag, TriangleAlert } from '@lucide/svelte';
  import { formatBytes } from '@prusa/connect-ui/i18n';
  import {
    Banner,
    Button,
    FaultAlert,
    Progress,
    Toggle,
  } from '@prusa/connect-ui/primitives';
  import type { Snippet } from 'svelte';

  import type { STLBed, Translate } from '../../api';
  import type { PreviewStore } from '../../preview/preview.svelte';
  import {
    type GhostMesh,
    type ObjectLabel,
    previewScene,
    type PreviewView,
  } from '../../preview/preview-scene';
  import { segmentCount } from '../../preview/toolpath';
  import { LayerSlider } from '../layer-slider';
  import { MoveSlider } from '../move-slider';
  import { PreviewLegend } from '../preview-legend';

  let {
    preview,
    bed,
    top,
    meshes = [],
    stale = false,
    reslicing = false,
    t,
    onReslice,
    overlay,
  }: {
    preview: PreviewStore;
    bed: STLBed | undefined;
    /** The view looks straight down at the bed. */
    top: boolean;
    /** The plate's parts, drawn faintly behind the toolpath. */
    meshes?: readonly GhostMesh[];
    /** The plate changed after this slice. */
    stale?: boolean;
    /** A new slice is being made. */
    reslicing?: boolean;
    t: Translate;
    onReslice: () => void;
    /** The workspace's own notices and faults, drawn over the view. */
    overlay?: Snippet;
  } = $props();

  let scene = $state.raw<PreviewView>();
  /** The names of the objects are drawn over the view. */
  let labelsShown = $state(true);
  let webglFailed = $state(false);

  const path = $derived(preview.path);
  const empty = $derived(
    preview.load === 'ready' && (!path || segmentCount(path) === 0),
  );
  const ready = $derived(preview.load === 'ready' && !empty);
  /**
   * The objects the G-code labels, each named at the middle of its outline.
   * A G-code with no labels has none, and the view names nothing.
   */
  const labels = $derived.by((): ObjectLabel[] =>
    (preview.job?.result?.objects ?? []).flatMap((object) => {
      const points = object.polygon ?? [];
      if (points.length === 0) return [];
      let x = 0;
      let y = 0;
      for (const point of points) {
        x += point.x;
        y += point.y;
      }
      return [
        {
          id: object.id,
          name: object.name || String(object.id),
          x: x / points.length,
          y: y / points.length,
        },
      ];
    }),
  );
  const scrubbing = $derived(preview.moves < preview.movesInTop);
  const progress = $derived(
    preview.size ? Math.min(100, (preview.read / preview.size) * 100) : null,
  );

  const attach = (canvas: HTMLCanvasElement): (() => void) | undefined => {
    try {
      const made = previewScene(canvas);
      scene = made;
      return () => {
        made.dispose();
        scene = undefined;
      };
    } catch {
      webglFailed = true;
      return undefined;
    }
  };

  $effect(() => {
    if (bed) scene?.bed(bed);
    scene?.view(top);
  });

  $effect(() => {
    scene?.toolpath(path);
  });

  $effect(() => {
    scene?.colours(preview.scheme, preview.values, preview.range);
  });

  $effect(() => {
    scene?.visible({
      first: preview.first,
      topStart: preview.topStart,
      last: preview.last,
      hidden: preview.hidden,
      travel: preview.travel,
      retractions: preview.retractions,
      seams: preview.seams,
      highlight: preview.top < preview.layers - 1 || scrubbing,
    });
  });

  $effect(() => {
    const at = scrubbing ? preview.tool : undefined;
    scene?.tool(at ? { x: at.x, y: at.y, z: at.z } : undefined);
  });

  $effect(() => {
    scene?.model(meshes, preview.model);
  });

  $effect(() => {
    scene?.labels(ready && labelsShown ? labels : []);
  });
</script>

<div
  class="flex size-full min-h-0 min-w-0 flex-col bg-background"
  data-part="slice-preview"
>
  {#if stale}
    <Banner icon={TriangleAlert}>
      {t('slicer.preview.staleNote')}
      {#snippet actions()}
        <Button
          variant="secondary"
          size="sm"
          disabled={reslicing}
          onclick={onReslice}
          ><RefreshCw aria-hidden="true" />{t('slicer.preview.reslice')}</Button
        >
      {/snippet}
    </Banner>
  {/if}

  <div
    class="relative min-h-0 min-w-0 flex-1 overflow-hidden bg-muted/50"
    role="region"
    aria-label={t('slicer.preview.region')}
  >
    <canvas
      class="absolute inset-0 size-full touch-none"
      aria-label={t('slicer.preview.view')}
      {@attach attach}
    ></canvas>

    {#if webglFailed || preview.load !== 'ready' || empty}
      <div class="absolute inset-0 grid place-items-center p-4">
        <div
          class="grid w-72 max-w-full justify-items-center gap-3 border border-border bg-card p-4 text-center text-sm"
          aria-live="polite"
          data-part="preview-state"
        >
          <Layers class="size-5 text-muted-foreground" aria-hidden="true" />
          {#if webglFailed}
            <p>{t('slicer.preview.noWebGL')}</p>
          {:else if preview.load === 'loading'}
            <p>{t('slicer.preview.reading')}</p>
            <Progress
              class="w-full"
              value={progress}
              max={100}
              aria-label={t('slicer.preview.reading')}
            />
            {#if preview.size}
              <p class="font-mono text-xs text-muted-foreground">
                {t('slicer.preview.readOf', {
                  read: formatBytes(preview.read),
                  size: formatBytes(preview.size),
                })}
              </p>
            {/if}
            <Button
              variant="secondary"
              size="sm"
              onclick={() => {
                preview.cancel();
              }}>{t('slicer.preview.cancel')}</Button
            >
          {:else if preview.load === 'failed'}
            <FaultAlert fault={preview.fault} />
            <Button
              variant="secondary"
              size="sm"
              onclick={() => void preview.retry()}
              >{t('slicer.preview.retry')}</Button
            >
          {:else if preview.load === 'canceled'}
            <p>{t('slicer.preview.canceled')}</p>
            <Button
              variant="secondary"
              size="sm"
              onclick={() => void preview.retry()}
              >{t('slicer.preview.readAgain')}</Button
            >
          {:else if empty}
            <p>{t('slicer.preview.empty')}</p>
          {:else}
            <p>{t('slicer.preview.none')}</p>
          {/if}
        </div>
      </div>
    {/if}

    {#if ready}
      <div
        class="absolute start-3 top-3 bottom-3 flex flex-col items-start gap-2"
      >
        <PreviewLegend {preview} {t} />
        {#if labels.length > 0}
          <Toggle
            size="sm"
            pressed={labelsShown}
            onPressedChange={(pressed: boolean) => {
              labelsShown = pressed;
            }}
            aria-label={t('slicer.preview.objects')}
            data-part="object-labels-toggle"
            ><Tag aria-hidden="true" />{t('slicer.preview.objects')}</Toggle
          >
        {/if}
      </div>
      <div class="absolute end-1 top-3 bottom-3">
        <LayerSlider
          count={preview.layers}
          bottom={preview.bottom}
          top={preview.top}
          zOf={(layer: number) => preview.zOf(layer)}
          {t}
          onChange={(bottom: number, top: number) => {
            // The top moves first when the range rises, so neither handle
            // passes the other on the way.
            if (top >= preview.top) {
              preview.top = top;
              preview.bottom = bottom;
            } else {
              preview.bottom = bottom;
              preview.top = top;
            }
          }}
        />
      </div>
    {/if}

    {@render overlay?.()}
  </div>

  {#if ready}
    <MoveSlider
      count={preview.movesInTop}
      value={preview.moves}
      tool={preview.tool}
      {t}
      onChange={(moves: number) => {
        preview.moves = moves;
      }}
    />
  {/if}
</div>
