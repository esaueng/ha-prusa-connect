<!--
  The settings of the object or the modifier selected, over the profile the
  plate slices with. Each setting it changes is one row with its value and a
  button that gives it back to the profile. A setting from the offered list
  is added below them. An object adds modifiers here too, and a modifier
  shows where it stands.
-->
<script lang="ts">
  import { Plus, RotateCcw } from '@lucide/svelte';
  import {
    Button,
    DropdownMenu,
    DropdownMenuContent,
    DropdownMenuGroup,
    DropdownMenuItem,
    DropdownMenuLabel,
    DropdownMenuSeparator,
    DropdownMenuTrigger,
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
    type SettingDefinition,
    settingsFor,
    shownSettings,
  } from '../../plate/object-settings';
  import { MODIFIER_SHAPES, MODIFIER_TYPES } from '../../plate/part';
  import type { Plate, SettingTarget } from '../../plate/plate.svelte';
  import type { ProfileSettings } from '../../plate/print-settings';
  import { ModifierBox } from '../modifier-box';

  let {
    plate,
    profile,
    t,
  }: {
    plate: Plate;
    /** What the plate's profile prints with, for a setting's first value. */
    profile: ProfileSettings | undefined;
    t: Translate;
  } = $props();

  const id = $props.id();

  const part = $derived.by(() => {
    const chosen = plate.modifier;
    if (chosen) return plate.parts.find((one) => one.id === chosen.part);
    if (plate.selected.length !== 1) return undefined;
    return plate.parts.find((one) => one.id === plate.selected[0]);
  });
  const modifier = $derived(
    plate.modifier && part
      ? part.modifiers.find((one) => one.id === plate.modifier?.modifier)
      : undefined,
  );
  const target = $derived.by((): SettingTarget | undefined => {
    if (!part) return undefined;
    return modifier
      ? { part: part.id, modifier: modifier.id }
      : { part: part.id };
  });
  /** A modifier of another type than ParameterModifier changes no setting. */
  const takesSettings = $derived(
    !modifier || modifier.type === 'ParameterModifier',
  );
  const shown = $derived(
    shownSettings(modifier?.settings ?? part?.settings ?? {}, !!modifier),
  );
  const addable = $derived(
    settingsFor(!!modifier).filter(
      (definition) =>
        !shown.known.some((one) => one.definition.id === definition.id),
    ),
  );

  const valueText = (definition: SettingDefinition, value: string): string =>
    t(`slicer.objects.${definition.id}.${value}`);

  /** Applies a typed number; one the plate refuses puts the shown one back. */
  const typed = (event: Event, definition: SettingDefinition): void => {
    if (!(event.currentTarget instanceof HTMLInputElement) || !target) return;
    const input = event.currentTarget;
    if (Number.isFinite(input.valueAsNumber) && input.validity.valid)
      plate.setSetting(target, definition.id, input.valueAsNumber);
    const now = shownSettings(
      modifier?.settings ?? part?.settings ?? {},
      !!modifier,
    ).known.find((one) => one.definition.id === definition.id);
    input.value = String(now?.value ?? '');
  };
</script>

<section
  class="grid content-start gap-3 border-t border-border p-3"
  aria-labelledby="{id}-title"
  data-part="object-settings"
