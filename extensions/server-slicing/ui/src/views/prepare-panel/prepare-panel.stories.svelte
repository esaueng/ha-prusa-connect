<!--
  Every state the build-plate workspace draws. Omitted Loading: the page draws
  the workspace only once the slicers have been read.
-->
<script module lang="ts">
  import { defineMeta } from '@storybook/addon-svelte-csf';
  import { expect, userEvent, waitFor, within } from 'storybook/test';

  import { t } from '../../test/fakes';
  import { OwnPresetServer } from '../../test/presets';
  import type { QueueBlock } from '../../plate/printers';
  import type { PrepareApi } from './prepare-api';
  import {
    assembledFile,
    charlie,
    failingBatch,
    failingFiles,
    henry,
    loadFixture,
    memory,
    slicedJob,
    testPrepare,
    xl,
  } from './prepare-fixtures';
  import PreparePanel from './prepare-panel.svelte';
  import { fixtureSource } from '../../preview/fixtures';
  import { fixtureJob } from '../../preview/preview-fixtures';

  const { Story } = defineMeta({
    title: 'Server slicing/PreparePanel',
    component: PreparePanel,
    args: {
      api: testPrepare,
      devices: [henry, charlie, xl],
      remember: memory(),
      hasSlicer: true,
      links: [
        { href: '?tab=slicers', label: 'Slicers' },
        { href: '?tab=jobs', label: 'Jobs' },
        { href: '?tab=api', label: 'API' },
      ],
      t,
    },
  });

  const onCharlie = memory();
  onCharlie.write('plate.printer', 'charlie');

  const unavailablePresets = new OwnPresetServer();
  unavailablePresets.presets.push({
    id: 'old-print',
    kind: 'print',
    name: 'Old print preset',
    base: 'profile:missing',
    values: {},
    problem: 'The base preset is missing',
  });
  const withUnavailablePresets = memory();
  withUnavailablePresets.write('plate.drawer', 'open');

  const queueStory = (
    block: QueueBlock | undefined,
    enqueue: PrepareApi['enqueue'] = testPrepare.enqueue,
  ) => ({
    source: 'local:bracket.stl',
    remember: onCharlie,
    api: {
      ...testPrepare,
      enqueue,
      submit: () => Promise.resolve(slicedJob),
      checkQueue: () =>
        block === 'queueChecking'
          ? new Promise<QueueBlock>(() => undefined)
          : Promise.resolve(block),
    },
  });

  // A store whose every write the core refused.
  const refusing = {
    read: () => null,
    write: () => undefined,
    update: () => undefined,
    unsaved: () => true,
  };

  const phone = { viewport: { value: 'phone', isRotated: false } };

  /** Drops nine files that fail and one that opens onto the plate. */
  const dropBatch = async ({
    canvasElement,
  }: {
    canvasElement: HTMLElement;
  }) => {
    const view = await within(canvasElement).findByLabelText(
      '3D build plate view',
    );
    const dataTransfer = new DataTransfer();
    for (const file of await failingBatch()) dataTransfer.items.add(file);
    view.dispatchEvent(new DragEvent('drop', { bubbles: true, dataTransfer }));
    await within(canvasElement).findByText("9 files couldn't be added");
  };

  /** Drops the same files, then opens the list of the alert. */
  const dropBatchAndShow = async (context: { canvasElement: HTMLElement }) => {
    await dropBatch(context);
    await userEvent.click(
      await within(context.canvasElement).findByRole('button', {
        name: 'Show',
      }),
    );
  };

  /** A workspace whose slice is the support-heavy fixture. */
  const previewStory = {
    source: 'local:bracket.stl',
    api: {
      ...testPrepare,
      submit: () => Promise.resolve(fixtureJob('tee-supports.bgcode', 88_763)),
      open: () =>
        fixtureSource('tee-supports.bgcode').then((source) => source.body),
    },
  };

  const sliceOnly = async ({
    canvasElement,
  }: {
    canvasElement: HTMLElement;
  }) => {
    const screen = within(canvasElement);
    const print = await screen.findByRole('button', { name: 'Print' });
    await waitFor(() => expect(print).toBeEnabled());
    await userEvent.click(
      screen.getByRole('button', { name: 'More ways to finish the plate' }),
    );
    await userEvent.click(
      await within(document.body).findByRole('menuitem', {
        name: 'Slice only',
      }),
    );
    await screen.findByRole('region', { name: 'Sliced G-code' });
  };

  /** A workspace that opens the ball PrusaSlicer 2.9.2 painted and saved. */
  const paintedBall = {
    source: 'local:painted-ball.3mf',
    api: {
      ...testPrepare,
      read: async () => {
        const url = new URL(
          '../../plate/testdata/paint/prusaslicer-2.9.2-paint-ball.3mf',
          import.meta.url,
        );
        // eslint-disable-next-line no-restricted-globals -- The fixture is a bundled asset and calls no core API.
        const response = await fetch(url);
        return new File([await response.blob()], 'painted-ball.3mf');
      },
    },
  };

  /** Opens the Paint tool on a model from Storage, and picks what to paint. */
  const openPaint =
    (tool: 'Supports' | 'Seam', shading = false) =>
    async ({ canvasElement }: { canvasElement: HTMLElement }) => {
      const screen = within(canvasElement);
      const paint = await screen.findByRole('radio', { name: 'Paint' });
      await waitFor(() => expect(paint).toBeEnabled());
      await userEvent.click(paint);
      await userEvent.click(await screen.findByRole('radio', { name: tool }));
      if (shading)
        await userEvent.click(
          await screen.findByRole('switch', { name: 'Shade overhangs' }),
        );
    };

  /** Picks a tool of the top bar on a model from Storage. */
  const openTool =
    (name: string) =>
    async ({ canvasElement }: { canvasElement: HTMLElement }) => {
      const screen = within(canvasElement);
      const tool = await screen.findByRole('radio', { name });
      await waitFor(() => expect(tool).toBeEnabled());
      await userEvent.click(tool);
    };

  const changeAfterSlicing = async (context: {
    canvasElement: HTMLElement;
  }) => {
    await sliceOnly(context);
    const screen = within(context.canvasElement);
    await userEvent.click(screen.getByRole('radio', { name: 'Prepare' }));
    await userEvent.keyboard('r');
    await userEvent.click(screen.getByRole('radio', { name: /Preview/u }));
    await screen.findByRole('button', { name: 'Slice again' });
  };

  const enqueue = async ({ canvasElement }: { canvasElement: HTMLElement }) => {
    const button = await within(canvasElement).findByRole('button', {
      name: 'Add to queue',
    });
    await waitFor(() => expect(button).toBeEnabled());
    await userEvent.click(button);
  };
