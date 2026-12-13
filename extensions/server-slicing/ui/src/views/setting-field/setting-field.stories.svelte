<script module lang="ts">
  import { defineMeta } from '@storybook/addon-svelte-csf';

  import { SETTINGS } from '../../settings/catalog';
  import { t } from '../../test/fakes';
  import SettingField from './setting-field.svelte';

  const definition = (key: string) => {
    const found = SETTINGS[key];
    if (!found) throw new Error(`${key} is not in the catalog`);
    return found;
  };

  const { Story } = defineMeta({
    title: 'Server slicing/SettingField',
    component: SettingField,
    args: {
      key: 'perimeters',
      definition: definition('perimeters'),
      value: '2',
      modified: false,
      t,
      onChange: () => undefined,
    },
  });
</script>

<Story name="Number" />
<Story name="Changed" args={{ value: '4', modified: true }} />
<Story
  name="Percent"
  args={{
    key: 'fill_density',
    definition: definition('fill_density'),
    value: '15%',
  }}
/>
<Story
  name="Switch"
  args={{
    key: 'thin_walls',
    definition: definition('thin_walls'),
    value: '1',
  }}
/>
<Story
  name="Choice"
  args={{
    key: 'fill_pattern',
    definition: definition('fill_pattern'),
    value: 'gyroid',
  }}
/>
<Story
  name="Printer's value"
  args={{
    key: 'filament_retract_length',
    definition: definition('filament_retract_length'),
    value: 'nil',
  }}
/>
<Story
  name="Full label"
  args={{
    key: 'temperature',
    definition: definition('temperature'),
    value: '215',
    named: true,
  }}
/>
