import { expect, it, vi } from 'vitest';

import { holdTab } from './hold-tab';

it.each([
  ['done', () => Promise.resolve()],
  ['failed', () => Promise.reject(new Error('refused'))],
])('asks before the tab closes until the work is %s', async (_how, end) => {
  const target = new EventTarget() as unknown as Window;
  const asks = (): boolean => {
    const event = new Event('beforeunload', { cancelable: true });
    target.dispatchEvent(event);
    return event.defaultPrevented;
  };
  let finish: () => void = () => undefined;
  const work = new Promise<void>((resolve) => {
    finish = resolve;
  }).then(end);
  expect(asks()).toBe(false);
  holdTab(work, target);
  expect(asks()).toBe(true);
  finish();
  await vi.waitFor(() => {
    expect(asks()).toBe(false);
  });
});
