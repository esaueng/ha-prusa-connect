import { describe, expect, it, vi } from 'vitest';
import { page, userEvent } from 'vitest/browser';
import { render } from 'vitest-browser-svelte';

import { capabilityFor, LIFECYCLE_VERBS, type Device } from '../../domain';
import { formatDuration } from '../../i18n';
import { expectNoViolations } from '../../test/axe';
import { fakeDevice } from '../../test/fakes';
import { cameraFeed } from '../camera-player/camera.fixtures';
import CameraMonitor from './camera-monitor.svelte';
import type { CameraMonitorProps, MonitoredPrinter } from './types';

const REMAINING_MS = 1_860_000;

const JOB = {
  display_name: 'Enclosure_Panel_Left.gcode',
  id: 'job-1',
  device_job_id: '14',
  path: 'usb/Enclosure_Panel_Left.gcode',
  progress: 64,
  running: true,
  state: 'PRINTING',
  time_remaining_ms: REMAINING_MS,
};

const printer = (
  state: string,
  over: Partial<Device> = {},
  onCommand: MonitoredPrinter['commands']['onCommand'] = () => undefined,
): MonitoredPrinter => ({
  device: {
    ...fakeDevice('p1', 'MK4S Left'),
    capabilities: LIFECYCLE_VERBS.map(capabilityFor),
    ...over,
    state: {
      '/state': state,
      '/tools/0/nozzle_temp': 215,
      '/tools/0/nozzle_target_temp': 220,
      '/temperature/bed': 60,
      ...over.state,
    },
  },
  telemetry: { value: () => undefined, points: () => [] },
  commands: { onCommand },
});

const props = (over: Partial<CameraMonitorProps> = {}): CameraMonitorProps => ({
  camera: 'bed-cam',
  feeds: [cameraFeed()],
  name: 'MK4S Left',
  href: '/printers/p1',
  onSwitch: () => undefined,
  onClose: () => undefined,
  ...over,
});

const dialog = () => page.getByRole('dialog', { name: 'MK4S Left' });

describe('CameraMonitor', () => {
  it('opens live, with the print beside the picture', async () => {
    await render(CameraMonitor, {
      props: props({ printer: printer('PRINTING', { job: JOB }) }),
    });

    await expect.element(dialog()).toBeVisible();
    await expect
      .element(dialog().getByRole('button', { name: 'Stop bed-cam' }))
      .toBeInTheDocument();
    await expect.element(dialog().getByText('64%')).toBeVisible();
    await expect
      .element(dialog().getByText(formatDuration(REMAINING_MS / 1000)))
      .toBeVisible();
    await expect.element(dialog().getByText('Finishes at')).toBeVisible();
    await expect
      .element(dialog().getByRole('link', { name: 'Open the printer' }))
      .toHaveAttribute('href', '/printers/p1');
    expect(dialog().element().textContent).toContain('215');
    await expectNoViolations(dialog().element());
  });

  it('draws the chamber only for a printer that reports one', async () => {
    const { rerender } = await render(CameraMonitor, {
      props: props({ printer: printer('PRINTING', { job: JOB }) }),
    });
    await expect.element(dialog().getByText('Nozzle')).toBeInTheDocument();
    expect(dialog().getByText('Chamber').elements()).toEqual([]);

    await rerender({
      printer: printer('PRINTING', {
        job: JOB,
        state: { '/temperature/chamber': 38 },
      }),
    });

    await expect.element(dialog().getByText('Chamber')).toBeInTheDocument();
  });

  it('pauses the print, and asks before it stops one', async () => {
    const onCommand = vi.fn();
    await render(CameraMonitor, {
      props: props({
        printer: printer('PRINTING', { job: JOB }, onCommand),
      }),
    });

    await dialog().getByRole('button', { name: 'Pause' }).click();
    expect(onCommand).toHaveBeenCalledExactlyOnceWith(
      'core.command.pause_print',
      undefined,
    );

    onCommand.mockClear();
    await dialog().getByRole('button', { name: 'Stop', exact: true }).click();
    await expect.element(page.getByRole('alertdialog')).toBeVisible();
    expect(onCommand).not.toHaveBeenCalled();
  });

  it('shows an idle printer as its state only', async () => {
    await render(CameraMonitor, {
      props: props({ printer: printer('IDLE') }),
    });

    await expect.element(dialog().getByText('Idle')).toBeVisible();
    expect(dialog().getByRole('progressbar').elements()).toEqual([]);
    expect(dialog().getByText('Nozzle').elements()).toEqual([]);
    expect(dialog().getByRole('button', { name: 'Pause' }).elements()).toEqual(
      [],
    );
  });

  it('switches between the cameras of a printer', async () => {
    const onSwitch = vi.fn();
    const { rerender } = await render(CameraMonitor, {
      props: props({
        feeds: [cameraFeed(), cameraFeed({ camera: { name: 'side-cam' } })],
        onSwitch,
      }),
    });

    await dialog().getByRole('radio', { name: 'side-cam' }).click();
    expect(onSwitch).toHaveBeenCalledExactlyOnceWith('side-cam');

    // A press on the camera that shows leaves it.
    await rerender({ camera: 'side-cam' });
    await dialog().getByRole('radio', { name: 'side-cam' }).click();
    expect(onSwitch).toHaveBeenCalledOnce();
  });

  it('offers no switch for one camera', async () => {
    await render(CameraMonitor, { props: props() });

    await expect.element(dialog()).toBeVisible();
    expect(dialog().getByRole('radio').elements()).toEqual([]);
  });

  it('puts the focus on Close, and closes on one Escape', async () => {
    const onClose = vi.fn();
    await render(CameraMonitor, { props: props({ onClose }) });

    await expect
      .element(dialog().getByRole('button', { name: 'Close' }))
      .toHaveFocus();
    await userEvent.keyboard('{Escape}');

    expect(onClose).toHaveBeenCalledOnce();
  });

  it('opens inside the wall view it was opened from', async () => {
    const kiosk = document.createElement('dialog');
    document.body.append(kiosk);
    kiosk.showModal();

    try {
      await render(CameraMonitor, { props: props({ within: kiosk }) });

      await expect.element(dialog()).toBeVisible();
      expect(kiosk.contains(dialog().element())).toBe(true);
    } finally {
      kiosk.close();
      kiosk.remove();
    }
  });
});
