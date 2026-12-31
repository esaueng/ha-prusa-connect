<!-- The alerts that are over, and how each one ended. -->
<script lang="ts">
  import { formatDateTime } from '@prusa/connect-ui/i18n';
  import { Badge } from '@prusa/connect-ui/primitives';

  import type { Alert } from '../api';
  import { heldHost } from '../host';
  import { percent } from '../score';

  let { alerts }: { alerts: readonly Alert[] } = $props();

  const t = heldHost().t;
</script>

<section class="flex flex-col gap-2">
  <h2 class="text-sm font-semibold">{t('spaghetti.earlier.title')}</h2>
  <ul class="flex flex-col divide-y divide-border">
    {#each alerts as alert (alert.id)}
      <li class="flex flex-wrap items-center gap-x-3 gap-y-1 py-2 text-sm">
        <span class="min-w-0 flex-1 truncate">
          {alert.job_name ?? alert.job}
        </span>
        <time class="text-muted-foreground" datetime={alert.raised}>
          {formatDateTime(alert.raised)}
        </time>
        <span class="text-muted-foreground tabular-nums">
          {percent(alert.score)}
        </span>
        <Badge variant="outline">
          {t(`spaghetti.earlier.${alert.end ?? 'print_ended'}`)}
        </Badge>
      </li>
    {/each}
  </ul>
</section>
