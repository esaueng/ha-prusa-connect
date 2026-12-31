<!--
  The alert that stands: what the pictures looked like, whether the print was
  paused, and the button for a person who looked and found the print fine.
-->
<script lang="ts">
  import TriangleAlert from '@lucide/svelte/icons/triangle-alert';
  import { formatDateTime } from '@prusa/connect-ui/i18n';
  import {
    Alert,
    AlertDescription,
    AlertTitle,
    Button,
  } from '@prusa/connect-ui/primitives';

  import { alertPictureUrl, type Alert as Raised } from '../api';
  import { heldHost } from '../host';
  import ScoredPicture from './scored-picture.svelte';

  let {
    deviceId,
    alert,
    threshold,
    mayDismiss,
    pending,
    ondismiss,
  }: {
    deviceId: string;
    alert: Raised;
    threshold: number;
    mayDismiss: boolean;
    pending: boolean;
    ondismiss: () => void;
  } = $props();

  const host = heldHost();
  const t = host.t;
</script>

<Alert variant="warning">
  <TriangleAlert aria-hidden="true" />
  <AlertTitle>{t('spaghetti.alert.title')}</AlertTitle>
  <AlertDescription>
    <div class="flex flex-col gap-3">
      <p>
        {t('spaghetti.alert.when', {
          name: alert.job_name ?? alert.job,
          time: formatDateTime(alert.raised),
        })}
        {#if alert.pause === 'paused'}
          {t('spaghetti.alert.paused')}
        {:else if alert.pause === 'failed'}
          {t('spaghetti.alert.pauseFailed')}
        {:else}
          {t('spaghetti.alert.goesOn')}
        {/if}
      </p>
      <div class="grid grid-cols-2 gap-3 @2xl/spaghetti:grid-cols-3">
        {#each alert.pictures as picture, number (number)}
          <ScoredPicture
            src={alertPictureUrl(host, deviceId, alert.id, number)}
            score={picture.score}
            bad={picture.score >= threshold}
            camera={picture.camera}
            taken={picture.taken}
          />
        {/each}
      </div>
      {#if mayDismiss}
        <div class="flex flex-wrap items-center gap-3">
          <Button variant="secondary" {pending} onclick={ondismiss}>
            {t('spaghetti.alert.fine')}
          </Button>
          <span class="text-xs text-muted-foreground">
            {t(
              alert.pause === 'paused'
                ? 'spaghetti.alert.fineHintPaused'
                : 'spaghetti.alert.fineHint',
            )}
          </span>
        </div>
      {/if}
    </div>
  </AlertDescription>
</Alert>
