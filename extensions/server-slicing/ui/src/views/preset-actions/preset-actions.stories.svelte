<script module lang="ts">
  import { defineMeta } from '@storybook/addon-svelte-csf';

  import { t } from '../../test/fakes';
  import PresetActions from './preset-actions.svelte';

  const { Story } = defineMeta({
    title: 'Server slicing/PresetActions',
    component: PresetActions,
    args: {
      section: 'print',
      ownName: undefined,
      changed: 2,
      t,
      onSaveAs: () => Promise.resolve(undefined),
      onSave: () => undefined,
      onRename: () => Promise.resolve(undefined),
      onDelete: () => undefined,
      onReset: () => undefined,
    },
  });
</script>

<Story name="Vendor preset" />
<Story name="Own preset" args={{ ownName: 'Strong walls' }} />
<Story name="Nothing changed" args={{ changed: 0 }} />
<Story name="Filament" args={{ section: 'filament' }} />
