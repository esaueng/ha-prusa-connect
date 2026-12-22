<script module lang="ts">
  import { defineMeta } from '@storybook/addon-svelte-csf';

  import { t } from '../../test/fakes';
  import OpenDialog from './open-dialog.svelte';

  const none = (): void => undefined;

  const { Story } = defineMeta({
    title: 'Server slicing/OpenDialog',
    component: OpenDialog,
    args: {
      name: 'bracket.stl',
      parts: 3,
      t,
      onAdd: none,
      onNew: none,
      onClose: none,
    },
  });
</script>

<Story name="Parts on the plate" />
<Story name="One part" args={{ parts: 1 }} />
