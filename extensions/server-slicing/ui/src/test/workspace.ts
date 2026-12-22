// What the browser tests of the build-plate workspace do on it.
import { page } from 'vitest/browser';
import { expect } from 'vitest';

/** Slices the plate without printing it, once it can be sliced. */
export const sliceOnly = async (): Promise<void> => {
  await page.getByRole('button', { name: 'Slice', exact: true }).click();
};

/** Opens the print settings, which a wide workspace opens on its own. */
export const openSettings = async (): Promise<void> => {
  const toggle = page.getByTestId('settings-toggle');
  await expect.element(toggle).toBeVisible();
  if (toggle.element().getAttribute('aria-expanded') !== 'true')
    await toggle.click();
  await expect.element(page.getByTestId('settings-drawer')).toBeVisible();
};
