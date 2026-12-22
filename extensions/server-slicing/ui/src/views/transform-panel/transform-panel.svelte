<!--
  The typed values of the tool in use, a small panel beside the tools, as
  PrusaSlicer's object manipulation fields. Move shows where the middle of
  the selected object's footprint stands and how high it is lifted. Rotate
  turns it by so many degrees about an axis of the bed. Scale sizes it along
  its own axes, in percent or in millimetres, the same on every axis or not,
  and mirrors it across an axis of the bed; with several objects selected it
  is one scale for each of them. A value the plate refuses puts the shown one
  back. Closed, the panel is its title alone, so it leaves a narrow plate in
  view.
-->
<script lang="ts">
  import { ChevronDown, ChevronUp, RotateCw } from '@lucide/svelte';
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
    tool,
    open,
    t,
    onToggle,
  }: {
    /** The panel changes the object of the plate being edited. */
    plate: Plate;
    /** The tool whose values the panel shows. */
    tool: 'move' | 'rotate' | 'scale';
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
  /** Several objects are selected, which only a scale is typed for at once. */
  const several = $derived(plate.selected.length > 1);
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

  /** One scale for every selected object. */
  const scaledAll = (event: Event): void => {
    const value = typed(event);
    if (value !== undefined) plate.scale(value);
    settle(event, plate.selectionScale ?? '');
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

{#snippet axisField(
  name: string,
  axis: Axis,
  label: string,
  value: number,
  change: (event: Event) => void,
  limits: { min?: number | undefined; max?: number | undefined } = {},
)}
  <div class="grid gap-0.5">
    <Label for="{id}-{name}-{axis}">{t(`slicer.transform.axis.${axis}`)}</Label>
    <Input
      id="{id}-{name}-{axis}"
      type="number"
      step="any"
      min={limits.min}
      max={limits.max}
      aria-label={label}
      {value}
      onchange={change}
    />
  </div>
{/snippet}

{#snippet move(part: Part)}
  <fieldset class="grid gap-1">
    <legend class="sr-only">{t('slicer.transform.titles.move')}</legend>
    <div class="grid grid-cols-3 gap-2">
      {#each AXES as axis (axis)}
        {@render axisField(
          'place',
          axis,
          t(`slicer.transform.place.${axis}`),
          shown(part[axis]),
          (event) => {
            placed(part, axis, event);
          },
          { min: axis === 'z' ? 0 : undefined },
        )}
      {/each}
    </div>
  </fieldset>
{/snippet}

{#snippet rotate()}
  <fieldset class="grid gap-2">
    <legend class="sr-only">{t('slicer.transform.titles.rotate')}</legend>
    <div class="grid grid-cols-3 gap-2">
      {#each AXES as axis (axis)}
        {@render axisField(
          'turn',
          axis,
          t(`slicer.transform.turn.${axis}`),
          0,
          (event) => {
            turned(axis, event);
          },
        )}
      {/each}
      {#each AXES as axis (axis)}
        <Button
          variant="secondary"
          size="sm"
          aria-label={t(`slicer.transform.quarter.${axis}`)}
          onclick={() => {
            plate.turn(axis, 90);
          }}><RotateCw aria-hidden="true" />90°</Button
        >
      {/each}
    </div>
    <p class="text-xs text-muted-foreground">
      {t('slicer.transform.rotateNote')}
    </p>
  </fieldset>
{/snippet}

{#snippet scale(part: Part)}
  <fieldset class="grid gap-2">
    <legend class="sr-only">{t('slicer.transform.titles.scale')}</legend>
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
        {@render axisField(
          'scale',
          axis,
          t(
            unit === 'percent'
              ? `slicer.transform.scaleAxis.${axis}`
              : `slicer.transform.sizeAxis.${axis}`,
          ),
          shown(
            unit === 'percent' ? (part.scales[at] ?? 100) : (sizes?.[at] ?? 0),
          ),
          (event) => {
            scaled(part, axis, event);
          },
          unit === 'percent' ? SCALE_PERCENT : { min: 0 },
        )}
      {/each}
    </div>
    <p class="text-xs text-muted-foreground">
      {t('slicer.transform.scaleNote')}
    </p>
  </fieldset>

  <div class="flex items-center gap-2" data-part="transform-mirror">
    <span class="flex-1 text-xs text-muted-foreground"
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
{/snippet}

{#snippet scaleAll()}
  <div class="grid gap-1">
    <Label for="{id}-scale-all">{t('slicer.plate.scale')}</Label>
    <Input
      id="{id}-scale-all"
      type="number"
      step="any"
      min={SCALE_PERCENT.min}
      max={SCALE_PERCENT.max}
      value={plate.selectionScale ?? ''}
      onchange={scaledAll}
    />
    <p class="text-xs text-muted-foreground">
      {t('slicer.transform.scaleAll')}
    </p>
  </div>
{/snippet}

{#if several ? tool === 'scale' : editing}
  <section
    class="grid max-w-full border border-border bg-card p-1 text-sm"
    class:w-80={open}
    aria-label={t(`slicer.transform.titles.${tool}`)}
    data-part="transform-panel"
    data-open={open}
  >
    <Button
      variant="ghost"
      size="sm"
      class="justify-between!"
      aria-expanded={open}
      aria-controls="{id}-fields"
      onclick={onToggle}
      >{t(`slicer.transform.titles.${tool}`)}
      {#if open}<ChevronUp aria-hidden="true" />{:else}<ChevronDown
          aria-hidden="true"
        />{/if}</Button
    >
    <div id="{id}-fields" class="grid gap-3 px-2 pt-1 pb-2" hidden={!open}>
      {#if several}
        {@render scaleAll()}
      {:else if editing}
        {#if tool === 'move'}{@render move(editing)}
        {:else if tool === 'rotate'}{@render rotate()}
        {:else}{@render scale(editing)}{/if}
      {/if}
    </div>
  </section>
{/if}
