<script module lang="ts">
  import { defineMeta } from '@storybook/addon-svelte-csf';

  import { capabilityFor, LIFECYCLE_VERBS, type Device } from '../../domain';
  import { fakeDevice } from '../../test/fakes';
  import { cameraFeed } from '../camera-player/camera.fixtures';
  import CameraMonitor from './camera-monitor.svelte';
  import type { CameraMonitorProps, MonitoredPrinter } from './types';

  const { Story } = defineMeta({
    title: 'Parts/Screen components/Camera monitor',
    component: CameraMonitor,
  });

  const printer = (
    state: string,
    over: Partial<Device> = {},
  ): MonitoredPrinter => ({
    device: {
      ...fakeDevice('p1', 'CORE One #1042'),
      model: 'CORE One',
      capabilities: LIFECYCLE_VERBS.map(capabilityFor),
      ...over,
      state: {
        '/state': state,
        '/tools/0/nozzle_temp': 214.6,
        '/tools/0/nozzle_target_temp': 215,
        '/temperature/bed': 60,
        '/temperature/bed_target': 60,
        ...over.state,
      },
    },
    telemetry: { value: () => undefined, points: () => [] },
    commands: { onCommand: () => undefined },
  });

  const JOB = {
    display_name: 'Enclosure_Panel_Left.bgcode',
    id: '65d10bad-b890-4dc6-8fd2-c1cf626f8ea2',
    device_job_id: '14',
    path: 'usb/Enclosure_Panel_Left.bgcode',
    progress: 64,
    running: true,
    state: 'PRINTING',
    time_remaining_ms: 1_860_000,
  };

  const PRINTING = printer('PRINTING', {
    job: JOB,
    state: {
      '/temperature/chamber': 38,
      '/temperature/chamber_target': 45,
    },
  });

  const BED = cameraFeed();
  const SIDE = cameraFeed({ camera: { name: 'side-cam' } });

  const args = (
    over: Partial<CameraMonitorProps> = {},
  ): CameraMonitorProps => ({
    camera: 'bed-cam',
    feeds: [BED],
    name: 'CORE One #1042',
    href: '#/printers/p1',
    onSwitch: () => undefined,
    onClose: () => undefined,
    ...over,
  });
</script>

<!-- A running print beside its live picture, on a printer with a chamber. -->
<Story name="Printing" asChild>
  <CameraMonitor {...args({ printer: PRINTING })} />
</Story>

<!-- A printer with two cameras: the switcher names both. -->
<Story name="Two Cameras" asChild>
  <CameraMonitor {...args({ printer: PRINTING, feeds: [BED, SIDE] })} />
</Story>

<Story name="Paused" asChild>
  <CameraMonitor
    {...args({
      printer: printer('PAUSED', { job: { ...JOB, state: 'PAUSED' } }),
    })}
  />
</Story>

<!-- The printer waits for hands, and says why in its own words. -->
<Story name="Attention" asChild>
  <CameraMonitor
    {...args({
      printer: {
        ...printer('ATTENTION', { job: JOB }),
        statusNote: 'The filament ran out. Load a new spool and resume.',
      },
    })}
  />
</Story>

<!-- No print on the bed: the state, the way to the printer and nothing else. -->
<Story name="Idle" asChild>
  <CameraMonitor {...args({ printer: printer('IDLE') })} />
</Story>

<!-- The live view failed. The last picture stays, with why and a way to try again. -->
<Story name="Live View Failed" asChild>
  <CameraMonitor
    {...args({
      printer: PRINTING,
      feeds: [cameraFeed({ live: { phase: 'failed' } })],
    })}
  />
</Story>

<!-- The camera is known before its printer is read. -->
<Story name="Printer Not Read Yet" asChild>
  <CameraMonitor {...args()} />
</Story>
