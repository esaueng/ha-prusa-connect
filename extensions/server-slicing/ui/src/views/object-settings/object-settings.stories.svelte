<script module lang="ts">
  import { defineMeta } from '@storybook/addon-svelte-csf';

  import { t } from '../../test/fakes';
  import { emptyPlate, objectsPlate } from '../../test/plates';
  import ObjectSettings from './object-settings.svelte';

  const { Story } = defineMeta({
    title: 'Server slicing/ObjectSettings',
    component: ObjectSettings,
    args: {
      plate: objectsPlate(),
      profile: { layer_height_mm: 0.2, infill_percent: 15, walls: 2 },
      t,
    },
  });
</script>

<Story name="Object with settings" />
<Story name="Modifier" args={{ plate: objectsPlate('modifier') }} />
<Story name="Support blocker" args={{ plate: objectsPlate('blocker') }} />
<Story name="Nothing selected" args={{ plate: emptyPlate() }} />
