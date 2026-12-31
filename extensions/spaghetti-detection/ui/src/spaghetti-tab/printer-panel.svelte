<!--
  One printer: the alert that stands, what the detection does now with the
  scores behind it, the switches, and the alerts before.
-->
<script lang="ts">
  import { STATE_PATH, textAt } from '@prusa/connect-ui/domain';
  import {
    Card,
    CardContent,
    ListingSkeleton,
  } from '@prusa/connect-ui/primitives';
  import { onDestroy, untrack } from 'svelte';

  import { serviceOn, type Choices } from '../api';
  import FaultNote from '../fault-note.svelte';
  import { heldHost } from '../host';
  import { PrinterStore } from '../stores';
  import EarlierAlerts from './earlier-alerts.svelte';
  import PrinterChoices from './printer-choices.svelte';
  import Scores from './scores.svelte';
  import StandingAlert from './standing-alert.svelte';
  import { watchingOf } from './watching';
  import WatchingNote from './watching-note.svelte';

  let { deviceId }: { deviceId: string } = $props();

  const host = heldHost();
  const t = host.t;

  // The tab draws a new panel for another printer, so the first id stays.
  const ended = new AbortController();
  const store = new PrinterStore(
    serviceOn(host),
    untrack(() => deviceId),
    AbortSignal.any([ended.signal, host.signal]),
  );
  onDestroy(() => {
    ended.abort();
  });

  const device = $derived(host.fleet.device(deviceId));
  const state = $derived(
    device === undefined ? undefined : textAt(device, STATE_PATH),
  );
  const view = $derived(store.view);
  const standing = $derived(view?.alerts.find(({ end }) => end === undefined));
  const earlier = $derived(
    view?.alerts.filter(({ end }) => end !== undefined) ?? [],
  );
</script>

<div class="@container/spaghetti flex flex-col gap-section-gap">
  <FaultNote fault={store.refused ?? store.fault} />
  {#if view === undefined}
    {#if store.fault === undefined}
      <ListingSkeleton label={t('spaghetti.reading')} rows={3} />
    {/if}
  {:else}
    {#if standing}
      <StandingAlert
        {deviceId}
        alert={standing}
        threshold={view.threshold}
        mayDismiss={view.may_change}
        pending={store.changing}
        ondismiss={() => void store.dismiss(standing.id)}
      />
    {/if}
    <Card radius="md">
      <CardContent>
        <div class="flex flex-col gap-4">
          <WatchingNote
            {deviceId}
            watching={watchingOf(view, state, store.readAt)}
            name={view.job_name ?? ''}
          />
          {#if view.readings.length > 0}
            <Scores
              {deviceId}
              readings={view.readings}
              threshold={view.threshold}
              withPictures={standing === undefined}
            />
          {/if}
        </div>
      </CardContent>
    </Card>
    <PrinterChoices
      {view}
      mayAdminister={device?.actions?.includes('administer') ?? false}
      stillPauses={store.stillPauses}
      disabled={store.changing}
      onchoose={(changed: Partial<Choices>) => void store.choose(changed)}
      onpause={(on: boolean) => void store.letPause(on)}
    />
    {#if earlier.length > 0}
      <EarlierAlerts alerts={earlier} />
    {/if}
  {/if}
</div>
