// What the pill on a camera's picture says, from what is known of the camera.
import type { LivePhase, StillSource } from '../../data';

export type CameraState =
  /** Nothing to say: the words in the picture say it. */
  | { readonly kind: 'none' }
  | { readonly kind: 'connecting' }
  | { readonly kind: 'live' }
  | { readonly kind: 'reconnecting' }
  /** A still, taken this long ago. */
  | { readonly kind: 'taken'; readonly ageMs: number }
  /** The last still of a camera that does not answer. */
  | { readonly kind: 'silent'; readonly ageMs: number };

/**
 * `phase` is that of the live view the player shows, and undefined while it
 * shows the still. A still that is older than its camera ever leaves between
 * two counts as the last one, even when the server still answers with it.
 */
export const cameraStateOf = (
  still: Pick<StillSource, 'picture' | 'status' | 'lateAfterMs'>,
  keepsStills: boolean,
  phase: LivePhase | undefined,
  now: number,
): CameraState => {
  if (phase === 'connecting' || phase === 'live' || phase === 'reconnecting') {
    return { kind: phase };
  }
  if (still.picture === undefined) return { kind: 'none' };

  const ageMs = Math.max(0, now - still.picture.taken);
  const silent =
    keepsStills && (still.status === 'silent' || ageMs > still.lateAfterMs);

  return { kind: silent ? 'silent' : 'taken', ageMs };
};
