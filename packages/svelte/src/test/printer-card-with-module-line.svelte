<!-- PrinterCard as the printers page draws it, with the lines of the modules
     in a registry. -->
<script lang="ts">
  import PrinterCard from '../shell/printers/printer-card.svelte';
  import type { PrinterCardProps } from '../shell/printers/types';
  import { SlotOutlet, type SlotRegistry } from '../slots';

  let {
    row,
    shows,
    registry,
  }: Pick<PrinterCardProps, 'row' | 'shows'> & {
    registry: SlotRegistry;
  } = $props();
</script>

{#snippet line(deviceId: string)}
  <SlotOutlet screen="printers" name="device-card" {deviceId} {registry} />
{/snippet}

<PrinterCard {row} {shows} {line} />
