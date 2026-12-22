<script module lang="ts">
  import { defineMeta } from '@storybook/addon-svelte-csf';

  import { t } from '../../test/fakes';
  import { testPrepare } from '../prepare-panel/prepare-fixtures';
  import StoragePicker from './storage-picker.svelte';

  const none = (): void => undefined;

  const { Story } = defineMeta({
    title: 'Server slicing/StoragePicker',
    component: StoragePicker,
    args: { api: testPrepare, t, onAdd: none, onClose: none },
  });
</script>

<Story name="Models of a storage" />
<Story
  name="Empty folder"
  args={{ api: { ...testPrepare, browse: () => Promise.resolve([]) } }}
/>
<Story
  name="Reading"
  args={{
    api: { ...testPrepare, browse: () => new Promise(() => undefined) },
  }}
/>
<Story
  name="Unreadable folder"
  args={{
    api: {
      ...testPrepare,
      browse: () => Promise.reject(new Error('The disk is away')),
    },
  }}
/>
