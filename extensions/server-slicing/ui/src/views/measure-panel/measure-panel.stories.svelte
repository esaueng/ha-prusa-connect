<!--
  The Measure tool's panel: before a pick, after one, and between two faces
  that are parallel, where it gives the distance of their planes.
-->
<script module lang="ts">
  import { defineMeta } from '@storybook/addon-svelte-csf';

  import { Measure } from '../../plate/measure.svelte';
  import { t } from '../../test/fakes';
  import { transformPlate } from '../../test/plates';
  import MeasurePanel from './measure-panel.svelte';

  const plate = transformPlate();
  const measureWith = (...picks: Parameters<Measure['pick']>[0][]): Measure => {
    const measure = new Measure();
    for (const pick of picks) measure.pick(pick, plate.revision);
    return measure;
  };

  const { Story } = defineMeta({
    title: 'Server slicing/MeasurePanel',
    component: MeasurePanel,
    args: { plate, measure: new Measure(), t },
  });
</script>

<Story name="No pick" />
<Story
  name="One corner"
  args={{ measure: measureWith({ kind: 'point', point: [110, 100, 20] }) }}
/>
<Story
  name="Two parallel faces"
  args={{
    measure: measureWith(
      { kind: 'face', point: [100, 100, 20], normal: [0, 0, 1] },
      { kind: 'face', point: [104, 96, 0], normal: [0, 0, -1] },
    ),
  }}
/>
