<script module lang="ts">
  import { defineMeta } from '@storybook/addon-svelte-csf';

  import { t } from '../../test/fakes';
  import { valuesOf } from '../../test/presets';
  import SettingsDrawer from './settings-drawer.svelte';

  const values = (() => {
    const both = valuesOf({
      printer: 'vendor:Prusa CORE One HF0.4 nozzle',
      print: 'vendor:0.20mm SPEED @COREONE',
      filament: 'vendor:Prusament PLA @COREONE',
    });
    return { ...both.print, ...both.filament, perimeters: '4' };
  })();

  const { Story } = defineMeta({
    title: 'Server slicing/SettingsDrawer',
    component: SettingsDrawer,
    args: {
      id: 'settings',
      mode: 'simple',
      values,
      modified: new Set(['perimeters']),
      extruders: 1,
      t,
      onMode: () => undefined,
      onChange: () => undefined,
      onResetAll: () => undefined,
      onClose: () => undefined,
    },
  });
</script>

{#snippet presets()}
  <p class="text-sm text-muted-foreground">Preset pickers</p>
{/snippet}
{#snippet simple()}
  <p class="text-sm text-muted-foreground">The five Simple settings</p>
{/snippet}

<Story name="Simple" args={{ presets, simple }} />
<Story name="Advanced" args={{ presets, simple, mode: 'advanced' }} />
<Story name="Expert" args={{ presets, simple, mode: 'expert' }} />
<Story
  name="On a phone"
  args={{ presets, simple, mode: 'expert', narrow: true }}
/>
<Story
  name="Nothing changed"
  args={{ presets, simple, mode: 'advanced', modified: new Set() }}
/>
