<!--
  The typed place, turn and size of the one selected object, a small panel at
  the edge of the 3D view, as PrusaSlicer's object manipulation fields: where
  the middle of its footprint stands and how high it is lifted, a turn by so
  many degrees about an axis of the bed, and its scale along its own axes in
  percent or in millimetres, the same on every axis or not, and a mirror
  across an axis of the bed. A value the plate
  refuses puts the shown one back. Closed, the panel is its title alone, so
  it leaves a narrow plate in view.
-->
<script lang="ts">
  import { ChevronDown, ChevronUp } from '@lucide/svelte';
  import {
    Button,
    Label,
    Input,
    Switch,
    ToggleGroup,
    ToggleGroupItem,
  } from '@prusa/connect-ui/primitives';

  import type { Translate } from '../../api';
  import type { Part } from '../../plate/part';
  import { type Plate, SCALE_PERCENT } from '../../plate/plate.svelte';
  import { AXES, type Axis, sizeAlongAxes } from '../../plate/transforms';

  let {
    plate,
    open,
    t,
    onToggle,
  }: {
    /** The panel changes the object of the plate being edited. */
    plate: Plate;
    /** The fields are shown, not only the title. */
    open: boolean;
    t: Translate;
    onToggle: () => void;
  } = $props();

  const id = $props.id();
  /** The scale is typed the same on every axis. */
  let uniform = $state(true);
  let unit = $state<'percent' | 'mm'>('percent');

  /** A value as the fields show it: to a hundredth, never -0. */
  const shown = (value: number): number => Math.round(value * 100) / 100 || 0;

  const editing = $derived(plate.parts.find((one) => one.id === plate.editing));
  /** The sizes of the edited part's mesh along its own axes, in mm. */
  const sizes = $derived(editing ? sizeAlongAxes(editing) : undefined);

  /** The typed number of a field, or undefined when it is not one. */
  const typed = (event: Event): number | undefined => {
    if (!(event.currentTarget instanceof HTMLInputElement)) return undefined;
    const input = event.currentTarget;
    return Number.isFinite(input.valueAsNumber) && input.validity.valid
      ? input.valueAsNumber
      : undefined;
  };

  /** Puts back what the field shows once the plate has taken a value or not. */
  const settle = (event: Event, value: number | string): void => {
    if (event.currentTarget instanceof HTMLInputElement)
      event.currentTarget.value = String(value);
  };

  const placed = (part: Part, axis: Axis, event: Event): void => {
    const value = typed(event);
    if (value !== undefined) plate.place(part.id, { [axis]: value });
    settle(event, shown((editing ?? part)[axis]));
  };

  const turned = (axis: Axis, event: Event): void => {
    const value = typed(event);
    if (value !== undefined) plate.turn(axis, value);
    // The turn is made once; the field is ready for the next one.
    settle(event, 0);
  };

  /**
   * A typed scale or size of one axis. Uniform, the other two axes take the
   * same ratio, so the part keeps its proportions.
   */
  const scaled = (part: Part, axis: Axis, event: Event): void => {
    const value = typed(event);
    const at = AXES.indexOf(axis);
    const scale = part.scales[at] ?? 100;
    const size = sizeAlongAxes(part)[at] ?? 0;
    if (value !== undefined && value > 0) {
      const ratio = unit === 'percent' ? value / scale : value / (size || 1);
      const scales = part.scales.map((one, other) =>
        uniform || other === at ? one * ratio : one,
      );
      plate.stretch(part.id, [
        scales[0] ?? 100,
        scales[1] ?? 100,
        scales[2] ?? 100,
      ]);
    }
    const now = editing ?? part;
    settle(
      event,
      shown(
        unit === 'percent'
          ? (now.scales[at] ?? 100)
          : (sizeAlongAxes(now)[at] ?? 0),
      ),
    );
  };
</script>

