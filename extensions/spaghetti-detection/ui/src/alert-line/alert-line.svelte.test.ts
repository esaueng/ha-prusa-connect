import { describe, expect, it } from 'vitest';
import { page } from 'vitest/browser';
import { render } from 'vitest-browser-svelte';

import { ago, moduleOn, ok, PRINTER, ROUTES } from '../test/module';

const standing = { printer: PRINTER, alert: 'a1', raised: ago(10) };

describe('the line on a printer card', () => {
  it('leads to the tab while an alert stands', async () => {
    const stub = moduleOn({ [ROUTES.alerts]: [ok({ items: [standing] })] });
    const Line = stub.registered.deviceCard.alert!;
    await render(Line, { deviceId: PRINTER });
    await expect
      .element(
        page.getByRole('link', { name: 'This print looks like it failed' }),
      )
      .toHaveAttribute(
        'href',
        '/printers/mk4/com.github.aux.esaueng.spaghetti-detection.spaghetti',
      );
  });

  it('says that the print is paused', async () => {
    const paused = { ...standing, pause: 'paused' };
    const stub = moduleOn({ [ROUTES.alerts]: [ok({ items: [paused] })] });
    await render(stub.registered.deviceCard.alert!, { deviceId: PRINTER });
    await expect.element(page.getByRole('link')).toMatchTextContent('Paused:');
  });

  it('draws nothing for the other printers, and reads once for all', async () => {
    const stub = moduleOn({ [ROUTES.alerts]: [ok({ items: [standing] })] });
    const Line = stub.registered.deviceCard.alert!;
    const other = await render(Line, { deviceId: 'mk3' });
    await render(Line, { deviceId: PRINTER });
    await expect.element(page.getByRole('link')).toBeVisible();
    expect(page.getByRole('link').elements()).toHaveLength(1);
    expect(other.container.textContent.trim()).toBe('');
    expect(stub.calls).toHaveLength(1);
  });
});
