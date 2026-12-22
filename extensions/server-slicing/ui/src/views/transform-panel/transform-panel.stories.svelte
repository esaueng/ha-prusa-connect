<!--
  The transform panel of one selected object for each tool: as it was added,
  moved, lifted and turned, and scaled more on one axis than the others. With
  several selected, Scale types one scale for each of them.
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
    args: {
      plate: transformPlate(),
      tool: 'move',
      open: true,
      t,
      onToggle: none,
    },
  });

  const both = transformPlate();
  both.copy();
  both.selectAll();
</script>

<Story name="Added" />
<Story name="Moved" args={{ plate: transformPlate('moved') }} />
<Story
  name="Turning"
  args={{ tool: 'rotate', plate: transformPlate('moved') }}
/>
<Story
  name="Scaled on one axis"
  args={{ tool: 'scale', plate: transformPlate('stretched') }}
/>
<Story name="Scaling several" args={{ tool: 'scale', plate: both }} />
<Story name="Closed" args={{ open: false }} />
