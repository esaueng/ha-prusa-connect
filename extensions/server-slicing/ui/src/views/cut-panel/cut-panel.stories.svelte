<!--
  The Cut tool's panel: level through the middle, tilted and keeping the
  upper part alone, and keeping the lower part, where laying the upper part
  on its cut face does not apply.
  Omitted Nothing selected: the panel draws nothing without one object.
-->
<script module lang="ts">
  import { defineMeta } from '@storybook/addon-svelte-csf';

  import { CutPlane } from '../../plate/cut-plane.svelte';
  import { t } from '../../test/fakes';
  import { transformPlate } from '../../test/plates';
  import CutPanel from './cut-panel.svelte';

  const none = (): void => undefined;
  const plate = transformPlate();
  const planeWith = (change: (plane: CutPlane) => void): CutPlane => {
    const plane = new CutPlane();
    change(plane);
    return plane;
  };

  const { Story } = defineMeta({
    title: 'Server slicing/CutPanel',
    component: CutPanel,
    args: { plate, plane: new CutPlane(), t, onCut: none },
  });
</script>

<Story name="Level" />
<Story
  name="Tilted, upper part only"
  args={{
    plane: planeWith((plane) => {
      const [part] = plate.parts;
      if (part) plane.setHeight(part, 12.5);
      plane.tiltX = 30;
      plane.keep = 'above';
    }),
  }}
/>
<Story
  name="Lower part only"
  args={{
    plane: planeWith((plane) => {
      plane.keep = 'below';
    }),
  }}
/>
