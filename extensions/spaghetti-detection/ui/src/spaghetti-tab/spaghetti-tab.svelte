<!--
  The Spaghetti tab of a printer. The page keeps the tab while the person goes
  from one printer to the next, and each printer gets a panel of its own.
-->
<script lang="ts">
  import PrinterPanel from './printer-panel.svelte';

  let { deviceId }: { deviceId: string } = $props();
</script>

{#key deviceId}
  <PrinterPanel {deviceId} />
{/key}
