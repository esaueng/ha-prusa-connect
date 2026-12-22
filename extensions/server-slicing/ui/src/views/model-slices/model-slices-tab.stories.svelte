<!--
  The tab reads the module's jobs and the core's prints through the session the
  setup holds. The story holds one whose answers come from the fakes.
-->
<script module lang="ts">
  import { defineMeta } from '@storybook/addon-svelte-csf';
  import type { ModuleHost } from '@prusa/connect-ui/slots';

  import type { SlicerApi } from '../../api';
  import { holdSession } from '../../session';
  import { someJobs, somePrints, t } from '../../test/fakes';
  import { henry } from '../prepare-panel/prepare-fixtures';
  import ModelSlicesTab from './model-slices-tab.svelte';

  const prints = somePrints.map((one) => one.print);

  // The tab reads t, signal, fleet, client and pageHref of the host and
  // nothing else.
  holdSession({
    host: {
      t,
      signal: new AbortController().signal,
      pageHref: (path: string) => `/m/server-slicing/${path}`,
      fleet: { devices: [henry], loading: false, loaded: true },
      client: {
        baseUrl: '',
        listJobs: ({ query }: { query: { phase?: string } }) =>
          Promise.resolve({
            items: prints.filter(
              (print) =>
                (print.ended === undefined) === (query.phase === 'running'),
            ),
          }),
      },
    } as unknown as ModuleHost,
    api: {
      listJobs: () => Promise.resolve(someJobs),
    } as unknown as SlicerApi,
  });

  const { Story } = defineMeta({
    title: 'Server slicing/ModelSlicesTab',
    component: ModelSlicesTab,
    args: { fileRef: 'local:plates/brackets.3mf' },
  });
</script>

<Story name="Live" />
