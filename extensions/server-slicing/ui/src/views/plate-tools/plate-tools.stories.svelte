<script module lang="ts">
  import { defineMeta } from '@storybook/addon-svelte-csf';

  import { PaintBrush } from '../../plate/paint-brush.svelte';
  import type { PlateMode } from '../../plate/plate.svelte';
  import { t } from '../../test/fakes';
  import { emptyPlate, transformPlate } from '../../test/plates';
  import PlateTools from './plate-tools.svelte';

  const none = (): void => undefined;
  const plateIn = (mode: PlateMode) => {
    const plate = transformPlate();
    plate.mode = mode;
    return plate;
  };
  const seam = new PaintBrush();
  seam.tool = 'seam';

  const { Story } = defineMeta({
    title: 'Server slicing/PlateTools',
    component: PlateTools,
    args: {
      plate: transformPlate(),
      brush: new PaintBrush(),
      top: false,
      t,
      onView: none,
      onArrange: none,
      onCopy: none,
      onSplit: none,
    },
  });
</script>

<Story name="A part selected" />
<Story name="Empty plate" args={{ plate: emptyPlate() }} />
<Story name="Cutting" args={{ plate: plateIn('cut') }} />
<Story name="Painting supports" args={{ plate: plateIn('paint') }} />
<Story
  name="Painting the seam"
  args={{ plate: plateIn('paint'), brush: seam }}
/>
<Story name="On a phone" args={{ narrow: true }} />
<Story
  name="Cutting on a phone"
  args={{ narrow: true, plate: plateIn('cut') }}
/>
