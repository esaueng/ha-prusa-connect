import {
  documentVisibility,
  type PageVisibility,
} from '@prusa/connect-ui/data';

/**
 * Calls `read` at once and then every `everyMs` until the signal aborts. A
 * page nobody looks at reads nothing, and it reads as soon as somebody comes
 * back.
 */
export const keepReading = (
  read: () => void,
  everyMs: number,
  signal: AbortSignal,
  visibility: PageVisibility = documentVisibility,
): void => {
  if (signal.aborted) return;
  const seen = (): void => {
    if (!visibility.hidden) read();
  };

  seen();
  const timer = setInterval(seen, everyMs);
  const release = visibility.onChange(seen);
  signal.addEventListener(
    'abort',
    () => {
      clearInterval(timer);
      release();
    },
    { once: true },
  );
};
