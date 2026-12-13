<script module lang="ts">
  import { defineMeta } from '@storybook/addon-svelte-csf';

  import type { Plate } from '../../plate/plate.svelte';
  import { t } from '../../test/fakes';
  import { objectsPlate } from '../../test/plates';
  import ModifierBox from './modifier-box.svelte';

  /** The part and the modifier a plate has selected. */
  const chosen = (plate: Plate) => {
    const part = plate.parts.find((one) => one.id === plate.modifier?.part);
    const modifier = part?.modifiers.find(
      (one) => one.id === plate.modifier?.modifier,
    );
    if (!part || !modifier) throw new Error('the plate selects no modifier');
    return { plate, part, modifier };
  };
  const walls = chosen(objectsPlate('modifier'));
  const blocker = chosen(objectsPlate('blocker'));

  const { Story } = defineMeta({
    title: 'Server slicing/ModifierBox',
    component: ModifierBox,
    args: { ...walls, t },
  });
</script>

<Story name="Modifier" />
<Story name="Support blocker" args={blocker} />
