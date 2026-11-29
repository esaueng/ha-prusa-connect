<!--
  The Cut tool's panel at the edge of the 3D view, as PrusaSlicer's cut tool:
  the height of the plane over the bed, which a drag of the plane in the view
  also sets, its tilt about X and Y, which sides stay, whether the upper part
  is laid on its cut face, and Cut. The cut faces are closed, so each part
  stays a solid the slicer can print.
-->
<script lang="ts">
  import { Scissors } from '@lucide/svelte';
  import {
    Button,
    Input,
    Label,
    Switch,
    ToggleGroup,
    ToggleGroupItem,
  } from '@prusa/connect-ui/primitives';

  import type { Translate } from '../../api';
  import { CUT_TILT, type CutPlane } from '../../plate/cut-plane.svelte';
  import { CUT_KEEPS, type Plate } from '../../plate/plate.svelte';

  let {
    plate,
    plane,
    t,
    onCut,
  }: {
    /** The panel cuts the object of the plate being edited. */
    plate: Plate;
    plane: CutPlane;
    t: Translate;
    onCut: () => void;
  } = $props();

  const part = $derived(plate.parts.find((one) => one.id === plate.editing));

  const id = $props.id();

  /** A value as the fields show it: to a hundredth, never -0. */
  const shown = (value: number): number => Math.round(value * 100) / 100 || 0;

  /** Takes a typed value, and puts the shown one back when it is refused. */
  const typed = (
    event: Event,
    set: (value: number) => void,
    now: () => number,
  ): void => {
    if (!(event.currentTarget instanceof HTMLInputElement)) return;
    const input = event.currentTarget;
    if (Number.isFinite(input.valueAsNumber) && input.validity.valid)
      set(input.valueAsNumber);
    input.value = String(shown(now()));
  };
</script>

{#if part}
  {@const target = part}
  <section
    class="grid w-72 max-w-full gap-3 border border-border bg-card p-3 text-sm"
    aria-label={t('slicer.cut.title')}
    data-part="cut-panel"
  >
    <p class="font-medium text-foreground">{t('slicer.cut.title')}</p>

    <div class="grid gap-1">
      <Label for="{id}-height">{t('slicer.cut.height')}</Label>
      <Input
        id="{id}-height"
        type="number"
        step="any"
        min="0"
        value={shown(plane.heightFor(target))}
        onchange={(event: Event) => {
          typed(
            event,
            (value) => {
              plane.setHeight(target, value);
            },
            () => plane.heightFor(target),
          );
        }}
      />
      <p class="text-xs text-muted-foreground">{t('slicer.cut.dragNote')}</p>
    </div>

    <div class="grid grid-cols-2 gap-2">
      <div class="grid gap-1">
        <Label for="{id}-tilt-x">{t('slicer.cut.tiltX')}</Label>
        <Input
          id="{id}-tilt-x"
          type="number"
          step="any"
          min={CUT_TILT.min}
          max={CUT_TILT.max}
          value={shown(plane.tiltX)}
          onchange={(event: Event) => {
            typed(
              event,
              (value) => {
                plane.tiltX = value;
              },
              () => plane.tiltX,
            );
          }}
        />
      </div>
      <div class="grid gap-1">
        <Label for="{id}-tilt-y">{t('slicer.cut.tiltY')}</Label>
        <Input
          id="{id}-tilt-y"
          type="number"
          step="any"
          min={CUT_TILT.min}
          max={CUT_TILT.max}
          value={shown(plane.tiltY)}
          onchange={(event: Event) => {
            typed(
              event,
              (value) => {
                plane.tiltY = value;
              },
              () => plane.tiltY,
            );
          }}
        />
      </div>
    </div>

    <div class="grid gap-1">
      <span class="text-xs text-muted-foreground" id="{id}-keep"
        >{t('slicer.cut.keep')}</span
      >
      <ToggleGroup
        type="single"
        size="sm"
        value={plane.keep}
        aria-labelledby="{id}-keep"
        data-part="cut-keep"
        onValueChange={(value: string) => {
          const keep = CUT_KEEPS.find((one) => one === value);
          if (keep) plane.keep = keep;
        }}
      >
        {#each CUT_KEEPS as keep (keep)}
          <ToggleGroupItem value={keep}
            >{t(`slicer.cut.keeps.${keep}`)}</ToggleGroupItem
          >
        {/each}
      </ToggleGroup>
    </div>

    <div class="flex items-center justify-between gap-2">
      <Label for="{id}-lay">{t('slicer.cut.layAbove')}</Label>
      <Switch
        id="{id}-lay"
        size="sm"
        checked={plane.layAbove}
        disabled={plane.keep === 'below'}
        onCheckedChange={(checked: boolean) => {
          plane.layAbove = checked;
        }}
      />
    </div>

    <Button variant="default" size="sm" data-part="cut-apply" onclick={onCut}
      ><Scissors aria-hidden="true" />{t('slicer.cut.apply')}</Button
    >
  </section>
{/if}
