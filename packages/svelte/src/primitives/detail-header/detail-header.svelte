<!--
  The caller fills the snippets and sets no geometry. The breakpoint where the
  acts take their own line is a container query, so the header answers the room
  it is in rather than the width of the window.

  It draws no trail. A detail screen reaches its parent by href or by putting
  its own listing back, and `PageTrail` already takes both.
-->
<script lang="ts">
  import ClippedName from '../clipped-name/clipped-name.svelte';
  import Skeleton from '../skeleton/skeleton.svelte';
  import type { DetailHeaderProps } from './types';

  let {
    title,
    media,
    titleAside,
    meta,
    actions,
    loading = false,
    class: className,
  }: DetailHeaderProps = $props();
</script>

<div
  data-slot="detail-header"
  class={['@container/detail-header w-full', className]}
>
  {#if loading}
    <div class="flex gap-4">
      <Skeleton class="size-14 shrink-0 @[40rem]/detail-header:size-32" />
      <div class="flex min-w-0 flex-1 flex-col gap-2">
        <Skeleton class="h-6 w-64" />
        <Skeleton class="h-4 w-48" />
        <Skeleton class="h-4 w-40" />
      </div>
    </div>
  {:else}
    <!-- The picture stands beside the name at every width. In a narrow header
         the facts and the acts take the whole width under both; in a wide one
         they stand beside the picture. -->
    <div class="parts" data-media={media ? '' : undefined}>
      {#if media}
        <div class="media">{@render media()}</div>
      {/if}
      <div
        class="title flex min-w-0 items-center gap-2 @[40rem]/detail-header:gap-3"
      >
        <h1 class="min-w-0 text-xl font-semibold">
          <ClippedName name={title} />
        </h1>
        {#if titleAside}{@render titleAside()}{/if}
      </div>
      {#if meta}<div class="meta flex min-w-0 flex-col gap-2">
          {@render meta()}
        </div>{/if}
      {#if actions}
        <div class="actions flex flex-wrap items-center gap-2">
          {@render actions()}
        </div>
      {/if}
    </div>
  {/if}
</div>

<style>
  .parts {
    display: grid;
    grid-template-columns: minmax(0, 1fr);
    grid-template-areas: 'title' 'meta' 'actions';
    align-items: center;
    column-gap: calc(var(--spacing) * 4);
    row-gap: calc(var(--spacing) * 3);
  }

  .parts[data-media] {
    grid-template-columns: auto minmax(0, 1fr);
    grid-template-areas: 'media title' 'meta meta' 'actions actions';
  }

  .media {
    grid-area: media;
  }

  .title {
    grid-area: title;
  }

  .meta {
    grid-area: meta;
  }

  .actions {
    grid-area: actions;
  }

  @container detail-header (width >= 40rem) {
    .parts {
      grid-template-columns: minmax(0, 1fr) auto;
      grid-template-areas: 'title actions' 'meta actions';
      grid-template-rows: auto 1fr;
      align-items: start;
      row-gap: calc(var(--spacing) * 2);
    }

    .parts[data-media] {
      grid-template-columns: auto minmax(0, 1fr) auto;
      grid-template-areas: 'media title actions' 'media meta actions';
    }

    .title {
      align-self: center;
    }

    .actions {
      justify-content: flex-end;
    }
  }
</style>
