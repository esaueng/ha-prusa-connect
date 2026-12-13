import axe from 'axe-core';

/**
 * Runs axe over a rendered element and fails with what it found, as the
 * component library's helper does. `region` is off: a landmark is the host
 * page's job, and the Slicing page renders inside one. Contrast is measured
 * from what the browser painted, so it is read once every transition on the
 * page has ended.
 */
export const expectNoViolations = async (
  element: Element,
  { contrast = false }: { contrast?: boolean } = {},
): Promise<void> => {
  // A control that was disabled a moment ago fades its colour back, and
  // axe would read the colour halfway.
  // A spinner turns for ever, so only transitions are waited for.
  await Promise.all(
    document
      .getAnimations()
      .filter((animation) => animation instanceof CSSTransition)
      // A transition the page cancels, as a control re-renders, rejects
      // its `finished`; it has stopped all the same.
      .map((animation) => animation.finished.catch(() => undefined)),
  );
  const { violations } = await axe.run(element, {
    rules: {
      region: { enabled: false },
      'color-contrast': { enabled: contrast },
    },
  });
  if (violations.length === 0) return;
  const report = violations
    .map((violation) => {
      const nodes = violation.nodes
        .map((node) => `      ${node.target.join(' ')}`)
        .join('\n');
      return `  ${violation.id} (${violation.impact ?? 'unknown'}): ${violation.help}\n${nodes}`;
    })
    .join('\n');
  throw new Error(
    `axe found ${String(violations.length)} violation(s):\n${report}`,
  );
};
