<!--
  One camera's picture with its controls, the same wherever a camera is drawn
  (ADR-20261222-adf). The still fills it, letterboxed and never cropped, and a
  live view plays over the still, so the still shows until the first frame and
  again whenever the frames stop. The box has its size before any picture, so
  nothing moves when one lands.

  A pill in the top corner says what the picture is. Along the bottom sit the
  words of a live view that failed, the controls, and what the caller adds. The
  controls show under a pointer, with the keyboard and on a tap, and stay while
  the picture is a still on a player whose subject is the camera.
-->
<script lang="ts" module>
  /** The code the server answers a browser that cannot play the camera's codec. */
  const CODEC_NOT_PLAYABLE = 'core.validation/CAMERA_CODEC_NOT_PLAYABLE';

  /** The codec a refusal named, when it is the codec refusal. */
  const codecNotPlayable = (reason: unknown): string | undefined => {
    if (typeof reason !== 'object' || reason === null) return undefined;
    // What the server answered is a trust boundary (typescript.md).
    const { code, params } = reason as {
      code?: unknown;
      params?: { codec?: unknown };
    };
    const codec = params?.codec;

    return code === CODEC_NOT_PLAYABLE && typeof codec === 'string'
      ? codec
      : undefined;
  };

  /** How long the controls stay after a tap on a live view. */
  const REVEAL_MS = 4000;
</script>

