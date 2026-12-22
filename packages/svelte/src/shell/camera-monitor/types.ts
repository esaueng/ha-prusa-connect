import type { Device } from '../../domain';
import type { CameraFeed } from '../camera-player';
import type { CommandPort, TelemetrySource } from '../printer-detail/types';

/** The printer beside its picture. */
export interface MonitoredPrinter {
  readonly device: Device;
  /** The live readings, which outrank the record for a path both carry. */
  readonly telemetry: TelemetrySource;
  readonly commands: CommandPort;
  /** The picture of the plate behind the file that prints. */
  readonly thumbnailFor?: ((path: string) => string | undefined) | undefined;
  /** What is wrong with the printer, in words, when something is. */
  readonly statusNote?: string | undefined;
}

export interface CameraMonitorProps {
  /** The camera on screen, by name. The view is shut while it is undefined. */
  camera: string | undefined;
  /** The cameras of the printer. With more than one, a person can switch. */
  feeds: readonly CameraFeed[];
  /** The name of the printer, known before its record is. */
  name: string;
  printer?: MonitoredPrinter | undefined;
  /** The printer's own page. Absent when the view is opened from it. */
  href?: string | undefined;
  onSwitch: (camera: string) => void;
  onClose: () => void;
  /** The modal the view is opened from, such as the dashboard's wall view. */
  within?: HTMLElement | undefined;
}
