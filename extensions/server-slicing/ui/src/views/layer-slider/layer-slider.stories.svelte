<script module lang="ts">
  import { defineMeta } from '@storybook/addon-svelte-csf';
  import type { ComponentProps } from 'svelte';

  import { t } from '../../test/fakes';
  import LayerSlider from './layer-slider.svelte';

  const { Story } = defineMeta({
    title: 'Server slicing/LayerSlider',
    component: LayerSlider,
    args: {
      count: 120,
      bottom: 0,
      top: 119,
      zOf: (layer: number) => 0.2 + layer * 0.2,
      t,
      onChange: () => undefined,
    },
  });
</script>

<!-- The slider fills the height it is given, so the story gives it some. -->
{#snippet template(args: ComponentProps<typeof LayerSlider>)}
  <div class="h-96 w-48">
    <LayerSlider {...args} />
  </div>
{/snippet}

<Story name="All layers" {template} />
<Story name="A middle layer" args={{ top: 60 }} {template} />
<Story name="A range of layers" args={{ bottom: 30, top: 80 }} {template} />
<Story name="One layer" args={{ count: 1, top: 0 }} {template} />
