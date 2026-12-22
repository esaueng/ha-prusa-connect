<!--
  What a camera's picture is right now: live, on its way, or how old. It sits
  in the picture's top corner on every player.

  A picture of a few seconds ago reads as "Just now", so the words do not
  flicker with every new still.
-->
<script lang="ts">
  import CameraOffIcon from '@lucide/svelte/icons/camera-off';

  import { formatRelative, t } from '../../i18n';
  import { Badge, Spinner } from '../../primitives';
  import type { CameraState } from './state';

  let { state }: { state: Exclude<CameraState, { kind: 'none' }> } = $props();

  const SECOND = 1000;
  const MINUTE = 60 * SECOND;
  const HOUR = 60 * MINUTE;
  const DAY = 24 * HOUR;

  const JUST_NOW = 6 * SECOND;

  const ago = (ageMs: number): string => {
    if (ageMs < MINUTE) {
      return formatRelative(-Math.floor(ageMs / SECOND), 'second', 'narrow');
    }
    if (ageMs < HOUR) {
      return formatRelative(-Math.floor(ageMs / MINUTE), 'minute', 'narrow');
    }
    if (ageMs < DAY) {
      return formatRelative(-Math.floor(ageMs / HOUR), 'hour', 'narrow');
    }

    return formatRelative(-Math.floor(ageMs / DAY), 'day', 'narrow');
  };

  const text = $derived.by(() => {
    switch (state.kind) {
      case 'live':
        return t('camera.state.live');
      case 'connecting':
        return t('camera.state.connecting');
      case 'reconnecting':
        return t('camera.state.reconnecting');
      case 'silent':
        return t('camera.state.silent', { ago: ago(state.ageMs) });
      case 'taken':
        return state.ageMs < JUST_NOW
          ? t('camera.state.now')
          : ago(state.ageMs);
    }
  });
</script>

<Badge
  variant="overlay"
  data-part="camera-state"
  data-state={state.kind}
  class="max-w-full tabular-nums"
>
  {#if state.kind === 'live'}
    <span class="size-2 shrink-0 rounded-full bg-destructive" aria-hidden="true"
    ></span>
  {:else if state.kind === 'silent'}
    <CameraOffIcon aria-hidden="true" class="shrink-0" />
  {:else if state.kind !== 'taken'}
    <Spinner tone="inherit" />
  {/if}
  <span class="min-w-0 truncate" title={text}>{text}</span>
</Badge>
