<!--
  One PrusaSlicer setting of the settings drawer: its label, its value in the
  control its kind takes, its unit, and PrusaSlicer's tooltip. A value changed
  from the preset's carries a marker and a button that gives the preset's
  back. A value the field cannot read is not applied, and the field says so.
-->
<script lang="ts">
  import { Info, RotateCcw } from '@lucide/svelte';
  import {
    Badge,
    Button,
    Input,
    Label,
    Select,
    SelectContent,
    SelectItem,
    SelectTrigger,
    SelectValue,
    Switch,
  } from '@prusa/connect-ui/primitives';

  import type { Translate } from '../../api';
  import { checkedField, choiceKey, firstItem } from '../../settings/fields';
  import type { SettingDefinition } from '../../settings/types';

  let {
    key,
    definition,
    value,
    modified,
    named = false,
    t,
    onChange,
  }: {
    /** The PrusaSlicer key of the setting. */
    key: string;
    definition: SettingDefinition;
    /** The value the job slices with, as PrusaSlicer's config text. */
    value: string | undefined;
    /** The value differs from the preset's. */
    modified: boolean;
    /**
     * The field stands outside its group, as in a search, so it shows the
     * label that names the setting alone.
     */
    named?: boolean;
    t: Translate;
    /** A new value, or undefined to give the preset's back. */
    onChange: (value: string | undefined) => void;
  } = $props();

  const id = $props.id();
  const label = $derived(
    t(
      named && definition.full
        ? `slicer.ps.setting.${key}.full`
        : `slicer.ps.setting.${key}.label`,
    ),
  );
  const shown = $derived(firstItem(value));
  let refused = $state(false);

  const choiceText = (choice: string): string => t(choiceKey(key, choice));

  /** Applies typed text, or keeps the value and marks the field. */
  const typed = (event: Event): void => {
    if (!(event.currentTarget instanceof HTMLInputElement)) return;
    const next = checkedField(definition, event.currentTarget.value);
    refused = next === undefined;
    if (next !== undefined) onChange(next);
  };
</script>

<div
  class="grid gap-1"
  data-part="setting-field"
  data-setting={key}
  data-modified={modified || undefined}
>
  <div class="flex min-w-0 items-center gap-1">
    <Label for="{id}-value" class="min-w-0">{label}</Label>
    {#if definition.tooltip}
      <Button
        variant="ghost"
        size="icon-sm"
        label={t(`slicer.ps.setting.${key}.tooltip`)}
        data-part="setting-help"><Info aria-hidden="true" /></Button
      >
    {/if}
    {#if modified}
      <Badge variant="info" size="sm" data-part="setting-modified"
        >{t('slicer.settings.modified')}</Badge
      >
    {/if}
    <Button
      variant="ghost"
      size="icon-sm"
      class="ms-auto"
      label={t('slicer.settings.reset', { setting: label })}
      disabled={!modified}
      data-part="setting-reset"
      onclick={() => {
        refused = false;
        onChange(undefined);
      }}><RotateCcw aria-hidden="true" /></Button
    >
  </div>
  <div class="flex min-w-0 items-center gap-2">
    {#if definition.kind === 'bool'}
      <Switch
        id="{id}-value"
        checked={shown === '1'}
        onCheckedChange={(on: boolean) => {
          onChange(on ? '1' : '0');
        }}
      />
    {:else if definition.kind === 'enum'}
      <Select
        value={shown ?? ''}
        onValueChange={(next: string) => {
          onChange(next);
        }}
      >
        <SelectTrigger id="{id}-value" class="w-full">
          <SelectValue
            >{shown === undefined ? '' : choiceText(shown)}</SelectValue
          >
        </SelectTrigger>
        <SelectContent>
          {#each definition.choices ?? [] as choice (choice)}
            <SelectItem value={choice} label={choiceText(choice)}
              >{choiceText(choice)}</SelectItem
            >
          {/each}
        </SelectContent>
      </Select>
    {:else}
      <div class="w-32">
        <Input
          id="{id}-value"
          inputmode="decimal"
          value={shown === 'nil' ? '' : (shown ?? '')}
          placeholder={definition.nullable
            ? t('slicer.settings.printerValue')
            : undefined}
          aria-invalid={refused || undefined}
          aria-describedby={refused ? `${id}-refused` : undefined}
          onchange={typed}
        />
      </div>
      {#if definition.unit}
        <span class="min-w-0 text-xs text-muted-foreground"
          >{t(definition.unit)}</span
        >
      {/if}
    {/if}
  </div>
  {#if refused}
    <p id="{id}-refused" class="text-xs text-destructive-text">
      {t('slicer.settings.refused', {
        min: definition.min === undefined ? '' : String(definition.min),
        max: definition.max === undefined ? '' : String(definition.max),
      })}
    </p>
  {/if}
</div>