</script>

<Story name="Empty build plate" />
<Story
  name="Unavailable personal presets"
  args={{
    api: { ...testPrepare, ownPresets: unavailablePresets },
    remember: withUnavailablePresets,
  }}
  play={async ({ canvasElement }) => {
    const list = await within(canvasElement).findByText(
      'Manage unavailable personal presets',
    );
    await userEvent.click(list);
  }}
/>
<Story name="Model from Storage" args={{ source: 'local:bracket.stl' }} />
<Story
  name="Printer and settings not saved"
  args={{ source: 'local:bracket.stl', remember: refusing }}
/>
<Story name="Add to queue" args={queueStory(undefined)} />
<Story name="Checking queue" args={queueStory('queueChecking')} />
<Story name="Queue module missing" args={queueStory('queueInstall')} />
<Story name="Queue module stopped" args={queueStory('queueOffline')} />
<Story
  name="Queue permission not approved"
  args={queueStory('queueApproval')}
/>
<Story name="Queue permission denied" args={queueStory('queueDenied')} />
<Story name="Queue printer missing" args={queueStory('queuePrinterMissing')} />
<Story
  name="Queue printer unreadable"
  args={queueStory('queuePrinterUnknown')}
/>
<Story name="Queue unavailable" args={queueStory('queueUnavailable')} />
<Story name="Queued" args={queueStory(undefined)} play={enqueue} />
<Story
  name="Queue full"
  args={queueStory(undefined, () =>
    Promise.reject(
      Object.assign(new Error('the queue of this printer is full'), {
        code: 'server-slicing/PRINT_QUEUE_FULL',
      }),
    ),
  )}
  play={enqueue}
