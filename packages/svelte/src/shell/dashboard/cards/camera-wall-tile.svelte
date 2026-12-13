<!--
  The camera of every printer the card selects, as a wall of pictures. Each
  picture is the camera's newest still, asked for again every few seconds
  (the interval setting, fifteen by default), and a person can ask for a new
  one at once: for one camera with the button on its picture, or for all of
  them with the button by the title.

  A press on a picture opens it larger, with the printer's state and job, and
  the live view where the camera streams. The wall itself never plays a live
  view: a page of many cameras would hold one stream per picture.

  The card keeps its own pace rather than the camera store's tick, so each
  round of pictures has addresses of its own (Cameras.stillAt) and the browser
  asks the server again. The clock that moves the countdown is the
  dashboard's, held only while the card is on the page.
-->
<script lang="ts" module>
  // The last moment any camera wall asked for a picture by hand. Each press
  // takes a later one than every press before it, on this card or another,
  // so no two presses share an address the browser could answer from its
  // cache.
  let lastAsked = 0;

  const askedAfter = (now: number, previous: number): number => {
    lastAsked = Math.max(now, previous + 1, lastAsked + 1);

    return lastAsked;
  };
</script>

<script lang="ts">
  import CctvIcon from '@lucide/svelte/icons/cctv';
  import CameraOffIcon from '@lucide/svelte/icons/camera-off';
  import CloudOffIcon from '@lucide/svelte/icons/cloud-off';
  import ExternalLinkIcon from '@lucide/svelte/icons/external-link';
  import RefreshCwIcon from '@lucide/svelte/icons/refresh-cw';
  import { onMount } from 'svelte';
  import { SvelteSet } from 'svelte/reactivity';

  import type { Camera } from '../../../data';
  import { PRINTER_STATE_LABEL_KEY } from '../../../domain';
  import {
    describeFault,
    formatDuration,
    formatNumber,
    formatUnit,
    t,
  } from '../../../i18n';
  import {
    Badge,
    Button,
    Dialog,
    DialogContent,
    DialogDescription,
    DialogFooter,
    DialogHeader,
    DialogTitle,
    EmptyState,
    KeyValueList,
    type KeyValueRow,
    Skeleton,
    TilePanel,
  } from '../../../primitives';
  import type { CardProps } from '../../../slots';
  import { stateBadgeVariant } from '../../printers/presentation';
  import CameraPicture from '../../printer-cameras/camera-picture.svelte';
  import { dashboardContext } from '../context';
  import { selected, type PrinterView } from '../printers';
  import { cameraWallSettings } from './config';
  import FleetState from './fleet-state.svelte';

  let { config, title }: CardProps = $props();

  const { cameras, printers, clock } = dashboardContext();

  const settings = $derived(cameraWallSettings(config));
  const intervalMs = $derived(Math.max(5, settings.interval) * 1000);

  interface Shown {
    readonly camera: Camera;
    readonly view: PrinterView;
  }

  // One picture per camera of a selected printer, in the printers' order of
  // name, and a printer's cameras in the order the server lists them.
  const shown = $derived.by((): Shown[] => {
    const rows: Shown[] = [];
    for (const camera of cameras.items) {
      const view = printers.view(camera.device_id);
      if (view !== undefined && selected(view, settings)) {
        rows.push({ camera, view });
      }
    }

    return rows.sort((a, b) => a.view.name.localeCompare(b.view.name));
  });

  // Every picture is asked for again at the start of each interval of the
  // clock, so the rounds need no state of their own and every card with the
  // same interval asks at the same moment.
  const round = $derived(clock.now - (clock.now % intervalMs));
  const secondsLeft = $derived(
    Math.max(1, Math.ceil((round + intervalMs - clock.now) / 1000)),
  );

  // The moments a person asked for new pictures: all of them at once, and
  // one camera at a time.
  let everyAsked = $state(0);
  let asked = $state<Readonly<Record<string, number>>>({});

  const momentOf = (camera: string): number =>
    Math.max(round, everyAsked, asked[camera] ?? 0);

  const refresh = (camera: string): void => {
    asked = { ...asked, [camera]: askedAfter(clock.now, momentOf(camera)) };
  };

  const refreshAll = (): void => {
    everyAsked = askedAfter(
      clock.now,
      Math.max(everyAsked, round, ...Object.values(asked)),
    );
  };

  // The cameras whose place on the wall is on screen. Only those load a
  // picture, so a wall of four hundred cameras asks for the few a person can
  // see, and a picture scrolled away stops asking.
  // Each place names its camera, and the list is keyed by camera, so a
  // place is watched from the moment it is drawn until it is taken away: a
  // new state for its printer does not start the watch again.
  const onScreen = new SvelteSet<string>();
  let sight: IntersectionObserver | undefined;

  const cameraOf = (node: Element): string | undefined =>
    node instanceof HTMLElement ? node.dataset.camera : undefined;

  const seen = (entries: IntersectionObserverEntry[]): void => {
    for (const entry of entries) {
      const camera = cameraOf(entry.target);
      if (camera === undefined) continue;
      if (entry.isIntersecting) onScreen.add(camera);
      else onScreen.delete(camera);
    }
  };

  const watch = (node: HTMLElement): (() => void) => {
    sight ??= new IntersectionObserver(seen);
    sight.observe(node);

    return () => {
      sight?.unobserve(node);
      const camera = cameraOf(node);
      if (camera !== undefined) onScreen.delete(camera);
    };
  };

  // The wall view is a native modal dialog, and the page under it is inert.
  // The larger view is drawn inside it there, or nobody could reach it.
  let modal = $state<HTMLElement | undefined>(undefined);

  const findModal = (node: HTMLElement): void => {
    modal = node.closest<HTMLElement>('[data-part="kiosk"]') ?? undefined;
  };

  // The camera open in the larger view, by name.
  let open = $state<string | undefined>(undefined);
  const opened = $derived(shown.find((row) => row.camera.name === open));

  const fault = $derived(
    cameras.error === undefined ? undefined : describeFault(cameras.error),
  );

  const rowsOf = (view: PrinterView): KeyValueRow[] => [
    {
      id: 'state',
      label: t('dashboard.field.state'),
      value: t(PRINTER_STATE_LABEL_KEY[view.state]),
    },
    {
      id: 'job',
      label: t('dashboard.field.job'),
      value: view.jobName,
    },
    {
      id: 'progress',
      label: t('dashboard.field.progress'),
      value:
        view.progress === null ? undefined : formatUnit(view.progress, '%'),
    },
    {
      id: 'remaining',
      label: t('dashboard.field.remaining'),
      value:
        view.remaining === undefined
          ? undefined
          : formatDuration(view.remaining),
    },
  ];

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
        data-part="camera-wall"
        class="camera-wall scroller me-0 min-h-0 flex-1 overflow-y-auto pe-0"
        {@attach findModal}
      >
        {#each shown as row (row.camera.name)}
          {@const name = row.view.name}
          <li
            class="flex min-w-0 flex-col gap-1.5"
            data-camera={row.camera.name}
            {@attach watch}
          >
            {#if row.camera.serving && row.camera.snapshot}
              <!-- A picture off screen waits for its place to show. Its
                   buttons stay put either way, so a keyboard reaches every
                   camera and keeps its place when the picture arrives. -->
              <div class="relative w-full">
                {#if onScreen.has(row.camera.name)}
                  <CameraPicture
                    {...cameras.stillAt(row.camera, momentOf(row.camera.name))}
                    alt={t('dashboard.camera.frame', { name })}
                    class="w-full rounded-sm"
                  />
                {:else}
                  <div
                    data-part="camera-waiting"
                    class="aspect-video w-full rounded-sm bg-muted"
                  ></div>
                {/if}
                <Button
                  variant="ghost"
                  data-part="open-camera"
                  class="absolute inset-0 cursor-zoom-in rounded-sm p-0 hover:bg-transparent"
                  aria-label={t('dashboard.cameras.open', { name })}
                  onclick={() => (open = row.camera.name)}
                />
                <Button
                  variant="secondary"
                  size="icon-sm"
                  class="absolute top-2 right-2 z-10 opacity-90 shadow-sm"
                  label={t('dashboard.cameras.refresh', { name })}
                  onclick={() => {
                    refresh(row.camera.name);
                  }}
                >
                  <RefreshCwIcon aria-hidden="true" />
                </Button>
              </div>
            {:else}
              <Button
                variant="ghost"
                data-part="camera-silent"
                class="aspect-video w-full flex-col gap-2 rounded-sm border border-dashed border-border p-3 text-center text-xs font-normal whitespace-normal text-muted-foreground"
                aria-label={t('dashboard.cameras.open', { name })}
                onclick={() => (open = row.camera.name)}
              >
                <CameraOffIcon class="size-5" aria-hidden="true" />
                {row.camera.serving
                  ? t('dashboard.cameras.noStill')
                  : t('dashboard.camera.silent')}
              </Button>
            {/if}
            <div class="flex min-w-0 items-center justify-between gap-2">
              <span class="min-w-0 truncate text-sm font-medium">{name}</span>
              <Badge
                variant={stateBadgeVariant(row.view.state)}
                class="shrink-0 font-mono leading-none tracking-wide uppercase"
              >
                {t(PRINTER_STATE_LABEL_KEY[row.view.state])}
              </Badge>
            </div>
          </li>
        {/each}
      </ul>
    {/if}
  </FleetState>
</TilePanel>

<Dialog
  open={opened !== undefined}
  onOpenChange={(next: boolean) => {
    if (!next) open = undefined;
  }}
>
  {#if opened !== undefined}
    <DialogContent size="xl" portalTo={modal}>
      <DialogHeader>
        <DialogTitle>{opened.view.name}</DialogTitle>
        <DialogDescription
          >{t('dashboard.cameras.larger.note', {
            camera: opened.camera.name,
          })}</DialogDescription
        >
      </DialogHeader>
      <CameraPicture
        {...cameras.feedAt(opened.camera, momentOf(opened.camera.name))}
        alt={t('dashboard.camera.frame', { name: opened.view.name })}
        class="w-full rounded-md"
      />
      <KeyValueList rows={rowsOf(opened.view)} />
      <DialogFooter>
        <!-- A link drawn as the button, because opening a printer goes
             somewhere. -->
        <Button variant="secondary">
          {#snippet child({ props })}
            <a {...props} href={opened.view.detailHref}>
              <ExternalLinkIcon aria-hidden="true" />
              {t('dashboard.cameras.larger.printer')}
            </a>
          {/snippet}
        </Button>
        {#if opened.camera.serving && opened.camera.snapshot}
          <Button
            onclick={() => {
              refresh(opened.camera.name);
            }}
          >
            <RefreshCwIcon aria-hidden="true" />
            {t('dashboard.cameras.larger.refresh')}
          </Button>
        {/if}
      </DialogFooter>
    </DialogContent>
  {/if}
</Dialog>

<style>
  /* The wall view leaves no one to scroll. */
  :global([data-part='kiosk']) .scroller {
    overflow-y: hidden;
  }

  /* A button takes the height of its size. The one over a picture covers
     the whole picture, and the one for a silent camera keeps the picture's
     ratio. */
  .camera-wall :global([data-part='open-camera']) {
    height: auto;
  }
  .camera-wall :global([data-part='camera-silent']) {
    height: auto;
  }

  /* As many pictures across as fit at a width a picture reads well at. */
  .camera-wall {
    display: grid;
    grid-template-columns: repeat(auto-fill, minmax(min(100%, 16rem), 1fr));
    align-content: start;
    gap: calc(var(--spacing) * 3);
  }
</style>
