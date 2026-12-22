<script module lang="ts">
  import { defineMeta } from '@storybook/addon-svelte-csf';

  import { noJobs, someJobs, somePrints, t } from '../../test/fakes';
  import ModelSlices from './model-slices.svelte';

  const view = {
    load: 'ready' as const,
    fault: undefined,
    jobs: someJobs.jobs,
    prints: somePrints,
    more: false,
    cancel: () => Promise.resolve(),
  };

  const { Story } = defineMeta({
    title: 'Server slicing/ModelSlices',
    component: ModelSlices,
    args: {
      view,
      devices: [{ id: 'henry', name: 'Henry' }],
      hrefOf: () => '?job=x',
      thumbnailOf: () => undefined,
      t,
    },
  });
</script>

<Story name="Sliced and printed" />
<Story name="Sliced alone" args={{ view: { ...view, prints: [] } }} />
<Story name="Some prints left out" args={{ view: { ...view, more: true } }} />
<Story
  name="Empty"
  args={{ view: { ...view, jobs: noJobs.jobs, prints: [] } }}
/>
<Story
  name="Loading"
  args={{ view: { ...view, load: 'loading', jobs: [], prints: [] } }}
/>
<Story
  name="Prints not read"
  args={{
    view: {
      ...view,
      prints: undefined,
      fault: {
        code: undefined,
        title: 'The server did not answer',
        detail: 'Try again in a moment.',
      },
    },
  }}
/>
<Story
  name="Failed"
  args={{
    view: {
      ...view,
      load: 'failed',
      jobs: [],
      prints: [],
      fault: {
        code: undefined,
        title: 'The server did not answer',
        detail: 'Try again in a moment.',
      },
    },
  }}
/>
