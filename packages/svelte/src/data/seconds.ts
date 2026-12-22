// The time of day, moving once a second for every text that counts from it.
import { createSubscriber } from 'svelte/reactivity';

const SECOND_MS = 1000;

// One timer for the page however many texts read it. It starts with the first
// effect that reads `now` and stops with the last.
const subscribe = createSubscriber((update) => {
  const handle = setInterval(update, SECOND_MS);

  return () => {
    clearInterval(handle);
  };
});

/** Reading `now` in a template or an effect runs it again each second. */
export const seconds = {
  get now(): number {
    subscribe();

    return Date.now();
  },
};
