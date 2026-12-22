<script module lang="ts">
  import { defineMeta } from '@storybook/addon-svelte-csf';

  import { t } from '../../test/fakes';
  import SliceButton from './slice-button.svelte';

  const { Story } = defineMeta({
    title: 'Server slicing/SliceButton',
    component: SliceButton,
    args: {
      step: 'idle',
      sliced: false,
      canSlice: true,
      t,
      onSlice: (): void => undefined,
    },
  });
</script>

<Story name="Slice" />
<Story name="Slicing" args={{ step: 'slicing' }} />
<Story name="Sliced" args={{ sliced: true }} />
<Story name="Nothing to slice" args={{ canSlice: false }} />
