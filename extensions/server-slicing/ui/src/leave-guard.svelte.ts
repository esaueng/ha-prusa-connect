// Asks before the tab closes or reloads while a remembered choice is still on
// its way to the core, which the tab would lose.
//
// The listener is added only while something is on its way: a page with a
// beforeunload listener is not kept in the browser's back-forward cache. The
// library's sends indicator asks the same way while a file is uploading.

/** Call it while a component is set up. `pending` is read in an effect. */
export const askBeforeLeaving = (
  pending: () => boolean,
  target: Pick<Window, 'addEventListener' | 'removeEventListener'> = window,
): void => {
  $effect(() => {
    if (!pending()) return;
    const ask = (event: BeforeUnloadEvent): void => {
      event.preventDefault();
    };
    target.addEventListener('beforeunload', ask);

    return () => {
      target.removeEventListener('beforeunload', ask);
    };
  });
};
