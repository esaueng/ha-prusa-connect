<script module lang="ts">
  import { defineMeta } from '@storybook/addon-svelte-csf';

  import { t } from '../../test/fakes';
  import SimpleSettings from './simple-settings.svelte';

  const local = {
    name: 'local',
    label: 'Local files',
    takes: { project: true, stl: true },
  };

  const { Story } = defineMeta({
    title: 'Server slicing/SimpleSettings',
    component: SimpleSettings,
    args: {
      shown: {
        layer_height_mm: 0.2,
        infill_percent: 15,
        walls: 2,
        supports: 'off',
        brim_width_mm: 0,
      },
      presetBrimMM: undefined,
      destinations: [local],
      storage: local,
      t,
      onChange: () => undefined,
      onStorage: () => undefined,
    },
  });
</script>

<Story name="Preset settings" />
<Story
  name="Changed"
  args={{
    shown: {
      layer_height_mm: 0.28,
      infill_percent: 40,
      walls: 4,
      supports: 'everywhere',
      brim_width_mm: 5,
    },
  }}
/>
<Story name="No storage" args={{ destinations: [], storage: undefined }} />
