<script module lang="ts">
  import { defineMeta } from '@storybook/addon-svelte-csf';

  import { t } from '../../test/fakes';
  import SettingsToggle from './settings-toggle.svelte';

  const { Story } = defineMeta({
    title: 'Server slicing/SettingsToggle',
    component: SettingsToggle,
    args: {
      open: false,
      controls: 'settings',
      summary: '0.2 mm · PLA · 15 %',
      t,
      onToggle: () => undefined,
    },
  });
</script>

<Story name="Closed" />
<Story name="Open" args={{ open: true }} />
