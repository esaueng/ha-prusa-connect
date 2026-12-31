<!-- The scores of the running print, and the last pictures behind them. -->
<script lang="ts">
  import { LineChart } from '@prusa/connect-ui/primitives';

  import { readingPictureUrl, type Reading } from '../api';
  import { heldHost } from '../host';
  import ScoredPicture from './scored-picture.svelte';

  let {
    deviceId,
    readings,
    threshold,
    withPictures,
  }: {
    deviceId: string;
    /** Oldest first. */
    readings: readonly Reading[];
    threshold: number;
    /** An alert on the same page shows the last pictures already. */
    withPictures: boolean;
  } = $props();

  const host = heldHost();
  const t = host.t;

  const SHOWN = 3;
  const PERCENT = 100;

  /** One line per camera, so that two cameras do not make one zigzag. */
  const series = $derived(
    [...new Set(readings.map(({ camera }) => camera))].map((camera) => ({
      id: camera,
      label: camera,
      points: readings
        .filter((reading) => reading.camera === camera)
        .map(({ taken, score }) => ({
          at: Date.parse(taken),
          value: Math.round(score * PERCENT),
        })),
    })),
  );
  const pictures = $derived(
    readings
      .filter(({ picture }) => picture)
      .slice(-SHOWN)
      .reverse(),
  );
</script>

<div class="flex flex-col gap-4">
  <LineChart
    label={t('spaghetti.scores.chart')}
    unit="%"
    zeroBaseline
    {series}
    threshold={{
      value: Math.round(threshold * PERCENT),
      label: t('spaghetti.scores.threshold'),
    }}
  />
  {#if withPictures && pictures.length > 0}
    <div class="flex flex-col gap-2">
      <h3 class="text-sm font-semibold">{t('spaghetti.scores.pictures')}</h3>
      <div
        class="grid grid-cols-2 gap-3 @2xl/spaghetti:grid-cols-3"
        data-part="pictures"
      >
        {#each pictures as reading (reading.id)}
          <ScoredPicture
            src={readingPictureUrl(host, deviceId, reading.id)}
            score={reading.score}
            bad={reading.score >= threshold}
            camera={reading.camera}
            taken={reading.taken}
          />
        {/each}
      </div>
    </div>
  {/if}
</div>
