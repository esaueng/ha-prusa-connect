<!--
  The strip scrolls and fades its edges (`ScrollStrip`).

  The open tab is the caller's: the strip follows `active` and reports the
  press, so a screen is free to keep the open tab in the path.
-->
<script lang="ts">
  import Badge from '../badge/badge.svelte';
  import Skeleton from '../skeleton/skeleton.svelte';
  import TabsContent from '../tabs/tabs-content.svelte';
  import TabsList from '../tabs/tabs-list.svelte';
  import TabsTrigger from '../tabs/tabs-trigger.svelte';
  import Tabs from '../tabs/tabs.svelte';
  import ScrollStrip from './scroll-strip.svelte';
  import type { DetailTabsProps } from './types';

  let {
    tabs,
    active,
    onChange,
    fallback,
    segmented = false,
    class: className,
  }: DetailTabsProps = $props();
</script>

<Tabs
  bind:value={() => active, (next: string) => onChange(next)}
  activationMode={tabs.some((tab) => tab.loadsPage === true)
    ? 'manual'
    : 'automatic'}
  class={['w-full gap-6', className]}
>
  <div class="tab-strip" data-segmented={segmented || undefined}>
    <ScrollStrip {active} {tabs}>
      {@render tabList()}
    </ScrollStrip>
  </div>

  <!-- The primitive mounts a panel per tab and hides the closed ones, so the
       body is drawn only for the open tab: a closed panel would otherwise
       hold live telemetry or pulse a skeleton nobody is looking at. -->
  {#each tabs as tab (tab.id)}
    <TabsContent value={tab.id}>
      {#if tab.id === active}
        {#if tab.panel}
          {@render tab.panel()}
        {:else if fallback}
          {@render fallback()}
        {:else}
          <div class="flex flex-col gap-4">
            <Skeleton class="h-32 w-full" />
            <Skeleton class="h-4 w-2/3" />
            <Skeleton class="h-4 w-1/2" />
          </div>
        {/if}
      {/if}
    </TabsContent>
  {/each}
</Tabs>

{#snippet tabList()}
  <TabsList class="h-auto min-w-full gap-6">
    {#each tabs as tab (tab.id)}
      <TabsTrigger value={tab.id} class="min-h-11">
        {#if segmented && tab.icon}
          <tab.icon aria-hidden="true" />
        {/if}
        <span>{tab.label}</span>
        {#if tab.count !== undefined}
          <Badge variant="default" class="ms-1 tabular-nums">{tab.count}</Badge>
        {/if}
      </TabsTrigger>
    {/each}
  </TabsList>
{/snippet}

<style>
  .tab-strip {
    container: tab-strip / inline-size;
  }

  .tab-strip :global([data-slot='tabs-list']) {
    justify-content: flex-start;
  }

  /* In a narrow strip the words alone carry the tabs, so more of them stand on
     the first screen. */
  @container tab-strip (width < 36rem) {
    .tab-strip :global([data-slot='tabs-list']) {
      gap: calc(var(--spacing) * 5);
    }

    .tab-strip[data-segmented]
      :global([data-slot='tabs-trigger'] > svg:first-child) {
      display: none;
    }
  }

  @media (pointer: coarse) {
    .tab-strip :global([data-slot='tabs-trigger']) {
      min-block-size: var(--spacing-touch-target);
    }
  }
</style>
