<!--
  The three switches of a printer. The first two are choices this module keeps.
  The third is a grant on the printer: it lets the module operate the printer,
  so only a person who administers the printer may write it (ADR-20261119-fet).

  Each control is bound to what the server said and not to the last press, so a
  change the server refuses is never shown as made.
-->
<script lang="ts">
  import {
    SettingsPane,
    SettingsRow,
    Switch,
    ToggleGroup,
    ToggleGroupItem,
  } from '@prusa/connect-ui/primitives';

  import type { Choices, Printer } from '../api';
  import { heldHost } from '../host';

  let {
    view,
    mayAdminister,
    stillPauses,
    disabled,
    onchoose,
    onpause,
  }: {
    view: Printer;
    mayAdminister: boolean;
    /** The pause was taken back and another grant still allows it. */
    stillPauses: boolean;
    disabled: boolean;
    onchoose: (changed: Partial<Choices>) => void;
    onpause: (on: boolean) => void;
  } = $props();

  const t = heldHost().t;
  const uid = $props.id();

  const LEVELS = ['low', 'normal', 'high'] as const;
  const fixed = $derived(disabled || !view.may_change);
</script>

<SettingsPane title={t('spaghetti.choices.title')} edged>
  <div
    class="flex flex-col gap-section-gap p-panel-padding-mobile @lg/pane:p-panel-padding"
  >
    <SettingsRow
      id="{uid}-enabled"
      layout="switch"
      label={t('spaghetti.choices.enabled')}
      description={t('spaghetti.choices.enabledHint')}
    >
      {#snippet control()}
        <Switch
          bind:checked={
            () => view.enabled,
            (enabled) => {
              onchoose({ enabled });
            }
          }
          disabled={fixed}
          aria-labelledby="{uid}-enabled-label"
          aria-describedby="{uid}-enabled-description"
        />
      {/snippet}
    </SettingsRow>
    <SettingsRow
      id="{uid}-sensitivity"
      layout="switch"
      label={t('spaghetti.choices.sensitivity')}
      description={t('spaghetti.choices.sensitivityHint')}
    >
      {#snippet control()}
        <ToggleGroup
          type="single"
          size="sm"
          bind:value={
            () => view.sensitivity,
            (picked) => {
              const sensitivity = LEVELS.find((level) => level === picked);
              if (sensitivity !== undefined) onchoose({ sensitivity });
            }
          }
          disabled={fixed}
          aria-labelledby="{uid}-sensitivity-label"
          aria-describedby="{uid}-sensitivity-description"
        >
          {#each LEVELS as level (level)}
            <ToggleGroupItem value={level}>
              {t(`spaghetti.choices.${level}`)}
            </ToggleGroupItem>
          {/each}
        </ToggleGroup>
      {/snippet}
    </SettingsRow>
    <SettingsRow
      id="{uid}-pause"
      layout="switch"
      label={t('spaghetti.choices.pause')}
      description={mayAdminister
        ? t('spaghetti.choices.pauseHint')
        : t('spaghetti.choices.pauseAdministrator')}
    >
      {#snippet control()}
        <Switch
          bind:checked={() => view.pauses, onpause}
          disabled={disabled || !mayAdminister}
          aria-labelledby="{uid}-pause-label"
          aria-describedby="{uid}-pause-description"
        />
      {/snippet}
    </SettingsRow>
    {#if stillPauses}
      <p class="text-sm text-warning-text" role="status">
        {t('spaghetti.choices.stillPauses')}
      </p>
    {/if}
    {#if !view.may_change}
      <p class="text-sm text-muted-foreground">
        {t('spaghetti.choices.viewer')}
      </p>
    {/if}
  </div>
</SettingsPane>
