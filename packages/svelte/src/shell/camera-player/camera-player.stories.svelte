<!--
  Omitted Floating: a picture-in-picture window is the browser's own, and the
  page under it draws the live state.
-->
<script module lang="ts">
  import { defineMeta } from '@storybook/addon-svelte-csf';

  import { NoFrames } from '../../data';
  import PrintStrip from '../printers/print-strip.svelte';
  import { cameraFeed } from './camera.fixtures';
  import CameraPlayer from './camera-player.svelte';

  const { Story } = defineMeta({
    title: 'Shell/CameraPlayer',
    component: CameraPlayer,
  });

  const BASE = { name: 'MK4S Left', alt: 'The camera on MK4S Left' };
  const HOUR = 3_600_000;
</script>

{#snippet strip()}
  <PrintStrip
    row={{
      name: 'MK4S Left',
      state: 'PRINTING',
      progress: 42,
      remaining: 5400,
    }}
  />
{/snippet}

<Story name="Still" args={{ ...BASE, feed: cameraFeed() }} />

<Story
  name="Still Of A While Ago"
  args={{ ...BASE, feed: cameraFeed({ still: { ageMs: 42_000 } }) }}
/>

<Story
  name="Waiting For The First Picture"
  args={{ ...BASE, feed: cameraFeed({ still: { status: 'waiting' } }) }}
/>

<Story
  name="Never Sent A Picture"
  args={{ ...BASE, feed: cameraFeed({ still: { status: 'empty' } }) }}
/>

<Story
  name="Not Answering"
  args={{
    ...BASE,
    feed: cameraFeed({ still: { status: 'silent', ageMs: 3 * 60_000 } }),
  }}
/>

<Story name="Not Answering And No Picture" asChild>
  <CameraPlayer
    {...BASE}
    feed={{
      ...cameraFeed(),
      still: {
        ...cameraFeed({ still: { status: 'empty' } }).still,
        status: 'silent',
      },
    }}
  />
</Story>

<Story
  name="Not Running"
  args={{ ...BASE, feed: cameraFeed({ camera: { serving: false } }) }}
/>

<Story
  name="Live Video Only"
  args={{
    ...BASE,
    feed: cameraFeed({
      camera: { snapshot: false, stream: false, watch: true },
      still: { status: 'waiting' },
    }),
  }}
/>

<Story
  name="Connecting"
  args={{
    ...BASE,
    startLive: true,
    feed: cameraFeed({ live: { phase: 'connecting' } }),
  }}
/>

<Story name="Live" args={{ ...BASE, startLive: true, feed: cameraFeed() }} />

<Story
  name="Reconnecting"
  args={{
    ...BASE,
    startLive: true,
    feed: cameraFeed({ live: { phase: 'reconnecting' } }),
  }}
/>

<Story
  name="Live Failed"
  args={{
    ...BASE,
    startLive: true,
    feed: cameraFeed({ live: { phase: 'failed', fault: new NoFrames() } }),
  }}
/>

<Story
  name="Codec This Browser Does Not Play"
  args={{
    ...BASE,
    startLive: true,
    feed: cameraFeed({
      live: {
        phase: 'failed',
        fault: {
          code: 'core.validation/CAMERA_CODEC_NOT_PLAYABLE',
          status: 406,
          params: { codec: 'H.265' },
        },
      },
    }),
  }}
/>

<Story
  name="Bright Picture"
  args={{
    ...BASE,
    onOpen: () => undefined,
    feed: cameraFeed({ still: { bright: true } }),
  }}
/>

<!-- Its controls show under a pointer, with the keyboard, and on touch. -->
<Story name="Tile" asChild>
  <div class="w-80">
    <CameraPlayer
      {...BASE}
      feed={cameraFeed({ still: { bright: true } })}
      variant="tile"
      onOpen={() => undefined}
      {strip}
    />
  </div>
</Story>

<Story name="Tile Whose Live View Failed" asChild>
  <div class="w-80">
    <CameraPlayer
      {...BASE}
      feed={cameraFeed({ live: { phase: 'failed', fault: new NoFrames() } })}
      variant="tile"
      startLive
      onOpen={() => undefined}
      {strip}
    />
  </div>
</Story>

<Story name="Passive" asChild>
  <div class="w-80">
    <CameraPlayer
      {...BASE}
      feed={cameraFeed({ still: { status: 'silent', ageMs: 5 * HOUR } })}
      variant="passive"
    />
  </div>
</Story>

<Story name="Fills Its Box" asChild>
  <div class="flex h-96 w-64">
    <CameraPlayer {...BASE} feed={cameraFeed()} fit="fill" />
  </div>
</Story>
