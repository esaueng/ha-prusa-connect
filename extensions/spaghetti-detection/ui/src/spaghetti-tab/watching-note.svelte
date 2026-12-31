<!--
  What the detection does right now, and what to do when it cannot look: the
  model is missing, or no camera stores pictures.
-->
<script lang="ts">
  import { Button } from '@prusa/connect-ui/primitives';

  import { heldHost } from '../host';
  import { camerasHref, settingsHref } from '../links';
  import type { Watching } from './watching';

  let {
    deviceId,
    watching,
    name,
  }: {
    deviceId: string;
    watching: Watching;
    /** The name of the running print. */
    name: string;
  } = $props();

  const host = heldHost();
  const t = host.t;

  /** The states a person has to do something about. */
  const NEEDS_SOMEBODY: ReadonlySet<Watching> = new Set([
    'missing',
    'blind',
    'server',
    'picture',
    'failed',
  ]);
  const needed = $derived(NEEDS_SOMEBODY.has(watching));

  const link = $derived.by(() => {
    if (watching === 'missing') {
      return {
        href: settingsHref(host),
        text: t('spaghetti.now.openSettings'),
      };
    }
    if (watching === 'blind') {
      return {
        href: camerasHref(deviceId),
        text: t('spaghetti.now.openCameras'),
      };
    }

    return undefined;
  });
</script>

<div class="flex flex-col items-start gap-2" role="status" data-part="now">
  <p class={['font-medium', needed && 'text-warning-text']}>
    {t(`spaghetti.now.${watching}`, { name })}
  </p>
  <p class="text-sm text-muted-foreground">
    {t(`spaghetti.now.${watching}.detail`)}
  </p>
  {#if link}
    <Button variant="secondary" size="sm">
      {#snippet child({ props })}
        <a {...props} href={link.href}>{link.text}</a>
      {/snippet}
    </Button>
  {/if}
</div>