<script lang="ts">
  import { untrack } from 'svelte';

  import { NoFrames, seconds } from '../../data';
  import { describeFault, t } from '../../i18n';
  import { AspectRatio, Button, Spinner } from '../../primitives';
  import CameraStatePill from './camera-state-pill.svelte';
  import CameraToolbar from './camera-toolbar.svelte';
  import { rememberLive, wasLive } from './live-memory';
  import { savePicture } from './save-picture';
  import { cameraStateOf } from './state';
  import type { CameraPlayerProps } from './types';

  let {
    feed,
    name,
    alt,
    variant = 'full',
    fit = 'ratio',
    flush = false,
    everyMs,
    playable = true,
    startLive = false,
    remember = false,
    onOpen,
    strip,
  }: CameraPlayerProps = $props();

  const camera = $derived(feed.camera);
  const still = $derived(feed.still);
  const live = $derived(feed.live);
  const view = $derived(feed.view);
  const picture = $derived(camera.serving ? still.picture : undefined);

  // A module's own view says nothing of whether the camera has anything to
  // show, so it is offered once the camera sent a picture.
  const livable = $derived(
    playable &&
      variant !== 'passive' &&
      camera.serving &&
      (view === undefined ? live !== undefined : picture !== undefined),
  );
  // What the person chose here, for the camera they chose it for.
  let choice = $state<{ camera: string; on: boolean } | undefined>(undefined);
  const wanted = $derived(
    choice?.camera === camera.name
      ? choice.on
      : startLive || (remember && wasLive(camera.name)),
  );
  const phase = $derived(
    livable && wanted && view === undefined ? live?.phase : undefined,
  );
  const failed = $derived(phase === 'failed');
  const playing = $derived(livable && wanted && !failed);
  // The core's own live view has a picture of its own to show.
  const showing = $derived(
    view === undefined && playing && live?.showing === true,
  );

  const now = $derived(seconds.now);
  const status = $derived(
    view !== undefined && playing
      ? ({ kind: 'none' } as const)
      : cameraStateOf(
          still,
          camera.snapshot,
          // The page is hidden, or the view is about to open.
          phase === 'idle' ? 'connecting' : phase,
          now,
        ),
  );
  const dimmed = $derived(
    status.kind === 'silent' ||
      status.kind === 'connecting' ||
      status.kind === 'reconnecting',
  );

  // The words in place of a picture.
  const note = $derived.by(() => {
    if (!camera.serving) return t('camera.note.notRunning');
    if (picture !== undefined || playing) return undefined;
    if (!camera.snapshot) {
      return t(
        live === undefined ? 'camera.note.none' : 'camera.note.liveOnly',
      );
    }
    if (still.status === 'empty') return t('camera.note.empty');
    if (still.status === 'silent') return t('camera.note.silent');

    return undefined;
  });
  const waiting = $derived(
    camera.serving && picture === undefined && note === undefined && !showing,
  );

  const reason = $derived.by(() => {
    if (!failed) return undefined;
    const fault = live?.fault;
    const codec = codecNotPlayable(fault);
    if (codec !== undefined) return t('camera.failed.codec', { codec });
    if (fault instanceof NoFrames || fault === undefined) {
      return t('camera.failed.silent');
    }
    const { code, title } = describeFault(fault);

    return code === undefined ? t('camera.failed.unreachable') : title;
  });

  // Only a camera on screen, or about to scroll onto it, is asked for
  // pictures, so a wall of four hundred asks for the few a person can see.
  let near = $state(false);
  const watchPlace = (node: HTMLElement): (() => void) => {
    const sight = new IntersectionObserver(
      (entries) => {
        near = entries.at(-1)?.isIntersecting === true;
      },
      { rootMargin: '200px' },
    );
    sight.observe(node);

    return () => {
      sight.disconnect();
    };
  };

  // A live view that runs, here or in another pane, is the only reader of its
  // camera: some cameras serve one.
  const polls = $derived(
    near &&
      camera.serving &&
      camera.snapshot &&
      !playing &&
      (live === undefined || live.phase === 'idle' || live.phase === 'failed'),
  );
  $effect(() => {
    if (!polls) return undefined;
    const source = still;
    const every = everyMs;

    return untrack(() => source.hold(every));
  });

  const runs = $derived(livable && wanted && view === undefined);
  $effect(() => {
    const source = live;
    if (!runs || source === undefined) return undefined;

    return untrack(() => source.hold());
  });

  const setLive = (on: boolean): void => {
    choice = { camera: camera.name, on };
    if (remember) rememberLive(camera.name, on);
  };
  const toggle = (): void => {
    if (failed) live?.retry();
    setLive(!playing);
  };

  const save = async (): Promise<void> => {
    const frame = showing ? await live?.grab() : undefined;
    if (frame !== undefined) savePicture(frame, name, Date.now());
    else if (picture !== undefined) {
      savePicture(picture.blob, name, picture.taken);
    }
  };

  let root = $state<HTMLElement | undefined>(undefined);
  let fullscreen = $state(false);
  const mayFullscreen =
    typeof document !== 'undefined' && document.fullscreenEnabled;
  const toggleFullscreen = (): void => {
    const done = fullscreen
      ? document.exitFullscreen()
      : root?.requestFullscreen();
    // A browser may refuse, and the picture then stays as it is.
    done?.catch(() => undefined);
  };

  let video = $state<HTMLVideoElement | undefined>(undefined);
  let floating = $state(false);
  const mayFloat = $derived(
    showing &&
      live?.kind === 'video' &&
      typeof document !== 'undefined' &&
      document.pictureInPictureEnabled,
  );
  const toggleFloat = (): void => {
    const done: Promise<unknown> | undefined = floating
      ? document.exitPictureInPicture()
      : video?.requestPictureInPicture();
    done?.catch(() => undefined);
  };
  const watchFloat = (node: HTMLVideoElement): (() => void) => {
    const gone = new AbortController();
    const { signal } = gone;
    node.addEventListener('enterpictureinpicture', () => (floating = true), {
      signal,
    });
    node.addEventListener('leavepictureinpicture', () => (floating = false), {
      signal,
    });

    return () => {
      gone.abort();
      floating = false;
    };
  };
  $effect(() => {
    if (!floating) return undefined;
    const source = live;

    return untrack(() => source?.pin());
  });

  // A tap has no hover, so on a live view it first shows the controls. A tile
  // shows them to a finger all the time.
  let revealed = $state(false);
  let reveal: ReturnType<typeof setTimeout> | undefined;
  const press = (event: MouseEvent): void => {
    const touched =
      event instanceof PointerEvent && event.pointerType === 'touch';
    if (touched && variant === 'full' && showing && !revealed) {
      revealed = true;
      clearTimeout(reveal);
      reveal = setTimeout(() => {
        revealed = false;
      }, REVEAL_MS);

      return;
    }
    onOpen?.();
  };
  $effect(() => () => {
    clearTimeout(reveal);
  });

  const steady = $derived(variant === 'full' && (!playing || revealed));
  // What changes on its own, for a person who hears the page. The age of a
  // picture would be read out every second, so it is left to the pill.
  const spoken = $derived.by(() => {
    if (reason !== undefined) return reason;
    if (status.kind === 'live') return t('camera.state.live');
    if (status.kind === 'connecting') return t('camera.state.connecting');
    if (status.kind === 'reconnecting') return t('camera.state.reconnecting');

    return '';
  });
</script>

<svelte:document
  onfullscreenchange={() => {
    fullscreen = root !== undefined && document.fullscreenElement === root;
  }}
/>

