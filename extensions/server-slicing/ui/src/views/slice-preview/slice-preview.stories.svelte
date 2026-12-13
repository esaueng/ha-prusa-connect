<!--
  Every state the Preview draws, over G-code PrusaSlicer 2.9.6 sliced for the
  CORE One. src/preview/testdata/README.md says how each file was made.
-->
<script module lang="ts">
  import { defineMeta } from '@storybook/addon-svelte-csf';
  import type { ComponentProps } from 'svelte';

  import { t } from '../../test/fakes';
  import {
    failingReader,
    objectsPreview,
    previewOf,
    stalledReader,
    stoppedPreview,
  } from '../../preview/preview-fixtures';
  import { bed } from '../prepare-panel/prepare-fixtures';
  import SlicePreview from './slice-preview.svelte';

  const { Story } = defineMeta({
    title: 'Server slicing/SlicePreview',
    component: SlicePreview,
    parameters: { layout: 'fullscreen' },
    args: {
      bed,
      top: false,
      t,
      onReslice: () => undefined,
    },
  });

  const phone = { viewport: { value: 'phone', isRotated: false } };
</script>

<!-- The Preview fills the box it is given, so the story gives it the page. -->
{#snippet template(args: ComponentProps<typeof SlicePreview>)}
  <div class="grid h-svh">
    <SlicePreview {...args} />
  </div>
{/snippet}

<Story
  name="Feature types"
  args={{ preview: previewOf('cube.gcode') }}
  {template}
/>
<Story
  name="Objects of a project"
  args={{ preview: objectsPreview() }}
  {template}
/>
<Story
  name="Support material"
  args={{ preview: previewOf('tee-supports.bgcode') }}
  {template}
/>
<Story
  name="Scrubbing a middle layer"
  args={{
    preview: previewOf('tee-supports.bgcode', (preview) => {
      preview.top = 60;
      preview.moves = Math.round(preview.movesInTop * 0.4);
    }),
  }}
  {template}
/>
<Story
  name="Bottom layer raised"
  args={{
    preview: previewOf('tee-supports.bgcode', (preview) => {
      preview.top = 100;
      preview.bottom = 80;
    }),
  }}
  {template}
/>
<Story
  name="Speed"
  args={{
    preview: previewOf('tee-supports.bgcode', (preview) => {
      preview.scheme = 'speed';
    }),
  }}
  {template}
/>
<Story
  name="Travel, retractions and seams"
  args={{
    preview: previewOf('cube.gcode', (preview) => {
      preview.travel = true;
      preview.retractions = true;
      preview.seams = true;
    }),
  }}
  {template}
/>
<Story
  name="Supports hidden"
  args={{
    preview: previewOf('tee-supports.bgcode', (preview) => {
      preview.show('supportMaterial', false);
      preview.show('supportMaterialInterface', false);
    }),
  }}
  {template}
/>
<Story
  name="Out of date"
  args={{ preview: previewOf('cube.gcode'), stale: true }}
  {template}
/>
<Story
  name="Slicing again"
  args={{ preview: previewOf('cube.gcode'), stale: true, reslicing: true }}
  {template}
/>
<Story
  name="Loading"
  args={{
    preview: previewOf('tee-supports.bgcode', undefined, stalledReader),
  }}
  {template}
/>
<Story
  name="Failed"
  args={{ preview: previewOf('cube.gcode', undefined, failingReader) }}
  {template}
/>
<Story name="Stopped" args={{ preview: stoppedPreview() }} {template} />
<Story
  name="Phone"
  args={{ preview: previewOf('tee-supports.bgcode') }}
  globals={phone}
  {template}
/>
