import { expect, it } from 'vitest';

import czech from './cs.json';
import english from './en.json';

// Every source file of the page, as text. Tests and stories are left out:
// they name texts by what a person reads, not by key.
const sources = import.meta.glob<string>(
  [
    '../**/*.ts',
    '../**/*.svelte',
    '!../**/*.test.ts',
    '!../**/*.stories.svelte',
  ],
  { query: '?raw', import: 'default', eager: true },
);

/** The keys the page names in full, as `t('a.b.c')`. */
const keysInUse = (): Map<string, string> => {
  const keys = new Map<string, string>();
  for (const [file, text] of Object.entries(sources))
    for (const [, key] of text.matchAll(
      /\bt\(\s*'([a-z][\w-]*(?:\.[\w-]+)+)'/gu,
    ))
      if (key) keys.set(key, file);
  return keys;
};

it('reads the source files', () => {
  expect(Object.keys(sources).length).toBeGreaterThan(20);
  expect(keysInUse().get('slicer.plate.undo')).toMatch(
    /plate-toolbar\.svelte$/u,
  );
});

it.each<[string, Record<string, string>]>([
  ['English', english],
  ['Czech', czech],
])('has a %s text for every key the page names', (_language, catalogue) => {
  const missing = [...keysInUse()]
    .filter(([key]) => !(key in catalogue))
    .map(([key, file]) => `${key} in ${file}`);
  expect(missing).toEqual([]);
});
