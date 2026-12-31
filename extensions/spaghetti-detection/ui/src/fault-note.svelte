<!--
  What the server refused, by its code. The line of this module's catalogue is
  the heading and the server's English detail is under it (frontend-i18n.md
  rule 5). It draws nothing when nothing was refused.
-->
<script lang="ts">
  import { FaultAlert } from '@prusa/connect-ui/primitives';

  import { faultText } from './faults';
  import { heldHost } from './host';

  let { fault }: { fault: unknown } = $props();

  const t = heldHost().t;
  const shown = $derived(fault === undefined ? undefined : faultText(fault, t));
</script>

<FaultAlert fault={shown} />
