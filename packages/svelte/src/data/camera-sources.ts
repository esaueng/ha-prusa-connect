// What a pane is handed to draw one camera.
import type { LiveSource } from './camera-live.svelte';
import type { StillSource } from './camera-still.svelte';
import type { Camera } from './services/cameras';

/** One camera as its picture draws it, with the live view it can play. */
export interface CameraSources {
  readonly camera: Camera;
  readonly still: StillSource;
  /** Absent for a camera that streams nothing. */
  readonly live?: LiveSource | undefined;
}
