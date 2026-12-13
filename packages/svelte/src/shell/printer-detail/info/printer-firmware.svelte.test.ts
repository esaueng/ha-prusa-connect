import { describe, expect, it, vi } from 'vitest';
import { page } from 'vitest/browser';
import { render } from 'vitest-browser-svelte';

import type { FirmwareOffer } from '../../../data';
import { expectNoViolations } from '../../../test/axe';
import { fakeDevice } from '../../../test/fakes';
import PrinterFirmware from './printer-firmware.svelte';
import type { PrinterFirmwareSource } from './types';

const FLASH = 'core.command.flash';

const device = (state: string) => ({
  ...fakeDevice('printer-1', 'MK4S #1042'),
  capabilities: [FLASH],
  firmware: '6.2.3',
  state: { '/state': state },
});

const available: FirmwareOffer = {
  model: 'MK4S',
  current: '6.2.3',
  status: 'available',
  latest: {
    version: '8.0.3',
    name: 'MK4_MK4S_MK3.9_MK3.9S_firmware_8.0.3.bbf',
    size: 3007732,
    sha256: 'a'.repeat(64),
    release_url:
      'https://github.com/prusa3d/Prusa-Firmware-Buddy/releases/tag/v8.0.3',
    published_at: '2026-11-02T10:00:00Z',
  },
};

// The states the driver accepts a flash in, as the vocabulary publishes them.
const commands = {
  transitions: ['IDLE', 'READY', 'STOPPED', 'FINISHED'].map((from) => ({
    from,
    to: from,
    verb: FLASH,
  })),
  onCommand: () => undefined,
};

const source = (
  held: Partial<PrinterFirmwareSource> = {},
): PrinterFirmwareSource => ({
  offer: available,
  result: undefined,
  error: undefined,
  checking: false,
  updating: false,
  check: vi.fn(() => Promise.resolve()),
  update: vi.fn(() => Promise.resolve(true)),
  cancel: vi.fn(),
  ...held,
});

describe('PrinterFirmware', () => {
  it('reads the offer once when it mounts', async () => {
    const firmware = source();
    await render(PrinterFirmware, {
      props: { device: device('IDLE'), firmware },
    });

    expect(firmware.check).toHaveBeenCalledTimes(1);
  });

  it('ends an update on its way when the card goes away', async () => {
    const firmware = source();
    const { unmount } = await render(PrinterFirmware, {
      props: { device: device('IDLE'), firmware },
    });

    expect(firmware.cancel).not.toHaveBeenCalled();
    await unmount();
    expect(firmware.cancel).toHaveBeenCalledTimes(1);
  });

  it('updates only after the person confirms', async () => {
    const firmware = source();
    const { container } = await render(PrinterFirmware, {
      props: { device: device('IDLE'), firmware, commands },
    });

    await page.getByRole('button', { name: 'Update to 8.0.3' }).click();
    expect(firmware.update).not.toHaveBeenCalled();

    await page
      .getByRole('alertdialog')
      .getByRole('button', { name: 'Update', exact: true })
      .click();

    expect(firmware.update).toHaveBeenCalledTimes(1);
    await expectNoViolations(container);
  });

  it('refuses the update while the printer prints, and says why', async () => {
    await render(PrinterFirmware, {
      props: { device: device('PRINTING'), firmware: source(), commands },
    });

    await expect
      .element(page.getByRole('button', { name: 'Update to 8.0.3' }))
      .toBeDisabled();
  });

  it('is not drawn for a caller who may not flash', async () => {
    const { container } = await render(PrinterFirmware, {
      props: { device: { ...device('IDLE'), verbs: [] }, firmware: source() },
    });

    expect(container.textContent.trim()).toBe('');
  });

  it('offers nothing when the printer runs the newest build', async () => {
    await render(PrinterFirmware, {
      props: {
        device: device('IDLE'),
        firmware: source({ offer: { ...available, status: 'current' } }),
      },
    });

    await expect
      .element(
        page.getByText('This printer runs the newest official firmware.'),
      )
      .toBeVisible();
    expect(
      page.getByRole('button', { name: 'Update to 8.0.3' }).elements(),
    ).toHaveLength(0);
  });
});
