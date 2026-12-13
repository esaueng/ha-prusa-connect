<script module lang="ts">
  import { defineMeta } from '@storybook/addon-svelte-csf';

  import { t } from '../../test/fakes';
  import PreviewStats from './preview-stats.svelte';

  const { Story } = defineMeta({
    title: 'Server slicing/PreviewStats',
    component: PreviewStats,
    args: {
      stats: {
        seconds: 5_400,
        grams: 42.3,
        metres: 14.1,
        cost: 1.18,
        layers: 168,
      },
      t,
    },
  });
</script>

<Story name="Every figure" />
<Story
  name="No price in the profile"
  args={{
    stats: {
      seconds: 5_400,
      grams: 42.3,
      metres: 14.1,
      cost: undefined,
      layers: 168,
    },
  }}
/>
<Story
  name="No estimate in the file"
  args={{
    stats: {
      seconds: undefined,
      grams: undefined,
      metres: undefined,
      cost: undefined,
      layers: 1,
    },
  }}
/>
