<!-- Omitted Off: a server with firmware updates off draws no Firmware card. -->
<script module lang="ts">
  import { defineMeta } from '@storybook/addon-svelte-csf';

  import { type DataFault, faultOf, type FirmwareOffer } from '../../../data';
  import { fakeDevice } from '../../../test/fakes';
  import PrinterFirmware from './printer-firmware.svelte';
  import type { PrinterFirmwareSource } from './types';

  const { Story } = defineMeta({
    title: 'Parts/Screen components/Printer Detail/Firmware',
    component: PrinterFirmware,
  });

  const FLASH = 'core.command.flash';

  const idle = {
    ...fakeDevice('printer-1', 'MK4S #1042'),
    capabilities: [FLASH],
    firmware: '6.2.3+9171',
    model: 'MK4S',
    state: { '/state': 'IDLE' },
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

  const printing = { ...idle, state: { '/state': 'PRINTING' } };

  const latest = {
    version: '8.0.3',
    name: 'MK4_MK4S_MK3.9_MK3.9S_firmware_8.0.3.bbf',
    size: 3007732,
    sha256: 'e696eafe28060c0297c1d869cc60d8069e1a5f64ababef79d4e7a8306bb9611b',
    release_url:
      'https://github.com/prusa3d/Prusa-Firmware-Buddy/releases/tag/v8.0.3',
    published_at: '2026-11-02T10:00:00Z',
  };

  const available: FirmwareOffer = {
    model: 'MK4S',
    current: '6.2.3+9171',
    status: 'available',
    latest,
  };

  // A store that answers at once and holds what it is given.
  const source = (
    held: Partial<PrinterFirmwareSource>,
  ): PrinterFirmwareSource => ({
    offer: undefined,
    result: undefined,
    error: undefined,
    checking: false,
    updating: false,
    check: () => Promise.resolve(),
    update: () => Promise.resolve(true),
    cancel: () => undefined,
    ...held,
  });

  const flash = (ok: boolean) =>
    ({
      ok,
      command_id: '01JF8Z3W4Q9C2H6V5T7R8N1K0M',
    }) as NonNullable<PrinterFirmwareSource['result']>['flash'];

  const failed: DataFault = faultOf(
    Object.assign(new Error('the SHA-256 is not the one GitHub published'), {
      code: 'core.printer/FIRMWARE_DOWNLOAD_FAILED',
      status: 502,
    }),
  );
</script>

<!-- A newer build, and a printer that can take it now. -->
<Story name="Available" asChild>
  <PrinterFirmware
    device={idle}
    firmware={source({ offer: available })}
    {commands}
  />
</Story>

<!-- The same offer while the printer prints: the button says why it waits. -->
<Story name="Printing" asChild>
  <PrinterFirmware
    device={printing}
    firmware={source({ offer: available })}
    {commands}
  />
</Story>

<Story name="Up To Date" asChild>
  <PrinterFirmware
    device={{ ...idle, firmware: '8.0.3' }}
    firmware={source({
      offer: { ...available, current: '8.0.3', status: 'current' },
    })}
  />
</Story>

<Story name="Loading" asChild>
  <PrinterFirmware device={idle} firmware={source({ checking: true })} />
</Story>

<Story name="Updating" asChild>
  <PrinterFirmware
    device={idle}
    firmware={source({ offer: available, updating: true })}
  />
</Story>

<Story name="Installing" asChild>
  <PrinterFirmware
    device={idle}
    firmware={source({
      offer: available,
      result: {
        version: '8.0.3',
        path: `usb/${latest.name}`,
        transfer: {} as NonNullable<
          PrinterFirmwareSource['result']
        >['transfer'],
        flash: flash(true),
      },
    })}
  />
</Story>

<!-- The file landed and the printer said no to the flash. -->
<Story name="Printer Refused" asChild>
  <PrinterFirmware
    device={idle}
    firmware={source({
      offer: available,
      result: {
        version: '8.0.3',
        path: `usb/${latest.name}`,
        transfer: {} as NonNullable<
          PrinterFirmwareSource['result']
        >['transfer'],
        flash: flash(false),
      },
    })}
  />
</Story>

<Story name="Failed" asChild>
  <PrinterFirmware
    device={idle}
    firmware={source({ offer: available, error: failed })}
  />
</Story>

<!-- The MINI builds come one per language pair, so none is picked for the person. -->
<Story name="Several Builds" asChild>
  <PrinterFirmware
    device={{ ...idle, model: 'MINI', firmware: '6.2.3' }}
    firmware={source({
      offer: {
        model: 'MINI',
        current: '6.2.3',
        status: 'unavailable',
        reason: 'several_builds',
      },
    })}
  />
</Story>

<Story name="Unreachable" asChild>
  <PrinterFirmware
    device={idle}
    firmware={source({
      offer: {
        model: 'MK4S',
        current: '6.2.3+9171',
        status: 'unavailable',
        reason: 'catalogue_unreachable',
      },
    })}
  />
</Story>
