import { describe, expect, it, vi } from 'vitest';
import { page } from 'vitest/browser';
import { render } from 'vitest-browser-svelte';

import type { Answer, Stub, StubOptions } from '../test/host';
import {
  ago,
  alert,
  fleetOf,
  moduleOn,
  ok,
  PRINTER,
  printer,
  refusal,
  ROUTES,
} from '../test/module';

const draw = async (
  answers: readonly Answer[],
  options: StubOptions = {},
  routed: Readonly<Record<string, readonly Answer[]>> = {},
) => {
  const stub = moduleOn({ [ROUTES.printer]: answers, ...routed }, options);
  const Tab = stub.registered.deviceTab.spaghetti!;
  const view = await render(Tab, { deviceId: PRINTER });

  return { stub, view };
};

/** The calls that changed something. */
const changes = (stub: Stub) =>
  stub.calls
    .filter(({ method }) => method !== 'GET')
    .map(({ method, url, body }) => ({
      method,
      path: new URL(url, 'http://module.test').pathname,
      search: new URL(url, 'http://module.test').searchParams,
      body: body === undefined ? undefined : (JSON.parse(body) as unknown),
    }));

const pause = () => page.getByRole('switch', { name: 'Pause the print' });
const looks = () => page.getByRole('switch', { name: 'Look at the pictures' });

describe('the Spaghetti tab', () => {
  it('shows the scores and the last pictures of a print', async () => {
    await draw([ok(printer())]);
    await expect
      .element(page.getByTestId('now'))
      .toMatchTextContent('Watching benchy.bgcode');
    await expect.element(page.getByText('11%').first()).toBeVisible();

    const sources = page
      .getByTestId('pictures')
      .getByRole('img')
      .elements()
      .map((img) => (img as HTMLImageElement).getAttribute('src'));
    // The newest is first.
    expect(sources).toEqual([
      `${ROUTES.printer}/readings/30-cam/picture`,
      `${ROUTES.printer}/readings/60-cam/picture`,
      `${ROUTES.printer}/readings/90-cam/picture`,
    ]);
  });

  it('says so when a picture does not come', async () => {
    await draw([ok(printer())]);
    await expect
      .element(page.getByText('This picture is not available').first())
      .toBeVisible();
  });

  it('points to the settings while the model is missing', async () => {
    await draw([ok(printer({ detector: 'missing', readings: [] }))]);
    await expect
      .element(page.getByRole('link', { name: 'Open the settings' }))
      .toHaveAttribute(
        'href',
        '/settings/extensions/com.github.aux.esaueng.spaghetti-detection/com.github.aux.esaueng.spaghetti-detection.detector',
      );
  });

  it('points to the cameras when none stores pictures', async () => {
    await draw([ok(printer({ pictured: ago(3600), readings: [] }))]);
    await expect
      .element(page.getByTestId('now'))
      .toMatchTextContent('There are no pictures to look at');
    await expect
      .element(page.getByRole('link', { name: 'Open the cameras' }))
      .toHaveAttribute('href', '/printers/mk4/cameras');
  });

  it('claims nothing about a printer that does not print', async () => {
    await draw([ok(printer({ readings: [] }))], { fleet: fleetOf('IDLE') });
    await expect
      .element(page.getByTestId('now'))
      .toMatchTextContent('The printer is not printing');
    expect(page.getByRole('alert').elements()).toHaveLength(0);
  });

  it('shows an alert with its pictures until a person says it is fine', async () => {
    const { stub } = await draw(
      [ok(printer({ alerts: [alert({ pause: 'paused' })] }))],
      {},
      {
        [ROUTES.dismiss]: [
          ok(printer({ alerts: [alert({ end: 'dismissed', ended: ago(0) })] })),
        ],
      },
    );
    const raised = page.getByRole('alert');
    await expect
      .element(raised)
      .toMatchTextContent('This print looks like it failed');
    await expect.element(raised).toMatchTextContent('The print is paused.');
    // The pictures are in the alert alone, and not once more under the scores.
    expect(page.getByRole('figure').elements()).toHaveLength(3);
    expect(raised.getByRole('figure').elements()).toHaveLength(3);

    await page.getByRole('button', { name: 'The print is fine' }).click();
    await expect.element(page.getByText('Marked as fine')).toBeVisible();
    expect(page.getByRole('alert').elements()).toHaveLength(0);
    expect(changes(stub).map(({ path }) => path)).toEqual([ROUTES.dismiss]);
  });

  it.each([
    [undefined, 'The print goes on.'],
    ['failed' as const, 'The printer did not pause.'],
  ])('says what became of the pause: %s', async (state, line) => {
    const raised = alert(state === undefined ? {} : { pause: state });
    await draw([ok(printer({ alerts: [raised] }))]);
    await expect.element(page.getByRole('alert')).toMatchTextContent(line);
  });

  it('sends one choice and keeps the other', async () => {
    const { stub } = await draw([
      ok(printer()),
      ok(printer({ sensitivity: 'high' })),
    ]);
    await page.getByRole('radio', { name: 'More alerts' }).click();
    await expect
      .element(page.getByRole('radio', { name: 'More alerts' }))
      .toBeChecked();
    expect(changes(stub)).toMatchObject([
      {
        method: 'PUT',
        path: ROUTES.printer,
        body: { enabled: true, sensitivity: 'high' },
      },
    ]);
  });

  it('shows the switch as it was after a refusal, and why', async () => {
    await draw([
      ok(printer()),
      refusal(503, 'spaghetti-detection/STORE_FAILED'),
      ok(printer()),
    ]);
    await looks().click();
    await expect
      .element(page.getByRole('alert'))
      .toMatchTextContent('The files of the extension could not be read');
    await expect.element(looks()).toBeChecked();
  });
});

