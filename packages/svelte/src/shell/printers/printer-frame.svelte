<!--
  One printer as a picture, for a wall a reader watches rather than reads.

  A printer with a camera draws it through the one camera player, and the
  picture opens the large view. The printer's name, state and print sit on the
  picture, and the file and what is wrong stay under it.

  A printer with no camera draws its own artwork at the tile's ratio, on the
  same dark surface with the same strip. That is the design's answer and not a
  placeholder: an empty box on a wall of them says a camera is loading, which
  is a different and wrong thing.
-->
<script lang="ts">
  import { t } from '../../i18n';
  import {
    AspectRatio,
    Card,
    ClippedName,
    PrinterIcon,
  } from '../../primitives';
  import CameraPlayer from '../camera-player/camera-player.svelte';
  import { cardToneOf, jobFallbackOf } from './presentation';
  import PrintStrip from './print-strip.svelte';
  import type { PrinterFrameProps } from './types';

  let { row, camera, onOpenCamera }: PrinterFrameProps = $props();

  const titleId = $props.id();

  const loud = $derived(row.tier === 'critical' || row.tier === 'attention');
</script>

{#snippet name()}
  <!-- With no camera to open, the whole tile leads to the printer. -->
  <h2 class="contents">
    <a
      href={row.detailHref}
      id={titleId}
      class={[
        'pointer-events-auto underline-offset-4 outline-none hover:underline',
        camera === undefined
          ? 'after:absolute after:inset-0 focus-visible:after:ring-2 focus-visible:after:ring-ring focus-visible:after:ring-inset'
          : 'rounded-sm focus-visible:ring-2 focus-visible:ring-white',
      ]}
    >
      {row.name}
    </a>
  </h2>
{/snippet}

{#snippet strip()}
  <PrintStrip {row} {name} />
{/snippet}

<Card
  data-slot="printer-frame"
  role="region"
  aria-labelledby={titleId}
  tone={cardToneOf(row.tier)}
  density="flush"
  class="relative overflow-hidden"
>
  {#if camera === undefined}
    <AspectRatio ratio={16 / 9} class="bg-black">
      <div class="flex size-full items-center justify-center pb-10">
        <PrinterIcon model={row.artwork} reported={row.model} class="size-24" />
      </div>
    </AspectRatio>
    <div class="absolute inset-x-0 top-0 flex aspect-video items-end p-3">
      <div class="w-full">{@render strip()}</div>
    </div>
  {:else}
    <CameraPlayer
      feed={camera}
      variant="tile"
      flush
      name={row.name}
      alt={t('printers.camera.alt', { name: row.name })}
      onOpen={onOpenCamera}
      {strip}
    />
  {/if}

  <div class="flex flex-col gap-1 p-3">
    {#if row.jobName === undefined}
      <p class="text-xs text-muted-foreground">
        {jobFallbackOf(row) ?? t('printers.noJob')}
      </p>
    {:else}
      <ClippedName name={row.jobName} class="text-xs" />
    {/if}

    {#if loud && row.statusNote !== undefined}
      <p
        class={[
          'text-xs',
          row.tier === 'critical'
            ? 'text-destructive-text'
            : 'text-warning-text',
        ]}
      >
        {row.statusNote}
      </p>
    {/if}
  </div>
</Card>
