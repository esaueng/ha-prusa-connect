<!--
  The layer slider on the right of the Preview: two handles, the top layer
  and the bottom layer, each with its number and its height. A drag, a press
  on the track, the arrow keys, Page Up and Down, Home and End, and the mouse
  wheel move them. Shift moves ten layers at a time.

  The library's Slider names both of its thumbs with one label and shows no
  value beside them, so this one is drawn here. Each handle is a
  `role="slider"` with its own label and a value text that says the height.
-->
<script lang="ts">
  import { formatNumber } from '@prusa/connect-ui/i18n';

  import type { Translate } from '../../api';

  type Handle = 'top' | 'bottom';

  let {
    count,
    bottom,
    top,
    zOf,
    t,
    onChange,
  }: {
    /** How many layers the print has. */
    count: number;
    /** The lowest visible layer, from 0. */
    bottom: number;
    /** The highest visible layer, from 0. */
    top: number;
    /** The height of a layer, in millimetres. */
    zOf: (layer: number) => number;
    t: Translate;
    onChange: (bottom: number, top: number) => void;
  } = $props();

  const BIG_STEP = 10;

  let track = $state<HTMLElement>();
  /** The handle a pointer is dragging. */
  let dragging = $state<Handle>();

  const max = $derived(Math.max(0, count - 1));
  const disabled = $derived(count <= 1);

  const valueOf = (handle: Handle): number => (handle === 'top' ? top : bottom);

  const move = (handle: Handle, to: number): void => {
    const layer = Math.round(Math.min(max, Math.max(0, to)));
    if (handle === 'top') {
      const next = Math.max(layer, bottom);
      if (next !== top) onChange(bottom, next);
    } else {
      const next = Math.min(layer, top);
      if (next !== bottom) onChange(next, top);
    }
  };

  const keyed = (handle: Handle, event: KeyboardEvent): void => {
    const by = event.shiftKey ? BIG_STEP : 1;
    const at = valueOf(handle);
    let to: number;
    switch (event.key) {
      case 'ArrowUp':
      case 'ArrowRight':
        to = at + by;
        break;
      case 'ArrowDown':
      case 'ArrowLeft':
        to = at - by;
        break;
      case 'PageUp':
        to = at + BIG_STEP;
        break;
      case 'PageDown':
        to = at - BIG_STEP;
        break;
      case 'Home':
        to = handle === 'top' ? bottom : 0;
        break;
      case 'End':
        to = handle === 'top' ? max : top;
        break;
      default:
        return;
    }
    event.preventDefault();
    move(handle, to);
  };

  /** The layer under a pointer at `clientY`; the top of the track is the last. */
  const layerAt = (clientY: number): number => {
    if (!track) return 0;
    const box = track.getBoundingClientRect();
    if (box.height === 0) return 0;
    return (1 - (clientY - box.top) / box.height) * max;
  };

  const pressed = (event: PointerEvent): void => {
    if (disabled || event.button !== 0 || !track) return;
    event.preventDefault();
    const layer = layerAt(event.clientY);
    const handle: Handle =
      Math.abs(layer - top) <= Math.abs(layer - bottom) ? 'top' : 'bottom';
    dragging = handle;
    track.setPointerCapture(event.pointerId);
    move(handle, layer);
    track
      .querySelector<HTMLElement>(`[role="slider"][data-handle="${handle}"]`)
      ?.focus();
  };

  const moved = (event: PointerEvent): void => {
    if (dragging) move(dragging, layerAt(event.clientY));
  };

  const released = (): void => {
    dragging = undefined;
  };

  /** The track's pointer, through listeners of its own, so the handles keep the role. */
  const pointer = (element: HTMLElement): (() => void) => {
    element.addEventListener('pointerdown', pressed);
    element.addEventListener('pointermove', moved);
    element.addEventListener('pointerup', released);
    element.addEventListener('lostpointercapture', released);
    return () => {
      element.removeEventListener('pointerdown', pressed);
      element.removeEventListener('pointermove', moved);
      element.removeEventListener('pointerup', released);
      element.removeEventListener('lostpointercapture', released);
    };
  };

  /**
   * Turns the wheel into layer steps. A listener of its own, because the
   * page must not scroll while the wheel moves a layer, and a listener the
   * template adds for `wheel` may not stop that.
   */
  const wheel = (element: HTMLElement): (() => void) => {
    const turned = (event: WheelEvent): void => {
      if (disabled || event.deltaY === 0) return;
      event.preventDefault();
      const focused = document.activeElement;
      const handle: Handle =
        focused instanceof HTMLElement && focused.dataset.handle === 'bottom'
          ? 'bottom'
          : 'top';
      const by = (event.shiftKey ? BIG_STEP : 1) * (event.deltaY < 0 ? 1 : -1);
      move(handle, valueOf(handle) + by);
    };
    element.addEventListener('wheel', turned, { passive: false });
    return () => {
      element.removeEventListener('wheel', turned);
    };
  };

  const share = (layer: number): number => (max === 0 ? 0 : layer / max);
  const height = (layer: number): string =>
    formatNumber(zOf(layer), {
      minimumFractionDigits: 2,
      maximumFractionDigits: 2,
    });
  const valueText = (layer: number): string =>
    t('slicer.preview.layerValue', {
      layer: formatNumber(layer + 1),
      count: formatNumber(count),
      z: height(layer),
    });
