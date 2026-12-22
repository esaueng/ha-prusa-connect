// Whether anybody can see the page, as an injected object, so a test hides a
// page without a second tab.

/** What a store that stops for a hidden page needs of the browser. */
export interface PageVisibility {
  readonly hidden: boolean;
  /** Calls `listener` each time the page is hidden or shown. The answer stops it. */
  onChange(listener: () => void): () => void;
}

/** The page's own state. Where there is no document, the page counts as shown. */
export const documentVisibility: PageVisibility = {
  get hidden() {
    return (
      typeof document !== 'undefined' && document.visibilityState === 'hidden'
    );
  },
  onChange: (listener) => {
    if (typeof document === 'undefined') return () => undefined;
    document.addEventListener('visibilitychange', listener);

    return () => {
      document.removeEventListener('visibilitychange', listener);
    };
  },
};
