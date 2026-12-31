<!--
  One picture that was looked at, with its score on it. The server answers a
  picture only to a person who may see its camera, and it keeps the pictures of
  a print for a short time, so a picture that does not come is said in words.
-->
<script lang="ts">
  import { formatDate, formatDateTime } from '@prusa/connect-ui/i18n';
  import { Badge } from '@prusa/connect-ui/primitives';

  import { heldHost } from '../host';
  import { percent } from '../score';

  let {
    src,
    score,
    bad,
    camera,
    taken,
  }: {
    src: string;
    score: number;
    /** The score is high enough for an alert. */
    bad: boolean;
    camera: string;
    taken: string;
  } = $props();

  const t = heldHost().t;
  const time = $derived(formatDateTime(taken));

  /** The address that did not answer a picture. */
  let broken = $state<string | undefined>(undefined);
</script>

<figure class="flex min-w-0 flex-col gap-1">
  <div
    class="relative aspect-video overflow-hidden rounded-md border border-border bg-secondary"
  >
    {#if broken === src}
      <p
        class="absolute inset-0 grid place-items-center p-2 text-center text-xs text-muted-foreground"
      >
        {t('spaghetti.picture.gone')}
      </p>
    {:else}
      <img
        {src}
        alt={t('spaghetti.picture.alt', { camera, time })}
        loading="lazy"
        class="size-full object-contain"
        onerror={() => {
          broken = src;
        }}
      />
    {/if}
    <Badge
      variant={bad ? 'warning' : 'overlay'}
      class="absolute end-2 top-2 tabular-nums"
    >
      {percent(score)}
    </Badge>
  </div>
  <figcaption class="truncate text-xs text-muted-foreground">
    {camera} ·
    <time datetime={taken} title={time}>
      {formatDate(taken, { timeStyle: 'medium' })}
    </time>
  </figcaption>
</figure>
