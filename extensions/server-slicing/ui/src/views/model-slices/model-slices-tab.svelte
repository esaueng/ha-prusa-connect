<!--
  The tab the host draws on the page of a model in Storage: its history, read
  for as long as the tab is open, drawn by ModelSlices.
-->
<script lang="ts">
  import { thumbnailUrlOf } from '@prusa/connect-ui/data';

  import type { Job } from '../../api';
  import { ModelHistory } from '../../model-history.svelte';
  import { heldSession } from '../../session';
  import ModelSlices from './model-slices.svelte';

  let { fileRef }: { fileRef: string } = $props();

  const { host, api } = heldSession();
  const history = $derived(new ModelHistory(api, host.client, fileRef));

  $effect(() => {
    const open = history;
    open.start();

    return () => {
      open.dispose();
    };
  });
</script>

<ModelSlices
  view={history}
  devices={host.fleet.devices}
  hrefOf={(job: Job) =>
    `${host.pageHref('slicer')}?${new URLSearchParams({ tab: 'jobs', job: job.id })}`}
  thumbnailOf={(storage: string, path: string) =>
    thumbnailUrlOf(host.client, storage, path)}
  t={host.t}
/>