>
  {#if !part || !target}
    <p class="text-sm text-muted-foreground">
      {t('slicer.objects.chooseOne')}
    </p>
  {:else}
    <header class="grid gap-0.5">
      <h2 id="{id}-title" class="truncate text-sm font-semibold">
        {modifier?.name ?? part.name}
      </h2>
      <p class="text-xs text-muted-foreground">
        {modifier
          ? t('slicer.objects.modifierOf', { object: part.name })
          : t('slicer.objects.overProfile')}
      </p>
    </header>

    {#if modifier}
      <ModifierBox {plate} {part} {modifier} {t} />
    {/if}

    {#if takesSettings}
      {#if shown.known.length > 0 || shown.other.length > 0}
        <ul class="grid gap-2" aria-label={t('slicer.objects.settings')}>
          {#each shown.known as { definition, value } (definition.id)}
            {@const input = definition.input}
            <li class="flex items-end gap-1">
              <div class="grid min-w-0 flex-1 gap-1">
                <Label for="{id}-{definition.id}"
                  >{t(`slicer.objects.setting.${definition.id}`)}</Label
                >
                {#if input.kind === 'number'}
                  <div class="flex items-center gap-2">
                    <Input
                      id="{id}-{definition.id}"
                      type="number"
                      min={input.min}
                      max={input.max}
                      step={input.step}
                      {value}
                      onchange={(event: Event) => {
                        typed(event, definition);
                      }}
                    />
                    {#if input.unit}
                      <span class="text-xs text-muted-foreground"
                        >{input.unit}</span
                      >
                    {/if}
                  </div>
                {:else}
                  <Select
                    value={String(value)}
                    onValueChange={(next: string) => {
                      plate.setSetting(target, definition.id, next);
                    }}
                  >
                    <SelectTrigger id="{id}-{definition.id}" class="w-full">
                      <SelectValue
                        >{valueText(definition, String(value))}</SelectValue
                      >
                    </SelectTrigger>
                    <SelectContent>
                      {#each input.values as choice (choice)}
                        <SelectItem
                          value={choice}
                          label={valueText(definition, choice)}
                          >{valueText(definition, choice)}</SelectItem
                        >
                      {/each}
                    </SelectContent>
                  </Select>
                {/if}
              </div>
              <Button
                variant="ghost"
                size="icon-sm"
                label={t('slicer.objects.useProfile', {
                  setting: t(`slicer.objects.setting.${definition.id}`),
                })}
                onclick={() => {
                  plate.removeSettings(target, definition.keys);
                }}><RotateCcw /></Button
              >
            </li>
          {/each}
          {#each shown.other as [key, value] (key)}
            <li class="flex items-center gap-1">
              <code class="min-w-0 flex-1 truncate text-xs"
                >{key} = {value}</code
              >
              <Button
                variant="ghost"
                size="icon-sm"
                label={t('slicer.objects.useProfile', { setting: key })}
                onclick={() => {
                  plate.removeSettings(target, [key]);
                }}><RotateCcw /></Button
              >
            </li>
          {/each}
        </ul>
      {:else}
        <p class="text-sm text-muted-foreground">
          {t('slicer.objects.noSettings')}
        </p>
      {/if}

      {#if addable.length > 0}
        <Select
          value=""
          onValueChange={(next: string) => {
            const definition = addable.find((one) => one.id === next);
            if (definition)
              plate.setSetting(
                target,
                definition.id,
                definition.initial(profile),
              );
          }}
        >
          <SelectTrigger
            class="w-full"
            aria-label={t('slicer.objects.addSetting')}
            data-part="add-setting"
          >
            <SelectValue>{t('slicer.objects.addSetting')}</SelectValue>
          </SelectTrigger>
          <SelectContent>
            {#each addable as definition (definition.id)}
              <SelectItem
                value={definition.id}
                label={t(`slicer.objects.setting.${definition.id}`)}
                >{t(`slicer.objects.setting.${definition.id}`)}</SelectItem
              >
            {/each}
          </SelectContent>
        </Select>
      {/if}
    {:else}
      <p class="text-sm text-muted-foreground">
        {t(`slicer.objects.typeNote.${modifier?.type ?? 'ParameterModifier'}`)}
      </p>
    {/if}

    {#if !modifier}
      <DropdownMenu>
        <DropdownMenuTrigger>
          {#snippet child({ props })}
            <Button
              {...props}
              variant="secondary"
              size="sm"
              data-part="add-modifier"
              ><Plus aria-hidden="true" />{t(
                'slicer.objects.addModifier',
              )}</Button
            >
          {/snippet}
        </DropdownMenuTrigger>
        <DropdownMenuContent align="start">
          {#each MODIFIER_TYPES as type, at (type)}
            {#if at > 0}<DropdownMenuSeparator />{/if}
            <DropdownMenuGroup>
              <DropdownMenuLabel
                >{t(`slicer.objects.type.${type}`)}</DropdownMenuLabel
              >
              {#each MODIFIER_SHAPES as shape (shape)}
                <DropdownMenuItem
                  onSelect={() => {
                    plate.addModifier(part.id, type, shape);
                  }}>{t(`slicer.objects.shape.${shape}`)}</DropdownMenuItem
                >
              {/each}
            </DropdownMenuGroup>
          {/each}
        </DropdownMenuContent>
      </DropdownMenu>
    {/if}
  {/if}
</section>
