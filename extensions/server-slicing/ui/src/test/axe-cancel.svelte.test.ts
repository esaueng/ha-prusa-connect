import { expect, it } from 'vitest';

import { expectNoViolations } from './axe';

it('reads the page when a transition it waits for is cancelled', async () => {
  const box = document.createElement('button');
  box.textContent = 'Fade';
  box.style.transition = 'color 2s';
  document.body.append(box);
  // A first frame with one colour, then a change that starts a transition.
  expect(getComputedStyle(box).color).not.toBe('rgb(200, 0, 0)');
  box.style.color = 'rgb(200, 0, 0)';
  const [running] = document.getAnimations();
  expect(running).toBeDefined();
  setTimeout(() => {
    running?.cancel();
  }, 50);
  await expect(expectNoViolations(box)).resolves.toBeUndefined();
  box.remove();
});
