<!--
  The large view of a camera on a page that shows many printers. It reads the
  one printer behind the picture the way the printer's own page does, and only
  while it is open: the live readings, and the commands with who may send them.
-->
<script lang="ts">
  import {
    type Cameras,
    DeviceCommands,
    LiveTelemetry,
  } from '@prusa/connect-ui/data';
  import { STATE_PATH, textAt } from '@prusa/connect-ui/domain';
  import {
    CameraMonitor,
    CommandAnnouncer,
    printerHref,
  } from '@prusa/connect-ui/shell';

  import { client } from './client';
  import type { AppContext } from './screens';

  let {
    ctx,
    cameras,
    camera,
    onSwitch,
    onClose,
    within,
  }: {
    ctx: AppContext;
    cameras: Cameras;
    /** The camera on screen, by name. */
    camera: string;
    onSwitch: (camera: string) => void;
    onClose: () => void;
    /** The modal the view is opened from, such as the dashboard's wall view. */
    within?: HTMLElement | undefined;
  } = $props();

  // A word, so a list read again does not start the printer's reads again.
  const deviceId = $derived(
    cameras.items.find((row) => row.name === camera)?.device_id,
  );
  const device = $derived(
    deviceId === undefined ? undefined : ctx.fleet.device(deviceId),
  );
  const name = $derived(
    device === undefined || device.name === ''
      ? (deviceId ?? camera)
      : device.name,
  );
  const feeds = $derived(
    cameras.items
      .filter((row) => row.device_id === deviceId)
      .map((row) => cameras.of(row)),
  );

  const principal = $derived(ctx.session.principal?.id);
  const telemetry = $derived(
    deviceId === undefined
      ? undefined
      : new LiveTelemetry(
          client,
          deviceId,
          principal === undefined ? {} : { principal },
        ),
  );
  const commands = $derived(
    deviceId === undefined ? undefined : new DeviceCommands(client, deviceId),
  );

  $effect(() => telemetry?.listen());
  $effect(() => {
    const store = commands;

    return () => {
      store?.abort();
    };
  });
  // An accepted command stays pending until the printer reports a new state.
  $effect(() => {
    const live = telemetry?.value(STATE_PATH);
    commands?.observe(
      typeof live === 'string' ? live : device && textAt(device, STATE_PATH),
    );
  });
  const refusals = new CommandAnnouncer();
  $effect(() => {
    if (deviceId !== undefined) refusals.observe(deviceId, commands?.last);
  });

  const port = $derived.by(() => {
    const store = commands;

    return store === undefined
      ? undefined
      : {
          sending: store.sending,
          pending: store.pending,
          onCommand: (verb: string, args?: Readonly<Record<string, string>>) =>
            store.send(verb, args),
        };
  });
</script>

<CameraMonitor
  {camera}
  {feeds}
  {name}
  printer={device && telemetry && port
    ? {
        device,
        telemetry,
        commands: port,
        thumbnailFor: (path: string) => ctx.deviceThumbnail?.(device.id, path),
      }
    : undefined}
  href={deviceId === undefined ? undefined : printerHref(deviceId)}
  {onSwitch}
  {onClose}
  {within}
/>
