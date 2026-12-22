import { expect, it, vi } from 'vitest';
import { page } from 'vitest/browser';
import { render } from 'vitest-browser-svelte';

import { cameraFeed } from './camera.fixtures';
import CameraPlayer from './camera-player.svelte';

const BASE = { name: 'MK4S Left', alt: 'The camera on MK4S Left' };

const opacityOf = (container: Element): string => {
  const controls = container.querySelector('[data-part="camera-controls"]');

  return controls === null ? '' : getComputedStyle(controls).opacity;
};

const tap = (container: Element): void => {
  container
    .querySelector('[data-part="camera-press"]')
    ?.dispatchEvent(
      new PointerEvent('click', { bubbles: true, pointerType: 'touch' }),
    );
};

it('shows a tile its controls, each at least 44px', async () => {
  const { container } = await render(CameraPlayer, {
    props: {
      ...BASE,
      feed: cameraFeed(),
      variant: 'tile',
      onOpen: () => undefined,
    },
  });

  expect(opacityOf(container)).toBe('1');
  for (const button of page.getByRole('button').elements()) {
    const box = button.getBoundingClientRect();
    expect(Math.min(box.width, box.height)).toBeGreaterThanOrEqual(44);
  }
});

it('takes a tap on the controls of a tile', async () => {
  const onOpen = vi.fn();
  await render(CameraPlayer, {
    props: { ...BASE, feed: cameraFeed(), variant: 'tile', onOpen },
  });

  await page.getByRole('button', { name: 'Play bed-cam live' }).click();
  await expect
    .element(page.getByRole('button', { name: 'Stop bed-cam' }))
    .toBeInTheDocument();
  expect(onOpen).not.toHaveBeenCalled();

  await page
    .getByRole('button', { name: 'Open a larger view of MK4S Left' })
    .click();
  expect(onOpen).toHaveBeenCalledOnce();
});

it('shows the controls of a live view on a tap, and opens on the next', async () => {
  const onOpen = vi.fn();
  const { container } = await render(CameraPlayer, {
    props: { ...BASE, feed: cameraFeed(), startLive: true, onOpen },
  });
  await expect.poll(() => opacityOf(container)).toBe('0');

  tap(container);
  await expect.poll(() => opacityOf(container)).toBe('1');
  expect(onOpen).not.toHaveBeenCalled();

  tap(container);
  expect(onOpen).toHaveBeenCalledOnce();
});
