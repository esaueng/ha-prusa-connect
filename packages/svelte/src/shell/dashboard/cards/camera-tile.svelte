<!--
  One camera, through the one camera player: the newest still, and the live
  view a person can play over it. It starts live where this browser last left
  the camera live.

  A camera that is not running says so rather than showing its last picture,
  which would read as a picture of now. A list of cameras that could not be
  read shows why, and never says the camera is gone, because nobody knows that.
-->
<script lang="ts">
  import { EmptyState, Skeleton, TilePanel } from '../../../primitives';
  import CameraIcon from '@lucide/svelte/icons/camera';
  import CameraOffIcon from '@lucide/svelte/icons/camera-off';
  import CloudOffIcon from '@lucide/svelte/icons/cloud-off';
  import { onMount } from 'svelte';

  import { describeFault, t } from '../../../i18n';
  import { dashboardContext } from '../context';
  import { cameraSettings } from './config';
  import CameraPlayer from '../../camera-player/camera-player.svelte';
  import type { CardProps } from '../../../slots';

  let { config, title }: CardProps = $props();

  const { cameras, printers, navigation } = dashboardContext();

  const settings = $derived(cameraSettings(config));
  const camera = $derived(
    settings.camera === '' ? undefined : cameras.named(settings.camera),
  );
  const printer = $derived(
    camera === undefined ? undefined : printers.view(camera.device_id),
  );
  const fallback = $derived(
    printer?.name ?? camera?.name ?? t('dashboard.camera.title'),
  );
  const fault = $derived(
    cameras.error === undefined ? undefined : describeFault(cameras.error),
  );

  onMount(() => {
    cameras.load();
  });
</script>

<TilePanel {title} {fallback}>
  {#if settings.camera === ''}
    <EmptyState
      size="sm"
      icon={CameraIcon}
      heading={t('dashboard.camera.pick')}
      description={t('dashboard.camera.pickNote')}
    />
  {:else if !cameras.loaded && cameras.error === undefined}
    <Skeleton class="w-full flex-1" />
  {:else if camera === undefined && fault !== undefined}
    <EmptyState
      size="sm"
      icon={CloudOffIcon}
      heading={t('dashboard.camera.unreadable')}
      description={fault.title}
    />
  {:else if camera === undefined}
    <EmptyState
      size="sm"
      icon={CameraOffIcon}
      heading={t('dashboard.camera.gone')}
      description={t('dashboard.camera.goneNote')}
    />
  {:else if !camera.serving}
    <EmptyState
      size="sm"
      icon={CameraOffIcon}
      heading={t('dashboard.camera.silent')}
      description={t('dashboard.camera.silentNote')}
    />
  {:else}
    <CameraPlayer
      feed={cameras.feed(camera)}
      name={fallback}
      alt={t('dashboard.camera.frame', { name: fallback })}
      fit="fill"
      remember
      onOpen={navigation.openCamera &&
        (() => navigation.openCamera?.(camera.name))}
    />
  {/if}
</TilePanel>
