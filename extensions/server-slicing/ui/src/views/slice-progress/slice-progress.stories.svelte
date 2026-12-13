<script module lang="ts">
  import { defineMeta } from '@storybook/addon-svelte-csf';

  import { t } from '../../test/fakes';
  import SliceProgress from './slice-progress.svelte';

  const { Story } = defineMeta({
    title: 'Server slicing/SliceProgress',
    component: SliceProgress,
    args: {
      slicing: {
        state: 'running',
        stage: 'slicing',
        percent: 45,
        step: 'Making infill',
      },
      t,
      onCancel: () => undefined,
    },
  });
</script>

<Story name="Slicing" />
<Story
  name="Queued"
  args={{
    slicing: {
      state: 'queued',
      stage: undefined,
      percent: undefined,
      step: undefined,
    },
  }}
/>
<Story
  name="Preparing"
  args={{
    slicing: {
      state: 'running',
      stage: 'preparing',
      percent: undefined,
      step: 'preparing the project',
    },
  }}
/>
<Story
  name="Writing"
  args={{
    slicing: {
      state: 'running',
      stage: 'writing',
      percent: 100,
      step: 'writing the G-code',
    },
  }}
/>
<Story
  name="Stopping"
  args={{
    slicing: {
      state: 'running',
      stage: 'stopping',
      percent: 45,
      step: 'stopping the slicer',
    },
  }}
/>