{#snippet body()}
  {#if picture !== undefined}
    <img
      src={picture.url}
      alt={showing ? '' : alt}
      data-part="camera-still"
      class={[
        'absolute inset-0 size-full object-contain transition-opacity motion-reduce:transition-none',
        dimmed && !showing && 'opacity-50',
      ]}
    />
  {/if}
  {#if note !== undefined}
    <p
      class="absolute inset-0 flex items-center justify-center p-4 text-center text-sm text-balance text-white"
    >
      {note}
    </p>
  {/if}

  {#if playing && view !== undefined}
    <div class="absolute inset-0">{@render view(camera)}</div>
  {:else if playing && live?.kind === 'video'}
    <video
      bind:this={video}
      {@attach (node: HTMLVideoElement) => live.attach(node)}
      {@attach watchFloat}
      class={[
        'absolute inset-0 size-full object-contain transition-opacity motion-reduce:transition-none',
        !showing && 'invisible',
        dimmed && 'opacity-50',
      ]}
      aria-label={alt}
      autoplay
      muted
      playsinline
    ></video>
  {:else if playing && live !== undefined}
    <div class="absolute inset-0" role="img" aria-label={alt}>
      <canvas
        {@attach (node: HTMLCanvasElement) => live.attach(node)}
        class={[
          'size-full object-contain transition-opacity motion-reduce:transition-none',
          !showing && 'invisible',
          dimmed && 'opacity-50',
        ]}
      ></canvas>
    </div>
  {/if}

  {#if waiting || status.kind === 'connecting' || status.kind === 'reconnecting'}
    <span
      class="absolute inset-0 flex items-center justify-center text-white"
      data-part="camera-waiting"
    >
      <Spinner size="lg" tone="inherit" />
    </span>
  {/if}

  {#if variant !== 'passive' && !(playing && view) && (onOpen !== undefined || showing)}
    <!-- The whole picture is pressed to open it. The toolbar has the same
         act under a name, so this one stays out of the way of a keyboard and
         a screen reader. -->
    <Button
      variant="ghost"
      size="cover"
      tabindex={-1}
      aria-hidden="true"
      data-part="camera-press"
      class={[
        'absolute inset-0 z-10 hover:bg-transparent active:bg-transparent',
        onOpen === undefined ? 'cursor-default' : 'cursor-zoom-in',
      ]}
      onclick={press}
    />
  {/if}

  {#if status.kind !== 'none'}
    <span
      class={[
        'pointer-events-none absolute inset-x-0 top-0 z-10 flex min-w-0',
        flush ? 'p-3' : 'p-2',
      ]}
    >
      <CameraStatePill state={status} />
    </span>
  {/if}

  {#if variant !== 'passive'}
    <div
      class={[
        'pointer-events-none absolute inset-x-0 bottom-0 z-20 flex flex-col justify-end gap-2',
        flush ? 'p-3' : 'p-2',
        (strip !== undefined || failed) &&
          'bg-linear-to-t from-black/85 via-black/60 to-transparent pt-8',
      ]}
    >
      {#if reason !== undefined}
        <div
          data-part="camera-failed"
          class="pointer-events-auto flex flex-wrap items-center justify-between gap-2 text-sm text-white"
        >
          <p class="min-w-0 flex-1 basis-40">{reason}</p>
          <Button variant="overlay" size="sm" onclick={toggle}>
            {t('camera.retry')}
          </Button>
        </div>
      {/if}
      {#if camera.serving}
        <div
          data-part="camera-controls"
          data-steady={steady || undefined}
          class={[
            'pointer-events-auto transition-opacity motion-reduce:transition-none',
            !steady &&
              'opacity-0 group-focus-within/player:opacity-100 group-hover/player:opacity-100',
            variant === 'tile' && 'pointer-coarse:opacity-100',
            // A tap on a live view shows the controls first, so until then a
            // finger must not press one it cannot see.
            variant === 'full' &&
              !steady &&
              'pointer-coarse:pointer-events-none pointer-coarse:group-focus-within/player:pointer-events-auto',
          ]}
        >
          <CameraToolbar
            {name}
            camera={camera.name}
            {playing}
            {floating}
            {fullscreen}
            refreshing={still.refreshing}
            onLive={livable ? toggle : undefined}
            onRefresh={camera.snapshot && !playing
              ? () => {
                  void still.refresh();
                }
              : undefined}
            onSave={variant === 'full' && (showing || picture !== undefined)
              ? () => {
                  void save();
                }
              : undefined}
            onFloat={variant === 'full' && mayFloat ? toggleFloat : undefined}
            onFullscreen={variant === 'full' && mayFullscreen
              ? toggleFullscreen
              : undefined}
            onOpen={fullscreen ? undefined : onOpen}
          />
        </div>
      {/if}
      {@render strip?.()}
    </div>
    <span class="sr-only" role="status">{spoken}</span>
  {/if}
{/snippet}

<!-- The surface is dark in both themes: bars beside a picture read as part of
     it, and light ones as a gap in the page. -->
<div
  bind:this={root}
  {@attach watchPlace}
  data-part="camera-player"
  data-variant={variant}
  class={[
    'group/player relative w-full overflow-hidden bg-black',
    !flush && 'rounded-sm',
    fit === 'fill' && 'h-full min-h-0 flex-1',
  ]}
>
  {#if fit === 'fill'}
    {@render body()}
  {:else}
    <AspectRatio ratio={16 / 9}>
      {@render body()}
    </AspectRatio>
  {/if}
</div>