/>
<Story
  name="Assembly from 3MF"
  args={{
    source: 'local:assembled.3mf',
    api: { ...testPrepare, read: assembledFile },
  }}
/>
<Story
  name="Import limit for 3MF"
  args={{
    source: 'local:large-archive.3mf',
    api: { ...testPrepare, read: () => loadFixture('large-archive.3mf') },
  }}
/>
<Story
  name="Unknown part roles in 3MF"
  args={{
    source: 'local:bambu-unknown-role.3mf',
    api: { ...testPrepare, read: () => loadFixture('bambu-unknown-role.3mf') },
  }}
/>
<Story
  name="Modifier-only 3MF"
  args={{
    source: 'local:modifier-only.3mf',
    api: { ...testPrepare, read: failingFiles.modifierOnly },
  }}
/>
<Story
  name="Damaged 3MF"
  args={{
    source: 'local:corrupt-zip.3mf',
    api: { ...testPrepare, read: failingFiles.damaged },
  }}
/>
<Story name="Files that could not be added" play={dropBatch} />
<Story
  name="Files that could not be added on a phone"
  globals={phone}
  play={dropBatch}
/>
<Story
  name="Files that could not be added, list open"
  play={dropBatchAndShow}
/>
<Story
  name="Files that could not be added on a phone, list open"
  globals={phone}
  play={dropBatchAndShow}
/>
<Story
  name="STEP assembly in inches"
  args={{
    source: 'local:block-and-peg-inch.step',
    api: {
      ...testPrepare,
      read: () => loadFixture('block-and-peg-inch.step'),
    },
  }}
/>
<Story
  name="STEP mesh over the triangle limit"
  args={{
    source: 'local:large-ball.step',
    api: { ...testPrepare, read: () => loadFixture('large-ball.step') },
  }}
/>
<Story
  name="STEP file with no solid"
  args={{
    source: 'local:no-solid.step',
    api: { ...testPrepare, read: () => loadFixture('no-solid.step') },
  }}
/>
<Story
  name="STEP file Remus refuses"
  args={{
    source: 'local:part.step',
    api: {
      ...testPrepare,
      read: () =>
        Promise.resolve(
          new File(['ISO-10303-21;\nHEADER;\nnot STEP'], 'part.step'),
        ),
    },
  }}
/>
<Story
  name="No presets"
  args={{
    api: {
      ...testPrepare,
      presets: () =>
        Promise.resolve({
          slicer: '2.9.6',
          vendor: null,
          problem: 'the installed PrusaSlicer has no vendor bundle',
          printers: [],
        }),
    },
  }}
/>
<Story
  name="Painting supports"
  args={{ source: 'local:bracket.stl' }}
  play={openPaint('Supports')}
/>
<Story
  name="Painting supports with overhangs shaded"
  args={{ source: 'local:bracket.stl' }}
  play={openPaint('Supports', true)}
/>
<Story
  name="Painting the seam"
  args={{ source: 'local:bracket.stl' }}
  play={openPaint('Seam')}
/>
<Story
  name="Painting a PrusaSlicer project"
  args={paintedBall}
  play={openPaint('Supports', true)}
/>
<Story
  name="Seam of a PrusaSlicer project"
  args={paintedBall}
  play={openPaint('Seam')}
/>
<Story
  name="Rotate tool"
  args={{ source: 'local:bracket.stl' }}
  play={openTool('Rotate')}
/>
<Story
  name="Scale tool"
  args={{ source: 'local:bracket.stl' }}
  play={openTool('Scale')}
/>
<Story
  name="Cut tool"
  args={{ source: 'local:bracket.stl' }}
  play={openTool('Cut')}
/>
<Story
  name="Measure tool"
  args={{ source: 'local:bracket.stl' }}
  play={openTool('Measure')}
/>
<Story name="No PrusaSlicer 2" args={{ hasSlicer: false }} />
<Story name="No printers" args={{ devices: [] }} />
<Story name="Phone" args={{ source: 'local:bracket.stl' }} globals={phone} />
<Story name="Preview after slicing" args={previewStory} play={sliceOnly} />
<Story
  name="Preview out of date"
  args={previewStory}
  play={changeAfterSlicing}
/>
<Story
  name="Preview on a phone"
  args={previewStory}
  globals={phone}
  play={sliceOnly}
/>
