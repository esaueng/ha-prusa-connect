import type { Snippet } from 'svelte';

import type { Camera, CameraSources } from '../../data';

/** One camera as a player draws it. */
export interface CameraFeed extends CameraSources {
  /**
   * A module's own live view, for a camera of a type a module offers
   * (ADR-20261106-km2). It is drawn in place of the core's.
   */
  readonly view?: Snippet<[Camera]> | undefined;
}

/**
 * How much a player offers:
 *
 * - `full`: every control, for a camera that is the subject of its card
 * - `tile`: the live view, a new picture and the large view, for one of many
 * - `passive`: the picture and its state, for a player inside a link
 */
export type CameraPlayerVariant = 'full' | 'tile' | 'passive';

export interface CameraPlayerProps {
  feed: CameraFeed;
  /** The printer the camera watches. It names the controls and a saved picture. */
  name: string;
  /** What a screen reader says the picture is. */
  alt: string;
  variant?: CameraPlayerVariant;
  /**
   * `ratio` keeps 16:9 at any width, and `fill` takes the box it is given.
   * Either way the picture is whole.
   */
  fit?: 'ratio' | 'fill';
  /** Against the edges of a card, so with no corner of its own. */
  flush?: boolean;
  /** Reads a picture at each multiple of this on the clock, not at the camera's pace. */
  everyMs?: number | undefined;
  /**
   * Whether it offers the live view. A page of many cameras that would hold
   * a stream per picture leaves it to the large view.
   */
  playable?: boolean;
  /** Starts on the live view. */
  startLive?: boolean;
  /**
   * Starts as this browser last left the camera, live or still, and keeps
   * what a person chooses.
   */
  remember?: boolean;
  /** Opens the large view. Without it the player offers none. */
  onOpen?: (() => void) | undefined;
  /** Drawn along the bottom of the picture, such as the print. */
  strip?: Snippet | undefined;
}
