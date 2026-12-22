<script module lang="ts">
  import { defineMeta } from '@storybook/addon-svelte-csf';

  import { printerChoiceOf } from '../../plate/printers';
  import { t } from '../../test/fakes';
  import { charlie, henry } from '../prepare-panel/prepare-fixtures';
  import PrintCard from './print-card.svelte';

  const { Story } = defineMeta({
    title: 'Server slicing/PrintCard',
    component: PrintCard,
    args: {
      printer: printerChoiceOf(charlie),
      name: 'Charlie',
      t,
      onClose: (): void => undefined,
    },
  });
</script>

<Story name="Printing" />
<Story
  name="Sending the file"
  args={{ printer: printerChoiceOf(henry), name: 'Henry' }}
/>
<Story name="In the queue" args={{ queued: true }} />
