<script module lang="ts">
  import { defineMeta } from '@storybook/addon-svelte-csf';

  import { t } from '../../test/fakes';
  import { emptyPlate, objectsPlate, paintedPlate } from '../../test/plates';
  import ObjectList from './object-list.svelte';

  const { Story } = defineMeta({
    title: 'Server slicing/ObjectList',
    component: ObjectList,
    args: { plate: objectsPlate(), t },
  });
</script>

<Story name="Objects with settings and modifiers" />
<Story name="Modifier selected" args={{ plate: objectsPlate('modifier') }} />
<Story name="Nothing selected" args={{ plate: objectsPlate('none') }} />
<Story name="Empty plate" args={{ plate: emptyPlate() }} />
<Story name="Painted object" args={{ plate: paintedPlate() }} />
