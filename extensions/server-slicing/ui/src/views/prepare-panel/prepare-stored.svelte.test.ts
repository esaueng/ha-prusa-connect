// Models of the storages, brought into the workspace from the plate itself.
import { expect, it, vi } from 'vitest';
import { page } from 'vitest/browser';
import { render } from 'vitest-browser-svelte';

import { t } from '../../test/fakes';
import { OwnPresetServer } from '../../test/presets';
import { henry, memory, testPrepare } from './prepare-fixtures';
import PreparePanel from './prepare-panel.svelte';

it('adds the models chosen in a storage to the plate', async () => {
  await page.viewport(1440, 900);
  const api = {
    ...testPrepare,
    ownPresets: new OwnPresetServer(),
    read: vi.fn(testPrepare.read),
  };
  await render(PreparePanel, {
    props: { api, hasSlicer: true, devices: [henry], remember: memory(), t },
  });
  await page
    .getByRole('button', { name: 'From Storage', exact: true })
    .first()
    .click();
  await page.getByRole('button', { name: 'Brackets' }).click();
  await page.getByRole('checkbox', { name: /hinge\.stl/u }).click();
  await page.getByRole('button', { name: 'Add 1 model' }).click();
  await expect
    .element(page.getByTestId('plate-status'))
    .toMatchTextContent('1 part');
  expect(api.read.mock.calls.map(([ref]) => ref)).toEqual([
    'local:Brackets/hinge.stl',
  ]);
  await expect
    .element(page.getByTestId('storage-picker'))
    .not.toBeInTheDocument();
});

it('says nothing more of the models it was reading once the page is left', async () => {
  await page.viewport(1440, 900);
  const unhandled = vi.fn((event: PromiseRejectionEvent) => {
    event.preventDefault();
  });
  window.addEventListener('unhandledrejection', unhandled);
  const read = vi.fn(
    (_ref: string, signal: AbortSignal) =>
      new Promise<File>((_resolve, reject) => {
        signal.addEventListener('abort', () => {
          reject(new Error('read aborted'));
        });
      }),
  );
  const screen = await render(PreparePanel, {
    props: {
      api: { ...testPrepare, ownPresets: new OwnPresetServer(), read },
      hasSlicer: true,
      devices: [henry],
      remember: memory(),
      t,
    },
  });
  await page
    .getByRole('button', { name: 'From Storage', exact: true })
    .first()
    .click();
  await page.getByRole('checkbox', { name: /clip\.stl/u }).click();
  await page.getByRole('checkbox', { name: /housing\.step/u }).click();
  await page.getByRole('button', { name: 'Add 2 models' }).click();
  await expect.poll(() => read.mock.calls.length).toBe(2);
  await screen.unmount();
  await new Promise((resolve) => setTimeout(resolve, 50));
  window.removeEventListener('unhandledrejection', unhandled);
  expect(unhandled).not.toHaveBeenCalled();
});
