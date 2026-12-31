<!-- A device-card line of a module that has nothing to say about a printer. -->
<script lang="ts">
  let { deviceId }: { deviceId: string } = $props();
</script>

{#if deviceId === 'spoken-of'}
  <span>{deviceId}</span>
{/if}
