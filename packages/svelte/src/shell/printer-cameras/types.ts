import type { Snippet } from 'svelte';

import type { Camera, CameraSettings, DataFault } from '../../data';
import type { CameraFeed } from '../camera-player';

/**
 * The catalogue key that names each core camera type: the one the app
 * declares a new camera as, and the ones a camera declared before it, or in
 * the configuration file, may carry.
 */
export const CAMERA_TYPE_KEYS: Readonly<Record<string, string>> = {
  generic: 'printerCameras.type.generic',
  push: 'printerCameras.type.push',
  mjpeg: 'printerCameras.type.mjpeg',
  rtsp: 'printerCameras.type.rtsp',
};

/** What the tab reads of the camera settings store. */
export type CameraSettingsSource = Pick<
  CameraSettings,
  | 'allowed'
  | 'error'
  | 'failed'
  | 'items'
  | 'loaded'
  | 'of'
  | 'pending'
  | 'remove'
  | 'save'
  | 'types'
>;

/** One printer a camera may be moved to. */
export interface CameraPrinterChoice {
  readonly id: string;
  readonly label: string;
}

export interface PrinterCamerasPanelProps {
  /** The printer on screen. A new camera watches it. */
  deviceId: string;
  printerName: string;
  /** The cameras that watch this printer, as the camera listing answered. */
  cameras: readonly Camera[];
  /** The listing has answered at least once. */
  loaded: boolean;
  /** Why the listing did not answer, drawn in place of the cameras. */
  error?: DataFault | undefined;
  /** Each camera's pictures and live view. */
  feedOf: (camera: Camera) => CameraFeed;
  /** Opens the large view of a camera. */
  onOpenCamera?: ((camera: string) => void) | undefined;
  /**
   * The declared cameras. The tab offers to add, change and remove cameras
   * only when the store says the person may.
   */
  settings: CameraSettingsSource;
  /** Every printer a camera may watch, this one included. */
  printers: readonly CameraPrinterChoice[];
  /** The full address a push camera sends its pictures to. */
  pushUrlOf: (camera: string) => string;
  /** Drawn beside each camera's picture: the sections modules add for it. */
  foot?: Snippet<[string]> | undefined;
}
