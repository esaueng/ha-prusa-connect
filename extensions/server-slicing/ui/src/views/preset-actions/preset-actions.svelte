<!--
  What a person does with the print or the filament preset: save the changes
  as a preset of their own, save them into the preset of their own that is
  chosen, rename or delete that preset, or go back to the vendor's preset the
  person's own is made over. A name is asked for in a dialog, which stays
  open while the server answers and shows why a name was not taken. When the
  server could not be reached, the dialog says so and the same name may be
  sent again.
-->
<script lang="ts">
  import { Ellipsis } from '@lucide/svelte';
  import {
    Button,
    ConfirmDialog,
    DropdownMenu,
    DropdownMenuContent,
    DropdownMenuItem,
    DropdownMenuSeparator,
    DropdownMenuTrigger,
    PromptDialog,
  } from '@prusa/connect-ui/primitives';

  import type { Translate } from '../../api';
  import type { PresetRefusal } from '../../plate/user-presets.svelte';
  import type { SettingSection } from '../../settings/types';

  let {
    section,
    ownName,
    changed,
    t,
    onSaveAs,
    onSave,
    onRename,
    onDelete,
    onReset,
  }: {
    section: SettingSection;
    /** The name of the person's own preset that is chosen, if one is. */
    ownName: string | undefined;
    /** How many settings of this preset the plate changes. */
    changed: number;
    t: Translate;
    /** Saves a new preset; answers why it was not saved. */
    onSaveAs: (name: string) => Promise<PresetRefusal | undefined>;
    onSave: () => void;
    onRename: (name: string) => Promise<PresetRefusal | undefined>;
    onDelete: () => void;
    onReset: () => void;
  } = $props();

  let asking = $state<'saveAs' | 'rename'>();
  let name = $state('');
  let refusal = $state<PresetRefusal>();
  let pending = $state(false);
  let deleting = $state(false);

  const ask = (what: 'saveAs' | 'rename'): void => {
    asking = what;
    name = what === 'rename' ? (ownName ?? '') : '';
    refusal = undefined;
  };

  const confirm = async (): Promise<void> => {
    pending = true;
    try {
      const refused = await (asking === 'rename'
        ? onRename(name)
        : onSaveAs(name));
      refusal = refused;
      if (!refused) asking = undefined;
    } finally {
      pending = false;
    }
  };
</script>

<DropdownMenu>
  <DropdownMenuTrigger>
    {#snippet child({ props })}
      <Button
        {...props}
        variant="ghost"
        size="icon-sm"
        label={t(`slicer.presets.actions.${section}`)}
        data-part="preset-actions"><Ellipsis /></Button
      >
    {/snippet}
  </DropdownMenuTrigger>
  <DropdownMenuContent align="end">
    <DropdownMenuItem
      onSelect={() => {
        ask('saveAs');
      }}>{t('slicer.presets.saveAs')}</DropdownMenuItem
    >
    {#if ownName !== undefined}
      <DropdownMenuItem disabled={changed === 0} onSelect={onSave}
        >{t('slicer.presets.save', { name: ownName })}</DropdownMenuItem
      >
      <DropdownMenuItem
        onSelect={() => {
          ask('rename');
        }}>{t('slicer.presets.rename')}</DropdownMenuItem
      >
      <DropdownMenuItem
        onSelect={() => {
          deleting = true;
        }}>{t('slicer.presets.delete')}</DropdownMenuItem
      >
    {/if}
    <DropdownMenuSeparator />
    <DropdownMenuItem
      disabled={ownName === undefined && changed === 0}
      onSelect={onReset}>{t('slicer.presets.reset')}</DropdownMenuItem
    >
  </DropdownMenuContent>
</DropdownMenu>

<PromptDialog
  open={asking !== undefined}
  onOpenChange={(open: boolean) => {
    if (!open) asking = undefined;
  }}
  title={t(
    asking === 'rename'
      ? 'slicer.presets.renameTitle'
      : `slicer.presets.saveAsTitle.${section}`,
  )}
  label={t('slicer.presets.name')}
  value={name}
  onValueChange={(value: string) => {
    name = value;
    refusal = undefined;
  }}
  description={refusal === 'failed'
    ? t('slicer.presets.refused.failed')
    : undefined}
  error={refusal && refusal !== 'failed'
    ? t(`slicer.presets.refused.${refusal}`)
    : undefined}
  {pending}
  confirmLabel={t(
    asking === 'rename' ? 'slicer.presets.rename' : 'slicer.presets.saveAs',
  )}
  onConfirm={() => {
    void confirm();
  }}
/>

<ConfirmDialog
  open={deleting}
  onOpenChange={(open: boolean) => {
    deleting = open;
  }}
  title={t('slicer.presets.deleteTitle', { name: ownName ?? '' })}
  description={t('slicer.presets.deleteDescription')}
  confirmLabel={t('slicer.presets.delete')}
  onConfirm={() => {
    deleting = false;
    onDelete();
  }}
/>
