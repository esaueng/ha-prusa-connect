<!--
  The transform panel of one selected object: as it was added, moved, lifted
  and turned, and scaled more on one axis than the others.
  Omitted Nothing selected: the panel draws nothing without one object.
-->
<script module lang="ts">
  import { defineMeta } from '@storybook/addon-svelte-csf';

  import { t } from '../../test/fakes';
  import { transformPlate } from '../../test/plates';
  import TransformPanel from './transform-panel.svelte';

  const none = (): void => undefined;

  const { Story } = defineMeta({
    title: 'Server slicing/TransformPanel',
    component: TransformPanel,
    args: { plate: transformPlate(), open: true, t, onToggle: none },
  });
</script>

<Story name="Added" />
<Story name="Moved and turned" args={{ plate: transformPlate('moved') }} />
<Story
  name="Scaled on one axis"
  args={{ plate: transformPlate('stretched') }}
/>
<Story name="Closed" args={{ open: false }} />
