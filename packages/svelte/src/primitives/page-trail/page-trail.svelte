<!--
  Where a page sits, and the way back out of it. One control, one place, on
  every screen that is not a destination of its own.

  The trail is the page's first element, above the heading, and never in the
  shell's top bar. The narrow tier has no top bar, so a trail placed there
  would disappear where a person most needs the way back.

  It keeps the breadcrumb's own landmark name. A file browser's folder trail
  answers a different question, where the reader is inside a drive, and names
  itself. A printer's Files tab draws both, and two landmarks with one name
  are indistinguishable (axe `landmark-unique`).

  A listing takes no trail. Printers, Jobs, Storage, Labels and
  Settings are top-level destinations, the rail already marks which one is
  current, and a one-crumb trail above a heading that says the same word is
  furniture.

  The heading under the trail names the page, so the trail is small and quiet.
  On a phone it is the way back alone: the page's own crumb stays for a screen
  reader, and an arrow stands before the parent.
-->
<script lang="ts">
  import ChevronLeftIcon from '@lucide/svelte/icons/chevron-left';

  import BreadcrumbItem from '../breadcrumb/breadcrumb-item.svelte';
  import BreadcrumbLink from '../breadcrumb/breadcrumb-link.svelte';
  import BreadcrumbList from '../breadcrumb/breadcrumb-list.svelte';
  import BreadcrumbPage from '../breadcrumb/breadcrumb-page.svelte';
  import BreadcrumbSeparator from '../breadcrumb/breadcrumb-separator.svelte';
  import Breadcrumb from '../breadcrumb/breadcrumb.svelte';
  import type { PageTrailProps } from './types';

  let { trail, page, sansPage = false }: PageTrailProps = $props();
</script>

<Breadcrumb data-page-trail>
  <BreadcrumbList>
    {#each trail as crumb (crumb.href ?? crumb.label)}
      <BreadcrumbItem>
        <ChevronLeftIcon aria-hidden="true" class="trail-back" />
        {#if crumb.onSelect}
          <BreadcrumbLink>
            {#snippet child({ props })}
              <button type="button" {...props} onclick={crumb.onSelect}>
                {crumb.label}
              </button>
            {/snippet}
          </BreadcrumbLink>
        {:else}
          <BreadcrumbLink href={crumb.href}>{crumb.label}</BreadcrumbLink>
        {/if}
      </BreadcrumbItem>
      <!-- The separator is its own `<li>`, a sibling of the crumbs rather
           than a child of one. -->
      <BreadcrumbSeparator />
    {/each}
    <BreadcrumbItem>
      <BreadcrumbPage class={sansPage ? 'font-sans' : undefined}
        >{page}</BreadcrumbPage
      >
    </BreadcrumbItem>
  </BreadcrumbList>
</Breadcrumb>

<style>
  :global([data-page-trail]) :global([data-slot='breadcrumb-list']) {
    font-size: var(--text-sm);
    line-height: var(--text-sm--line-height);
  }

  :global([data-page-trail]) :global([data-slot='breadcrumb-page']) {
    font-weight: var(--font-weight-normal);
    color: var(--color-muted-foreground);
  }

  :global([data-page-trail]) :global(.trail-back) {
    display: none;
  }

  @container app-shell (width < 36rem) {
    :global([data-page-trail]) :global([data-slot='breadcrumb-list']) {
      flex-wrap: nowrap;
      align-items: center;
    }

    :global([data-page-trail]) :global([data-slot='breadcrumb-link']) {
      display: inline-flex;
      align-items: center;
      min-block-size: var(--spacing-touch-target);
      margin-block: calc(var(--spacing) * -3);
    }

    /* Only the arrow of the nearest parent is drawn. */
    :global([data-page-trail])
      :global([data-slot='breadcrumb-item']:nth-last-child(3) .trail-back) {
      display: block;
      flex-shrink: 0;
      inline-size: calc(var(--spacing) * 5);
      block-size: calc(var(--spacing) * 5);
      margin-inline: calc(var(--spacing) * -1) calc(var(--spacing) * -1.5);
    }

    :global([data-page-trail]) :global([data-slot='breadcrumb-separator']) {
      display: none;
    }

    :global([data-page-trail]) :global([data-slot='breadcrumb-page']) {
      position: absolute;
      inline-size: 1px;
      block-size: 1px;
      overflow: hidden;
      clip-path: inset(50%);
      white-space: nowrap;
    }

    :global([data-page-trail])
      :global([data-slot='breadcrumb-item']:nth-last-child(n + 4)) {
      display: none;
    }
  }
</style>
