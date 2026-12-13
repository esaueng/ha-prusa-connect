<!--
  The Measure tool's panel at the edge of the 3D view: the two picks, each a
  corner, a place on an edge or a face, and what lies between them: the
  distance, and the angle and the distance of planes, edges and points where
  they apply. A press near a corner or an edge snaps to it.
-->
<script lang="ts">
  import { formatNumber } from '@prusa/connect-ui/i18n';
  import { Button } from '@prusa/connect-ui/primitives';

  import type { Translate } from '../../api';
  import type { Measure } from '../../plate/measure.svelte';
  import type { Measurement } from '../../plate/measurements';
  import type { Plate } from '../../plate/plate.svelte';

  let {
    plate,
    measure,
    t,
  }: {
    /** The picks belong to the plate as it stands now. */
    plate: Plate;
    measure: Measure;
    t: Translate;
  } = $props();

  const picks = $derived(measure.picksAt(plate.revision));
  const results = $derived(measure.resultsAt(plate.revision));

  const valueOf = (result: Measurement): string =>
    formatNumber(result.value, {
      style: 'unit',
      unit: result.unit === 'mm' ? 'millimeter' : 'degree',
      unitDisplay: result.unit === 'mm' ? 'short' : 'narrow',
      maximumFractionDigits: 2,
    });

  const placeOf = (point: readonly number[]): string =>
    point
      .map((value) => formatNumber(value, { maximumFractionDigits: 2 }))
      .join(' · ');
</script>

<section
  class="grid w-72 max-w-full gap-3 border border-border bg-card p-3 text-sm"
  aria-label={t('slicer.measure.title')}
  data-part="measure-panel"
>
  <p class="font-medium text-foreground">{t('slicer.measure.title')}</p>

  {#if picks.length === 0}
    <p class="text-xs text-muted-foreground">{t('slicer.measure.hint')}</p>
  {:else}
    <ol class="grid gap-1" aria-label={t('slicer.measure.picks')}>
      {#each picks as pick, at (at)}
        <li class="grid gap-0.5" data-part="measure-pick" data-kind={pick.kind}>
          <span class="text-foreground"
            >{t(`slicer.measure.kind.${pick.kind}`, { number: at + 1 })}</span
          >
          <span class="font-mono text-xs text-muted-foreground"
            >{placeOf(pick.point)}</span
          >
        </li>
      {/each}
    </ol>
    {#if picks.length === 1}
      <p class="text-xs text-muted-foreground">{t('slicer.measure.second')}</p>
    {/if}
  {/if}

  {#if results.length > 0}
    <dl class="grid gap-1" aria-live="polite">
      {#each results as result (result.kind)}
        <div class="flex items-baseline justify-between gap-3">
          <dt class="text-muted-foreground">
            {t(`slicer.measure.result.${result.kind}`)}
          </dt>
          <dd
            class="font-mono text-foreground"
            data-part="measure-{result.kind}"
          >
            {valueOf(result)}
          </dd>
        </div>
      {/each}
    </dl>
  {/if}

  <Button
    variant="secondary"
    size="sm"
    disabled={picks.length === 0}
    onclick={() => {
      measure.clear();
    }}>{t('slicer.measure.clear')}</Button
  >
</section>
