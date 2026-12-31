import { describe, expect, it } from 'vitest';
import { page } from 'vitest/browser';
import { render } from 'vitest-browser-svelte';

import type { Answer, StubOptions } from '../test/host';
import { detector, moduleOn, ok, ROUTES } from '../test/module';

const draw = async (
  routed: Readonly<Record<string, readonly Answer[]>>,
  options: StubOptions = {},
) => {
  const stub = moduleOn(routed, options);
  await render(stub.registered.settings.detector!, {});

  return stub;
};

const methods = (stub: Awaited<ReturnType<typeof draw>>) =>
  stub.calls.map(({ method }) => method).filter((method) => method !== 'GET');

describe('the settings of the model', () => {
  it('name the author and the license before the download', async () => {
    const stub = await draw({ [ROUTES.detector]: [ok(detector())] });
    await expect.element(page.getByText('© Oliver Bravery')).toBeVisible();
    await expect
      .element(page.getByRole('link', { name: 'AGPL-3.0-only' }))
      .toHaveAttribute('href', 'https://example.test/license');
    await expect
      .element(page.getByText(/not the license of Prusa Connect/u))
      .toBeVisible();
    await expect
      .element(page.getByRole('button', { name: /^Download \(/u }))
      .toBeEnabled();
    expect(methods(stub)).toEqual([]);
  });

  it('download the model, show how far it is, and then that it is used', async () => {
    const stub = await draw({
      [ROUTES.detector]: [
        ok(detector()),
        ok(detector({ phase: 'downloading', done: 25_759_140 })),
        ok(detector({ phase: 'ready' })),
      ],
      [ROUTES.download]: [ok(detector({ phase: 'downloading' }), 202)],
    });
    await page.getByRole('button', { name: /^Download \(/u }).click();
    await expect
      .element(page.getByRole('progressbar'), { timeout: 4000 })
      .toHaveAttribute('aria-valuenow', '25759140');
    await expect
      .element(page.getByTestId('phase'), { timeout: 4000 })
      .toMatchTextContent('In use');
    expect(methods(stub)).toEqual(['POST']);
  });

  it.each([
    ['download' as const, 'could not be downloaded'],
    ['digest' as const, 'was thrown away'],
    ['disk' as const, 'could not write'],
  ])('say why a download failed: %s', async (failed, line) => {
    await draw({ [ROUTES.detector]: [ok(detector({ failed }))] });
    await expect.element(page.getByRole('alert')).toMatchTextContent(line);
  });

  it('delete the model only after a question', async () => {
    const stub = await draw({
      [ROUTES.detector]: [ok(detector({ phase: 'ready' })), ok(detector())],
    });
    await page.getByRole('button', { name: 'Delete the model' }).click();
    expect(methods(stub)).toEqual([]);
    await page
      .getByRole('alertdialog')
      .getByRole('button', { name: 'Delete the model' })
      .click();
    await expect
      .element(page.getByTestId('phase'))
      .toMatchTextContent('Not on this server');
    expect(methods(stub)).toEqual(['DELETE']);
  });

  it('give a person who may not configure modules no button', async () => {
    await draw({ [ROUTES.detector]: [ok(detector())] }, { mayOperate: false });
    await expect
      .element(page.getByText('Only an administrator can download the model.'))
      .toBeVisible();
    expect(page.getByRole('button').elements()).toHaveLength(0);
  });
});
