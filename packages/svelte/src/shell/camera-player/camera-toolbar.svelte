<!--
  The controls of a camera's picture, in one order wherever they are drawn:
  the live view and a new picture at the start, and what is done with the
  picture at the end. A control that cannot do anything is left out.
-->
<script lang="ts">
  import DownloadIcon from '@lucide/svelte/icons/download';
  import FullscreenIcon from '@lucide/svelte/icons/fullscreen';
  import Maximize2Icon from '@lucide/svelte/icons/maximize-2';
  import MinimizeIcon from '@lucide/svelte/icons/minimize';
  import PictureInPicture2Icon from '@lucide/svelte/icons/picture-in-picture-2';
  import PlayIcon from '@lucide/svelte/icons/play';
  import RefreshCwIcon from '@lucide/svelte/icons/refresh-cw';
  import SquareIcon from '@lucide/svelte/icons/square';

  import { t } from '../../i18n';
  import { Button, Spinner } from '../../primitives';

  let {
    name,
    camera,
    playing,
    floating,
    fullscreen,
    refreshing,
    onLive,
    onRefresh,
    onSave,
    onFloat,
    onFullscreen,
    onOpen,
  }: {
    /** The printer, which names what acts on its picture. */
    name: string;
    /** The camera, which names the live view. */
    camera: string;
    playing: boolean;
    /** Whether the picture is in a window of its own. */
    floating: boolean;
    fullscreen: boolean;
    refreshing: boolean;
    onLive?: (() => void) | undefined;
    onRefresh?: (() => void) | undefined;
    onSave?: (() => void) | undefined;
    onFloat?: (() => void) | undefined;
    onFullscreen?: (() => void) | undefined;
    onOpen?: (() => void) | undefined;
  } = $props();
</script>

<div
  role="toolbar"
  aria-label={t('camera.toolbar', { name })}
  data-part="camera-toolbar"
  class="flex items-center gap-1.5"
>
  {#if onLive}
    <Button
      variant="overlay"
      size="icon-md"
      label={t(playing ? 'camera.stop' : 'camera.play', { camera })}
      aria-pressed={playing}
      onclick={onLive}
    >
      {#if playing}
        <SquareIcon aria-hidden="true" />
      {:else}
        <PlayIcon aria-hidden="true" />
      {/if}
    </Button>
  {/if}
  {#if onRefresh}
    <Button
      variant="overlay"
      size="icon-md"
      label={t('camera.refresh', { name })}
      aria-busy={refreshing}
      onclick={onRefresh}
    >
      {#if refreshing}
        <Spinner tone="inherit" />
      {:else}
        <RefreshCwIcon aria-hidden="true" />
      {/if}
    </Button>
  {/if}
  <span class="flex-1"></span>
  {#if onSave}
    <Button
      variant="overlay"
      size="icon-md"
      label={t('camera.save', { name })}
      onclick={onSave}
    >
      <DownloadIcon aria-hidden="true" />
    </Button>
  {/if}
  {#if onFloat}
    <Button
      variant="overlay"
      size="icon-md"
      label={t('camera.float', { name })}
      aria-pressed={floating}
      onclick={onFloat}
    >
      <PictureInPicture2Icon aria-hidden="true" />
    </Button>
  {/if}
  {#if onFullscreen}
    <Button
      variant="overlay"
      size="icon-md"
      label={t(fullscreen ? 'camera.fullscreenEnd' : 'camera.fullscreen', {
        name,
      })}
      aria-pressed={fullscreen}
      onclick={onFullscreen}
    >
      {#if fullscreen}
        <MinimizeIcon aria-hidden="true" />
      {:else}
        <FullscreenIcon aria-hidden="true" />
      {/if}
    </Button>
  {/if}
  {#if onOpen}
    <Button
      variant="overlay"
      size="icon-md"
      data-part="open-camera"
      label={t('camera.open', { name })}
      onclick={onOpen}
    >
      <Maximize2Icon aria-hidden="true" />
    </Button>
  {/if}
</div>
