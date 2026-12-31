<!--
  The model this module looks with: where it is from, under which license, and
  the button that puts it on the server. The license is on the screen before
  anybody presses that button, because it is not the license of this module.
-->
<script lang="ts">
  import { formatBytes } from '@prusa/connect-ui/i18n';
  import {
    Button,
    ConfirmDialog,
    FaultAlert,
    ListingSkeleton,
    Progress,
    SettingsPane,
    SettingsRow,
  } from '@prusa/connect-ui/primitives';
  import { onDestroy } from 'svelte';

  import { serviceOn } from '../api';
  import FaultNote from '../fault-note.svelte';
  import { heldHost } from '../host';
  import { DetectorStore } from '../stores';

  const host = heldHost();
  const t = host.t;

  const ended = new AbortController();
  const store = new DetectorStore(
    serviceOn(host),
    AbortSignal.any([ended.signal, host.signal]),
  );
  onDestroy(() => {
    ended.abort();
  });

  const detector = $derived(store.detector);
</script>

{#snippet actions()}
  {#if detector?.phase === 'ready'}
    <ConfirmDialog
      title={t('spaghetti.model.removeTitle')}
      description={t('spaghetti.model.removeDetail')}
      confirmLabel={t('spaghetti.model.remove')}
      onConfirm={() => void store.remove()}
    >
      {#snippet trigger({ props })}
        <Button {...props} variant="destructive" pending={store.changing}>
          {t('spaghetti.model.remove')}
        </Button>
      {/snippet}
    </ConfirmDialog>
  {:else if detector}
    <Button
      pending={store.changing || detector.phase === 'downloading'}
      onclick={() => void store.download()}
    >
      {t('spaghetti.model.download', { size: formatBytes(detector.total) })}
    </Button>
  {/if}
{/snippet}

<SettingsPane
  title={t('spaghetti.model.title')}
  description={t('spaghetti.model.description')}
  edged
  actions={store.mayConfigure && detector ? actions : undefined}
>
  <div
    class="flex max-w-3xl flex-col gap-section-gap p-panel-padding-mobile @lg/pane:p-panel-padding"
  >
    {#if detector}
      <div class="flex flex-col gap-form-note">
        <SettingsRow label={t('spaghetti.model.state')}>
          {#snippet control()}
            <span data-part="phase">
              {t(`spaghetti.model.phase.${detector.phase}`)}
            </span>
          {/snippet}
        </SettingsRow>
        <SettingsRow label={t('spaghetti.model.name')}>
          {#snippet control()}
            <a
              class="underline underline-offset-2"
              href={detector.home}
              target="_blank"
              rel="noreferrer">{detector.name} {detector.version}</a
            >
          {/snippet}
        </SettingsRow>
        <SettingsRow label={t('spaghetti.model.author')}>
          {#snippet control()}© {detector.author}{/snippet}
        </SettingsRow>
        <SettingsRow label={t('spaghetti.model.license')}>
          {#snippet control()}
            <a
              class="underline underline-offset-2"
              href={detector.terms}
              target="_blank"
              rel="noreferrer">{detector.license}</a
            >
          {/snippet}
        </SettingsRow>
      </div>
      {#if detector.phase === 'downloading'}
        <Progress
          value={detector.done}
          max={detector.total}
          aria-label={t('spaghetti.model.phase.downloading')}
        />
      {:else if detector.phase === 'missing'}
        <p class="text-sm text-muted-foreground">
          {t('spaghetti.model.licenseNote')}
        </p>
        {#if !store.mayConfigure}
          <p class="text-sm text-muted-foreground">
            {t('spaghetti.model.viewer')}
          </p>
        {/if}
      {/if}
      {#if detector.failed}
        <FaultAlert
          fault={{
            code: undefined,
            title: t(`spaghetti.model.failed.${detector.failed}`),
            detail: undefined,
          }}
        />
      {/if}
    {:else if store.fault === undefined}
      <ListingSkeleton label={t('spaghetti.model.reading')} rows={3} />
    {/if}
    <FaultNote fault={store.refused ?? store.fault} />
  </div>
</SettingsPane>
