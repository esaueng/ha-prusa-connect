<!--
  Where one modifier stands and how large it is, in millimetres, and what it
  does. The centre is measured from the middle of the object's footprint and
  from its lowest point, so a modifier keeps its place when the object moves.
-->
<script lang="ts">
  import {
    Input,
    Label,
    Select,
    SelectContent,
    SelectItem,
    SelectTrigger,
    SelectValue,
  } from '@prusa/connect-ui/primitives';

  import type { Translate } from '../../api';
  import {
    boxOf,
    MODIFIER_SIZE_MM,
    type ModifierBox,
  } from '../../plate/modifiers';
  import { MODIFIER_TYPES, type Modifier, type Part } from '../../plate/part';
  import type { Plate } from '../../plate/plate.svelte';

  let {
    plate,
    part,
    modifier,
    t,
  }: {
    plate: Plate;
    part: Part;
    modifier: Modifier;
    t: Translate;
  } = $props();

  const id = $props.id();
  const box = $derived(boxOf(part, modifier.matrix, modifier.geometry));
  const ref = $derived({ part: part.id, modifier: modifier.id });

  const FIELDS = [
    { key: 'x', size: false },
    { key: 'y', size: false },
    { key: 'z', size: false },
    { key: 'width', size: true },
    { key: 'depth', size: true },
    { key: 'height', size: true },
  ] as const satisfies readonly { key: keyof ModifierBox; size: boolean }[];

  /** Applies a typed value; one the plate refuses puts the shown one back. */
  const typed = (event: Event, key: keyof ModifierBox): void => {
    if (!(event.currentTarget instanceof HTMLInputElement)) return;
    const input = event.currentTarget;
    if (Number.isFinite(input.valueAsNumber) && input.validity.valid)
      plate.placeModifier(ref, { ...box, [key]: input.valueAsNumber });
    input.value = String(boxOf(part, modifier.matrix, modifier.geometry)[key]);
  };
</script>

<div class="grid gap-3" data-part="modifier-box">
  <div class="grid gap-1">
    <Label for="{id}-type">{t('slicer.objects.modifierType')}</Label>
    <Select
      value={modifier.type}
      onValueChange={(value: string) => {
        const type = MODIFIER_TYPES.find((one) => one === value);
        if (type) plate.retypeModifier(ref, type);
      }}
    >
      <SelectTrigger id="{id}-type" class="w-full">
        <SelectValue>{t(`slicer.objects.type.${modifier.type}`)}</SelectValue>
      </SelectTrigger>
      <SelectContent>
        {#each MODIFIER_TYPES as type (type)}
          <SelectItem value={type} label={t(`slicer.objects.type.${type}`)}
            >{t(`slicer.objects.type.${type}`)}</SelectItem
          >
        {/each}
      </SelectContent>
    </Select>
  </div>

  <fieldset class="grid grid-cols-3 gap-2">
    <legend class="mbe-1 text-xs text-muted-foreground"
      >{t('slicer.objects.boxNote')}</legend
    >
    {#each FIELDS as field (field.key)}
      <div class="grid gap-1">
        <Label for="{id}-{field.key}"
          >{t(`slicer.objects.box.${field.key}`)}</Label
        >
        <Input
          id="{id}-{field.key}"
          type="number"
          step="any"
          min={field.size ? MODIFIER_SIZE_MM.min : undefined}
          max={field.size ? MODIFIER_SIZE_MM.max : undefined}
          value={box[field.key]}
          onchange={(event: Event) => {
            typed(event, field.key);
          }}
        />
      </div>
    {/each}
  </fieldset>
</div>
