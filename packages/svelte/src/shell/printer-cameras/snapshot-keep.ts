// How long the server keeps the pictures it stored of a camera. The server
// takes the age as a Go duration, which has no unit longer than an hour.
import { secondsOf } from './snapshot-every';

/** The ages the field offers, as the server is sent them. 0 is no age at all. */
const OFFERED: readonly string[] = ['24h', '168h', '720h', '2160h', '0'];

/** What the server does for a camera that does not say. */
const DEFAULT = '168h';

const DAY = 24 * 3600;

/** One choice of the field. */
export interface KeepChoice {
  /** The age as it is written, or an empty text for a camera that says none. */
  readonly value: string;
  /**
   * The age in days, 0 for pictures that are never deleted, or undefined for
   * an age shown as it is written.
   */
  readonly days?: number | undefined;
}

const daysOf = (keep: string): number | undefined => {
  const seconds = secondsOf(keep);

  return seconds !== undefined && seconds % DAY === 0
    ? seconds / DAY
    : undefined;
};

/**
 * The choices for a camera that holds `held`: the ages offered, and the held
 * one. It may have been set through the API, so it stays a choice the field can
 * show. One that lasts as long as an offered age takes that one's place, and so
 * does a camera that says none for the server's own age.
 */
export const keepChoices = (held: string): readonly KeepChoice[] => {
  const lasts = secondsOf(held === '' ? DEFAULT : held);
  const offered = OFFERED.map((value) => ({
    value: secondsOf(value) === lasts ? held : value,
    days: daysOf(value),
  }));

  return offered.some((row) => row.value === held)
    ? offered
    : [...offered, { value: held, days: daysOf(held) }];
};
