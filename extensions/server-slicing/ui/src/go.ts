/**
 * Goes to another page of the app without loading it again. The app's router
 * reads the address on popstate only.
 */
export const goTo = (href: string): void => {
  window.history.pushState(null, '', href);
  window.dispatchEvent(new PopStateEvent('popstate'));
};

/** The page of one printer in the app. */
export const printerHref = (id: string): string =>
  `/printers/${encodeURIComponent(id)}`;
