<script module lang="ts">
  import { defineMeta } from '@storybook/addon-svelte-csf';

  import { t } from '../../test/fakes';
  import WorkspaceMode from './workspace-mode.svelte';

  const { Story } = defineMeta({
    title: 'Server slicing/WorkspaceMode',
    component: WorkspaceMode,
    args: {
      view: 'prepare',
      available: true,
      stale: false,
      t,
      onChange: () => undefined,
    },
  });
</script>

<Story name="Prepare" />
<Story name="Preview" args={{ view: 'preview' }} />
<Story name="Nothing sliced yet" args={{ available: false }} />
<Story name="Out of date" args={{ view: 'preview', stale: true }} />