{#if editing}
  {@const part = editing}
  <section
    class="grid max-w-full gap-3 border border-border bg-card p-1 text-sm"
    class:w-72={open}
    aria-label={t('slicer.transform.title')}
    data-part="transform-panel"
    data-open={open}
  >
    <Button
      variant="ghost"
      size="sm"
      class="justify-between"
      aria-expanded={open}
      aria-controls="{id}-fields"
      onclick={onToggle}
      >{t('slicer.transform.title')}
      {#if open}<ChevronUp aria-hidden="true" />{:else}<ChevronDown
          aria-hidden="true"
        />{/if}</Button
    >
    <div id="{id}-fields" class="grid gap-3 px-2 pb-2" hidden={!open}>
      <fieldset class="grid gap-1">
        <legend class="mb-1 text-xs text-muted-foreground"
          >{t('slicer.transform.position')}</legend
        >
        <div class="grid grid-cols-3 gap-2">
          {#each AXES as axis (axis)}
            <div class="grid gap-0.5">
              <Label for="{id}-place-{axis}"
                >{t(`slicer.transform.axis.${axis}`)}</Label
              >
              <Input
                id="{id}-place-{axis}"
                type="number"
                step="any"
                min={axis === 'z' ? 0 : undefined}
                aria-label={t(`slicer.transform.place.${axis}`)}
                value={shown(part[axis])}
                onchange={(event: Event) => {
                  placed(part, axis, event);
                }}
              />
            </div>
          {/each}
        </div>
      </fieldset>

      <fieldset class="grid gap-1">
        <legend class="mb-1 text-xs text-muted-foreground"
          >{t('slicer.transform.rotate')}</legend
        >
        <div class="grid grid-cols-3 gap-2">
          {#each AXES as axis (axis)}
            <div class="grid gap-0.5">
              <Label for="{id}-turn-{axis}"
                >{t(`slicer.transform.axis.${axis}`)}</Label
              >
              <Input
                id="{id}-turn-{axis}"
                type="number"
                step="any"
                aria-label={t(`slicer.transform.turn.${axis}`)}
                value={0}
                onchange={(event: Event) => {
                  turned(axis, event);
                }}
              />
            </div>
          {/each}
        </div>
        <p class="text-xs text-muted-foreground">
          {t('slicer.transform.rotateNote')}
        </p>
      </fieldset>

      <fieldset class="grid gap-2">
        <legend class="mb-1 text-xs text-muted-foreground"
          >{t('slicer.transform.scale')}</legend
        >
        <div class="flex items-center justify-between gap-2">
          <ToggleGroup
            type="single"
            size="sm"
            value={unit}
            aria-label={t('slicer.transform.unit')}
            data-part="transform-unit"
            onValueChange={(value: string) => {
              if (value === 'percent' || value === 'mm') unit = value;
            }}
          >
            <ToggleGroupItem value="percent">%</ToggleGroupItem>
            <ToggleGroupItem value="mm">mm</ToggleGroupItem>
          </ToggleGroup>
          <div class="flex items-center gap-2">
            <Label for="{id}-uniform">{t('slicer.transform.uniform')}</Label>
            <Switch
              id="{id}-uniform"
              size="sm"
              checked={uniform}
              onCheckedChange={(checked: boolean) => {
                uniform = checked;
              }}
            />
          </div>
        </div>
        <div class="grid grid-cols-3 gap-2">
          {#each AXES as axis, at (axis)}
            <div class="grid gap-0.5">
              <Label for="{id}-scale-{axis}"
                >{t(`slicer.transform.axis.${axis}`)}</Label
              >
              <Input
                id="{id}-scale-{axis}"
                type="number"
                step="any"
                min={unit === 'percent' ? SCALE_PERCENT.min : 0}
                max={unit === 'percent' ? SCALE_PERCENT.max : undefined}
                aria-label={t(
                  unit === 'percent'
                    ? `slicer.transform.scaleAxis.${axis}`
                    : `slicer.transform.sizeAxis.${axis}`,
                )}
                value={shown(
                  unit === 'percent'
                    ? (part.scales[at] ?? 100)
                    : (sizes?.[at] ?? 0),
                )}
                onchange={(event: Event) => {
                  scaled(part, axis, event);
                }}
              />
            </div>
          {/each}
        </div>
        <p class="text-xs text-muted-foreground">
          {t('slicer.transform.scaleNote')}
        </p>
      </fieldset>

      <div class="flex items-center gap-2" data-part="transform-mirror">
        <span class="text-xs text-muted-foreground"
          >{t('slicer.transform.mirror')}</span
        >
        {#each AXES as axis (axis)}
          <Button
            variant="secondary"
            size="sm"
            aria-label={t(`slicer.transform.mirrorAxis.${axis}`)}
            onclick={() => {
              plate.mirror(axis);
            }}>{t(`slicer.transform.axis.${axis}`)}</Button
          >
        {/each}
      </div>
    </div>
  </section>
{/if}
