<script module lang="ts">
  import { defineMeta } from '@storybook/addon-svelte-csf';

  import { t } from '../../test/fakes';
  import { previewOf } from '../../preview/preview-fixtures';
  import PreviewLegend from './preview-legend.svelte';

  const { Story } = defineMeta({
    title: 'Server slicing/PreviewLegend',
    component: PreviewLegend,
    args: { t },
  });
</script>

<Story
  name="Feature types"
  args={{ preview: previewOf('tee-supports.bgcode') }}
/>
<Story
  name="Temperature"
  args={{
    preview: previewOf('tee-supports.bgcode', (preview) => {
      preview.scheme = 'temperature';
    }),
  }}
/>
<Story
  name="Volumetric flow"
  args={{
    preview: previewOf('tee-supports.bgcode', (preview) => {
      preview.scheme = 'flow';
    }),
  }}
/>
<Story
  name="Tools"
  args={{
    preview: previewOf('hand-written.gcode', (preview) => {
      preview.scheme = 'tool';
    }),
  }}
/>
<Story
  name="Some features hidden"
  args={{
    preview: previewOf('cube.gcode', (preview) => {
      preview.show('internalInfill', false);
      preview.travel = true;
    }),
  }}
/>