</script>

<div
  class="slider grid h-full justify-items-end select-none"
  data-part="layer-slider"
  {@attach wheel}
>
  <div
    bind:this={track}
    class="track relative h-full w-touch-target touch-none"
    data-disabled={disabled ? '' : undefined}
    {@attach pointer}
  >
    <span class="rail absolute inset-y-0 w-1 bg-muted" aria-hidden="true"
    ></span>
    <span
      class="range absolute w-1 bg-primary"
      style="--from: {share(bottom)}; --to: {share(top)}"
      aria-hidden="true"
    ></span>
    {#each [{ handle: 'top', layer: top }, { handle: 'bottom', layer: bottom }] as const as one (one.handle)}
      <span
        class="handle absolute flex items-center justify-end outline-none"
        style="--at: {share(one.layer)}"
        role="slider"
        tabindex={disabled ? -1 : 0}
        aria-orientation="vertical"
        aria-label={t(
          one.handle === 'top'
            ? 'slicer.preview.topLayer'
            : 'slicer.preview.bottomLayer',
        )}
        aria-valuemin={1}
        aria-valuemax={Math.max(1, count)}
        aria-valuenow={one.layer + 1}
        aria-valuetext={valueText(one.layer)}
        aria-disabled={disabled}
        data-handle={one.handle}
        onkeydown={(event) => {
          keyed(one.handle, event);
        }}
      >
        <span
          class="me-1 flex gap-1.5 border border-border bg-card px-1.5 py-0.5 font-mono text-xs whitespace-nowrap text-foreground"
          data-part="layer-label"
        >
          <span>{formatNumber(one.layer + 1)}</span>
          <span class="text-muted-foreground">{height(one.layer)}</span>
        </span>
        <span
          class="thumb block size-4 shrink-0 border-2 border-primary"
          data-handle={one.handle}
        ></span>
      </span>
    {/each}
  </div>
</div>

<style>
  .rail,
  .range {
    inset-inline-end: calc((var(--spacing-touch-target) - 0.25rem) / 2);
  }

  .range {
    inset-block-start: calc((1 - var(--to)) * 100%);
    inset-block-end: calc(var(--from) * 100%);
  }

  /* The handle's centre sits on its layer: the track runs from the top
     layer's centre at the top to the first layer's at the bottom. */
  .handle {
    inset-inline-end: 0;
    inset-block-end: calc(var(--at) * 100%);
    min-inline-size: var(--spacing-touch-target);
    block-size: var(--spacing-touch-target);
    padding-inline-end: calc((var(--spacing-touch-target) - 1rem) / 2);
    translate: 0 50%;
  }

  .thumb[data-handle='top'] {
    background-color: var(--color-primary);
  }

  .thumb[data-handle='bottom'] {
    background-color: var(--color-card);
  }

  .handle:focus-visible .thumb {
    outline: 2px solid var(--color-ring);
    outline-offset: 2px;
  }

  .track[data-disabled] {
    opacity: 0.5;
  }
</style>
