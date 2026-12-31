// What the tab says about the detection of one printer right now.
import type { Printer } from '../api';

export type Watching =
  /** The model is not on the server. */
  | 'missing'
  | 'downloading'
  /** A person turned the detection off. */
  | 'off'
  /** The printer does not print, so there is nothing to look at. */
  | 'idle'
  /** The print waits for somebody to resume it. */
  | 'paused'
  /** It prints, and the server stores no picture of it. */
  | 'blind'
  /** Pictures come, and the last one could not be looked at. */
  | 'server'
  | 'picture'
  | 'failed'
  /** The first picture of this print is on its way. */
  | 'waiting'
  | 'watching';

/**
 * How old the last stored picture may be before the tab says that there are
 * none. The longest interval that is of any use to the detection is shorter.
 */
export const BLIND_AFTER_MS = 15 * 60 * 1000;

export const watchingOf = (
  view: Printer,
  /** The state the printer reports, such as PRINTING. */
  state: string | undefined,
  now: number,
): Watching => {
  if (view.detector !== 'ready') return view.detector;
  if (!view.enabled) return 'off';
  if (state === 'PAUSED') return 'paused';
  if (state !== 'PRINTING') return 'idle';
  if (
    view.pictured === undefined ||
    now - Date.parse(view.pictured) > BLIND_AFTER_MS
  ) {
    return 'blind';
  }
  if (view.problem !== undefined) return view.problem;

  return view.readings.length === 0 ? 'waiting' : 'watching';
};
