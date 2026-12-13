<script module lang="ts">
  import { defineMeta } from '@storybook/addon-svelte-csf';

  import { t } from '../../test/fakes';
  import MoveSlider from './move-slider.svelte';

  const { Story } = defineMeta({
    title: 'Server slicing/MoveSlider',
    component: MoveSlider,
    args: {
      count: 340,
      value: 340,
      tool: { x: 125.4, y: 98.21, z: 2.4, kind: 2, speed: 45 },
      t,
      onChange: () => undefined,
    },
  });
</script>

<Story name="Whole layer" />
<Story name="Partway" args={{ value: 120 }} />
<Story
  name="On a travel move"
  args={{ value: 12, tool: { x: 60, y: 40, z: 2.6, kind: 0, speed: 200 } }}
/>
<Story name="Empty layer" args={{ count: 0, value: 0, tool: undefined }} />
