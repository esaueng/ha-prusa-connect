import { describe, expect, it } from 'vitest';

import czech from './cs.json';
import english from './en.json';

/** The names a line fills in, such as `name` in "Watching {name}". */
const filled = (line: string): string[] =>
  [...line.matchAll(/\{(\w+)\}/gu)].map(([, name]) => name ?? '').sort();

describe('the Czech texts', () => {
  const own = Object.entries(english).filter(([key]) => key !== '_meta.note');

  it('hold every key of the English ones and no other', () => {
    expect(Object.keys(czech).sort()).toEqual(own.map(([key]) => key).sort());
  });

  it('fill in the same names', () => {
    const lines: Readonly<Record<string, string>> = czech;
    for (const [key, line] of own) {
      expect(filled(lines[key] ?? ''), key).toEqual(filled(line));
    }
  });
});
