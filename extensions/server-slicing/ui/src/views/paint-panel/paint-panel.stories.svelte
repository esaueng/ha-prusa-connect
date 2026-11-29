<!--
  The brush panel of the Paint tool in each look: supports with each brush,
  the smart fill, the overhang note for a set threshold and for automatic
  detection, the seam, and Clear when there is painting to clear.
-->
<script module lang="ts">
  import { defineMeta } from '@storybook/addon-svelte-csf';

  import { PaintBrush } from '../../plate/paint-brush.svelte';
  import { t } from '../../test/fakes';
  import PaintPanel from './paint-panel.svelte';

  const none = (): void => undefined;
  const brushWith = (change: (brush: PaintBrush) => void): PaintBrush => {
    const brush = new PaintBrush();
    change(brush);
    return brush;
  };

  const { Story } = defineMeta({
    title: 'Server slicing/PaintPanel',
    component: PaintPanel,
    args: {
      brush: new PaintBrush(),
      canClear: false,
      threshold: { setting: 0, shownAt: 45 },
      t,
      onClear: none,
    },
  });
</script>

<Story name="Supports, circle" />
<Story
  name="Supports, sphere, blocking"
  args={{
    brush: brushWith((brush) => {
      brush.cursor = 'sphere';
      brush.action = 'block';
      brush.radius = 5;
    }),
    canClear: true,
  }}
/>
<Story
  name="Supports, smart fill"
  args={{
    brush: brushWith((brush) => {
      brush.cursor = 'fill';
      brush.angle = 15;
    }),
  }}
/>
<Story
  name="Overhangs shaded at the preset's threshold"
  args={{
    brush: brushWith((brush) => {
      brush.overhangs = true;
    }),
    threshold: { setting: 55, shownAt: 55 },
  }}
/>
<Story
  name="Seam, erasing"
  args={{
    brush: brushWith((brush) => {
      brush.tool = 'seam';
      brush.action = 'erase';
    }),
    canClear: true,
  }}
/>
