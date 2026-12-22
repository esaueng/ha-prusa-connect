import type { ClassValue } from 'svelte/elements';

export interface ClippedNameProps {
  name: string;
  /**
   * How many characters stay at the end. Raise it for a name whose meaningful
   * suffix is longer than a version and an extension.
   */
  tailLength?: number;
  /**
   * Lets `class` lay the whole name over several lines where one line has no
   * room, with `block whitespace-pre-wrap wrap-anywhere` behind the caller's
   * own container query. The name then breaks after a `_` or a `-` and before
   * its extension, and inside a word only when nothing else fits.
   */
  wraps?: boolean;
  class?: ClassValue | undefined;
}
