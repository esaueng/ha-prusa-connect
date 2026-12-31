<!--
  The camera of every printer the card selects, as a wall of pictures. Each
  picture is read again every few seconds (the interval setting, fifteen by
  default), and a person can ask for a new one at once: for one camera with
  the button on its picture, or for all of them with the button by the title.

  A press on a picture opens the large view, live and with the print beside
  it. The wall itself never plays a live view: a page of many cameras would
  hold one stream per picture.

  Every picture is read at the start of each interval of the clock, so the
  countdown is true of all of them. The clock that moves it is the dashboard's,
  held only while the card is on the page.
-->
<script lang="ts">
  import CctvIcon from '@lucide/svelte/icons/cctv';
  import CloudOffIcon from '@lucide/svelte/icons/cloud-off';
  import RefreshCwIcon from '@lucide/svelte/icons/refresh-cw';
  import { onMount } from 'svelte';

  import type { Camera } from '../../../data';
  import { describeFault, formatNumber, t } from '../../../i18n';
  import { Button, EmptyState, Skeleton, TilePanel } from '../../../primitives';
  import type { CardProps } from '../../../slots';
  import CameraPlayer from '../../camera-player/camera-player.svelte';
  import PrintStrip from '../../printers/print-strip.svelte';
  import { dashboardContext } from '../context';
  import { selected, type PrinterView } from '../printers';
  import { cameraWallSettings } from './config';
  import FleetState from './fleet-state.svelte';
  import { picturesAcross } from './pictures-across';

  let { config, title }: CardProps = $props();

  const { cameras, printers, clock, navigation } = dashboardContext();

  const settings = $derived(cameraWallSettings(config));
  const intervalMs = $derived(Math.max(5, settings.interval) * 1000);

  interface Shown {
    readonly camera: Camera;
    readonly view: PrinterView;
    /** The printer, and which of its cameras when the wall shows several. */
    readonly name: string;
  }

  // One picture per camera of a selected printer, in the printers' order of
  // name, and a printer's cameras in the order the server lists them.
  const shown = $derived.by((): Shown[] => {
    const rows: Shown[] = [];
    for (const camera of cameras.items) {
      const view = printers.view(camera.device_id);
      if (view !== undefined && selected(view, settings)) {
        const alone =
          cameras.items.filter((other) => other.device_id === view.id)
            .length === 1;
        const name = alone ? view.name : `${view.name}, ${camera.name}`;
        rows.push({ camera, view, name });
      }
    }

    return rows.sort((a, b) => a.name.localeCompare(b.name));
  });

  // On a wall screen nobody scrolls, so there the pictures get narrower until
  // all of them are in sight. CSS cannot count them against the height.
  let wall = $state<HTMLElement>();
  let width = $state(0);
  let height = $state(0);
  const across = $derived(
    wall === undefined
      ? 1
      : picturesAcross(
          shown.length,
          width,
          height,
          parseFloat(getComputedStyle(wall).columnGap),
        ),
  );

  // The players read at each multiple of the interval on the clock, so the
  // countdown needs no state of its own.
  const secondsLeft = $derived(
    Math.max(1, Math.ceil((intervalMs - (clock.now % intervalMs)) / 1000)),
  );

  // A camera scrolled out of sight is not read, and reads one as it comes
  // back.
  const refreshAll = (): void => {
    for (const { camera } of shown) {
      const { still } = cameras.feed(camera);
      if (still.held) void still.refresh();
    }
  };

  const fault = $derived(
    cameras.error === undefined ? undefined : describeFault(cameras.error),
  );

  onMount(() => {
    cameras.load();
  });

  // The countdown moves while the card is on the page. The timer is outside
  // the reactive graph, which is what an effect is for (svelte-data.md).
  $effect(() => clock.hold());
</script>

<TilePanel {title} fallback={t('dashboard.cameras.title')}>
  {#snippet trailing()}
    {#if shown.length > 0}
      <span
        data-part="countdown"
        class="font-mono text-xs text-muted-foreground tabular-nums"
        >{t('dashboard.cameras.next', {
          seconds: formatNumber(secondsLeft),
        })}</span
      >
      <Button
        variant="ghost"
        size="icon-sm"
        label={t('dashboard.cameras.refreshAll')}
        onclick={refreshAll}
      >
        <RefreshCwIcon aria-hidden="true" />
      </Button>
    {/if}
  {/snippet}
  <FleetState>
    {#if !cameras.loaded && cameras.error === undefined}
      <Skeleton class="w-full flex-1" />
    {:else if shown.length === 0 && fault !== undefined}
      <EmptyState
        size="sm"
        icon={CloudOffIcon}
        heading={t('dashboard.camera.unreadable')}
        description={fault.title}
      />
    {:else if shown.length === 0}
      <EmptyState
        size="sm"
        icon={CctvIcon}
        heading={t('dashboard.cameras.none')}
        description={t('dashboard.cameras.noneNote')}
      />
    {:else}
      <ul
        bind:this={wall}
        bind:clientWidth={width}
        bind:clientHeight={height}
        data-part="camera-wall"
        style:--across={across}
        class="camera-wall me-0 min-h-0 flex-1 overflow-y-auto pe-0"
      >
        {#each shown as row (row.camera.name)}
          {@const name = row.name}
          <li class="min-w-0">
            <CameraPlayer
              feed={cameras.feed(row.camera)}
              variant="tile"
              playable={false}
              everyMs={intervalMs}
              {name}
              alt={t('dashboard.camera.frame', { name })}
              onOpen={navigation.openCamera &&
                (() => navigation.openCamera?.(row.camera.name))}
            >
              {#snippet strip()}
                <PrintStrip row={{ ...row.view, name }} />
              {/snippet}
            </CameraPlayer>
          </li>
        {/each}
      </ul>
    {/if}
  </FleetState>
</TilePanel>

<style>
  /* As many pictures across as fit at a width a picture reads well at. */
  .camera-wall {
    display: grid;
    grid-template-columns: repeat(auto-fill, minmax(min(100%, 16rem), 1fr));
    align-content: start;
    gap: calc(var(--spacing) * 3);
  }

  /* The wall view leaves no one to scroll. */
  :global([data-part='kiosk']) .camera-wall {
    overflow-y: hidden;
  }

  /* Narrower than this the cards stack and grow with what they hold
     (board-grid.svelte), so every picture is in sight without help. */
  @container board (width >= 40rem) {
    :global([data-part='kiosk']) .camera-wall {
      grid-template-columns: repeat(var(--across), minmax(0, 1fr));
    }
  }
</style>
