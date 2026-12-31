// How often the server keeps a picture of a camera. The server takes the
// interval as a Go duration, such as 30s or 1m30s.

/** The intervals the field offers, as the server is sent them. */
const OFFERED: readonly string[] = [
  '10s',
  '30s',
  '1m',
  '2m',
  '5m',
  '10m',
  '30m',
  '1h',
];

const SECONDS: Readonly<Record<string, number>> = {
  h: 3600,
  m: 60,
  s: 1,
  ms: 1e-3,
  us: 1e-6,
  // Go reads both signs for micro: the micro sign and the Greek letter.
  '\u00b5s': 1e-6,
  '\u03bcs': 1e-6,
  ns: 1e-9,
};

// One figure and its unit. Go takes a figure without the digits on one side of
// its point.
const PART = /(\d+\.?\d*|\.\d+)(h|ms|m|s|us|\u00b5s|\u03bcs|ns)/g;
const WHOLE = new RegExp(`^(?:${PART.source})+$`);

// Go counts whole nanoseconds, so anything shorter lasts no time.
const SHORTEST = 1e-9;

/**
 * The seconds an interval lasts, or undefined for text that is none. The
 * server refuses one below zero, so that is none either.
 */
export const secondsOf = (every: string): number | undefined => {
  const unsigned = every.replace(/^[+-]/, '');
  // Zero is the one duration Go takes without a unit.
  if (unsigned === '0') return 0;
  if (!WHOLE.test(unsigned)) return undefined;

  let seconds = 0;
  for (const [, figure, unit] of unsigned.matchAll(PART)) {
    seconds += Number(figure) * (SECONDS[unit ?? ''] ?? 0);
  }
  if (seconds < SHORTEST) return 0;

  return every.startsWith('-') ? undefined : seconds;
};

/** One choice of the field. */
export interface EveryChoice {
  /** The interval as it is written, or an empty text for none. */
  readonly value: string;
  /** Its seconds, or undefined for an interval shown as it is written. */
  readonly seconds?: number | undefined;
}

/**
 * The choices for a camera that holds `held`: no pictures, the intervals
 * offered, and the held one. It may have been set through the API, so it
 * stays a choice the field can show. One that lasts as long as an offered
 * interval takes that one's place.
 */
export const everyChoices = (held: string): readonly EveryChoice[] => {
  const lasts = secondsOf(held);
  const offered = OFFERED.map((value) => {
    const seconds = secondsOf(value);

    return { value: seconds === lasts ? held : value, seconds };
  });
  const known = held === '' || offered.some((row) => row.value === held);

  return [{ value: '' }, ...offered, ...(known ? [] : [{ value: held }])];
};
