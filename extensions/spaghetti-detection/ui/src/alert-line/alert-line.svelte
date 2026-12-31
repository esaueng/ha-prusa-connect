<!--
  The line on a printer's card while an alert stands. A printer without one
  draws nothing, and the card is as high as without this module.
-->
<script lang="ts">
  import { ABOVE_ROW_LINK } from '@prusa/connect-ui/primitives';
  import { onMount } from 'svelte';

  import { heldHost } from '../host';
  import { tabHref } from '../links';
  import { heldAlerts } from '../stores';

  let { deviceId }: { deviceId: string } = $props();

  const host = heldHost();
  const t = host.t;
  const alerts = heldAlerts();
  const alert = $derived(alerts.of(deviceId));

  onMount(() => alerts.watch());
</script>

{#if alert}
  <a
    class={[
      ABOVE_ROW_LINK,
      'block text-warning-text underline underline-offset-2 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring',
    ]}
    href={tabHref(host, deviceId)}
    >{t(
      alert.pause === 'paused'
        ? 'spaghetti.line.paused'
        : 'spaghetti.line.alert',
    )}</a
  >
{/if}