describe('the switch that lets the module pause', () => {
  it('writes the grant as the person, and takes it back', async () => {
    const { stub } = await draw(
      [ok(printer()), ok(printer({ pauses: true })), ok(printer())],
      {},
      { [ROUTES.grants]: [ok({}, 201), { status: 204, body: undefined }] },
    );
    await expect.element(pause()).not.toBeChecked();
    await pause().click();
    await expect.element(pause()).toBeChecked();
    await pause().click();
    await expect.element(pause()).not.toBeChecked();

    const [written, withdrawn] = changes(stub);
    expect(written).toMatchObject({
      method: 'POST',
      path: ROUTES.grants,
      body: { relation: 'operator', subject: 'sink:test' },
    });
    expect(withdrawn).toMatchObject({ method: 'DELETE', path: ROUTES.grants });
    expect(Object.fromEntries(withdrawn!.search)).toEqual({
      relation: 'operator',
      subject: 'sink:test',
    });
  });

  it('stays off when the server refuses the grant', async () => {
    await draw(
      [ok(printer())],
      {},
      { [ROUTES.grants]: [refusal(403, 'core.authz/FORBIDDEN')] },
    );
    await pause().click();
    await expect.element(page.getByRole('alert')).toBeVisible();
    await expect.element(pause()).not.toBeChecked();
  });

  it('says so when another permission still allows it', async () => {
    await draw(
      [ok(printer({ pauses: true }))],
      {},
      { [ROUTES.grants]: [{ status: 204, body: undefined }] },
    );
    await pause().click();
    await expect
      .element(page.getByText(/may still operate this printer/u))
      .toBeVisible();
    await expect.element(pause()).toBeChecked();
  });

  it('is for a person who administers the printer', async () => {
    await draw([ok(printer())], {
      fleet: fleetOf('PRINTING', ['observe', 'operate']),
    });
    await expect.element(looks()).toBeEnabled();
    await expect.element(pause()).toBeDisabled();
  });

  it('and nothing can be changed by a person who only looks', async () => {
    await draw([ok(printer({ may_change: false, alerts: [alert()] }))], {
      fleet: fleetOf('PRINTING', ['observe']),
    });
    await expect.element(looks()).toBeDisabled();
    await expect.element(pause()).toBeDisabled();
    expect(
      page.getByRole('button', { name: 'The print is fine' }).elements(),
    ).toHaveLength(0);
  });
});

describe('the reads of the tab', () => {
  it('end when the tab is closed', async () => {
    const clear = vi.spyOn(globalThis, 'clearInterval');
    const { view } = await draw([ok(printer())]);
    await expect.element(page.getByTestId('now')).toBeVisible();
    const before = clear.mock.calls.length;
    await view.unmount();
    expect(clear.mock.calls.length).toBeGreaterThan(before);
    clear.mockRestore();
  });

  it('are of the printer the page went to', async () => {
    const mk3 = ROUTES.printer.replace(PRINTER, 'mk3');
    const { stub, view } = await draw(
      [ok(printer())],
      {},
      { [mk3]: [ok(printer({ detector: 'missing' }))] },
    );
    await expect.element(page.getByTestId('now')).toBeVisible();
    await view.rerender({ deviceId: 'mk3' });
    await expect
      .element(page.getByTestId('now'))
      .toMatchTextContent('The model is not on the server yet');
    expect(stub.calls.at(-1)?.url).toBe(mk3);
  });
});
