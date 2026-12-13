import { describe, expect, it } from 'vitest';

import {
  DeviceFirmware,
  type DeviceFirmwareClient,
  type FirmwareOffer,
  type FirmwareUpdateResult,
} from './device-firmware.svelte';
import { StubApiError } from './stubs';

const SHA = 'a'.repeat(64);

const available: FirmwareOffer = {
  model: 'MK4',
  current: '6.2.0',
  status: 'available',
  latest: {
    version: '8.0.3',
    name: 'MK4_MK4S_MK3.9_MK3.9S_firmware_8.0.3.bbf',
    size: 3007732,
    sha256: SHA,
    release_url:
      'https://github.com/prusa3d/Prusa-Firmware-Buddy/releases/tag/v8.0.3',
    published_at: '2026-11-02T10:00:00Z',
  },
};

const flashed = (ok: boolean): FirmwareUpdateResult => ({
  version: '8.0.3',
  path: 'usb/MK4_MK4S_MK3.9_MK3.9S_firmware_8.0.3.bbf',
  transfer: {} as FirmwareUpdateResult['transfer'],
  flash: { ok, command_id: 'cmd-1' },
});

interface Held {
  client: DeviceFirmwareClient;
  updates: { version: string; sha256: string }[];
}

const clientFor = (
  offer: FirmwareOffer,
  answer: FirmwareUpdateResult | StubApiError = flashed(true),
): Held => {
  const held: Held = {
    updates: [],
    client: {
      getDeviceFirmware: () => Promise.resolve(offer),
      updateDeviceFirmware: (request) => {
        held.updates.push(request.body);
        if (answer instanceof StubApiError) return Promise.reject(answer);

        return Promise.resolve(answer);
      },
    },
  };

  return held;
};

describe('DeviceFirmware', () => {
  it('reads the offer', async () => {
    const store = new DeviceFirmware(clientFor(available).client, 'p1');
    await store.check();

    expect(store.offer?.latest?.version).toBe('8.0.3');
    expect(store.checking).toBe(false);
    expect(store.error).toBeUndefined();
  });

  it('sends back exactly the build the offer named', async () => {
    const held = clientFor(available);
    const store = new DeviceFirmware(held.client, 'p1');
    await store.check();

    await expect(store.update()).resolves.toBe(true);
    expect(held.updates).toEqual([{ version: '8.0.3', sha256: SHA }]);
    expect(store.result?.flash.ok).toBe(true);
    expect(store.updating).toBe(false);
  });

  it('sends nothing before the offer is read or when nothing is available', async () => {
    const held = clientFor({ ...available, status: 'current' });
    const store = new DeviceFirmware(held.client, 'p1');

    await expect(store.update()).resolves.toBe(false);
    await store.check();
    await expect(store.update()).resolves.toBe(false);
    expect(held.updates).toEqual([]);
  });

  it('keeps a refusal by its code', async () => {
    const held = clientFor(
      available,
      new StubApiError('core.printer/FIRMWARE_OFFER_CHANGED', 409),
    );
    const store = new DeviceFirmware(held.client, 'p1');
    await store.check();

    await expect(store.update()).resolves.toBe(false);
    expect(store.error?.code).toBe('core.printer/FIRMWARE_OFFER_CHANGED');
  });

  it('reports a flash the printer refused as not done', async () => {
    const store = new DeviceFirmware(
      clientFor(available, flashed(false)).client,
      'p1',
    );
    await store.check();

    await expect(store.update()).resolves.toBe(false);
    expect(store.result?.flash.ok).toBe(false);
  });

  it('ends an update on its way when cancelled, and records no fault', async () => {
    let seen: AbortSignal | undefined;
    const client: DeviceFirmwareClient = {
      getDeviceFirmware: () => Promise.resolve(available),
      updateDeviceFirmware: (_request, signal) => {
        seen = signal;

        return new Promise((_resolve, reject) => {
          signal?.addEventListener('abort', () => {
            reject(new DOMException('aborted', 'AbortError'));
          });
        });
      },
    };
    const store = new DeviceFirmware(client, 'p1');
    await store.check();

    const running = store.update();
    expect(store.updating).toBe(true);
    store.cancel();

    await expect(running).resolves.toBe(false);
    expect(seen?.aborted).toBe(true);
    expect(store.error).toBeUndefined();
    expect(store.updating).toBe(false);
  });
});
