<script module lang="ts">
  import { defineMeta } from '@storybook/addon-svelte-csf';

  import { t } from '../../test/fakes';
  import { valuesOf } from '../../test/presets';
  import SettingPages from './setting-pages.svelte';

  const values = (() => {
    const both = valuesOf({
      printer: 'vendor:Prusa CORE One HF0.4 nozzle',
      print: 'vendor:0.20mm SPEED @COREONE',
      filament: 'vendor:Prusament PLA @COREONE',
    });
    return { ...both.print, ...both.filament, perimeters: '4' };
  })();

  const { Story } = defineMeta({
    title: 'Server slicing/SettingPages',
    component: SettingPages,
    args: {
      mode: 'advanced',
      query: '',
      values,
      modified: new Set(['perimeters']),
      extruders: 1,
      t,
      onChange: () => undefined,
    },
  });
</script>

<Story name="Advanced" />
<Story name="Expert" args={{ mode: 'expert' }} />
<Story name="Several extruders" args={{ mode: 'expert', extruders: 5 }} />
<Story name="Search" args={{ query: 'temperature' }} />
<Story name="No match" args={{ query: 'no setting is called this' }} />
