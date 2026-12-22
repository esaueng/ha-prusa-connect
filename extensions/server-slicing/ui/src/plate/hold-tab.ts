// Asks before the tab closes while a print is on its way: the page slices and
// then starts the print, so a closed tab would never start it. The listener
// belongs to the work rather than to a component, because a print goes on
// when the person opens another page of the app.

export const holdTab = (
  work: Promise<unknown>,
  target: Pick<Window, 'addEventListener' | 'removeEventListener'> = window,
): void => {
  const ask = (event: BeforeUnloadEvent): void => {
    event.preventDefault();
  };
  const release = (): void => {
    target.removeEventListener('beforeunload', ask);
  };
  target.addEventListener('beforeunload', ask);
  void work.then(release, release);
};
