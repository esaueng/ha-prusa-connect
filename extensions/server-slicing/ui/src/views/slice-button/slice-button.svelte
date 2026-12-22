<!--
  The button that slices the plate without printing it, to look at the result
  first. It is the primary one until the plate as it is has been sliced; then
  it says so and rests, and Print after it takes over. The two never change
  places, so a second press cannot start a print.
-->
<script lang="ts">
  import { Check, Layers } from '@lucide/svelte';
  import { Button } from '@prusa/connect-ui/primitives';

  import type { Translate } from '../../api';
  import type { FlowStep } from '../../plate/plate-flow.svelte';

  let {
    step,
    sliced,
    canSlice,
    describedBy,
    t,
    onSlice,
  }: {
    /** What the slice is doing, or idle while none was asked for. */
    step: FlowStep;
    /** The plate as it is now has been sliced. */
    sliced: boolean;
    /** The plate can be sliced, whatever the printer is doing. */
    canSlice: boolean;
    /** The id of the sentence that says why the button is off. */
    describedBy?: string | undefined;
    t: Translate;
    onSlice: () => void;
  } = $props();

  const busy = $derived(step !== 'idle');
</script>

<Button
  size="field"
  class="flex-1"
  variant={sliced ? 'secondary' : 'default'}
  pending={busy}
  disabled={sliced || !canSlice}
  aria-describedby={sliced || canSlice || busy ? undefined : describedBy}
  data-part="slice-button"
  onclick={onSlice}
>
  {#if busy}
    {t(`slicer.plate.step.${step}`)}
  {:else if sliced}
    <Check aria-hidden="true" />{t('slicer.plate.sliced')}
  {:else}
    <Layers aria-hidden="true" />{t('slicer.plate.slice')}
  {/if}
</Button>
