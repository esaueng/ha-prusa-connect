import { describe, expect, it } from 'vitest';

import { everyChoices, secondsOf } from './snapshot-every';

describe('secondsOf', () => {
  it.each([
    ['30s', 30],
    ['1m', 60],
    ['1m0s', 60],
    ['1m30s', 90],
    ['500ms', 0.5],
    ['1h', 3600],
    ['.5s', 0.5],
    ['+30s', 30],
    ['0', 0],
    ['0s', 0],
    ['0ns', 0],
    ['.5ns', 0],
    ['1ns', 1e-9],
    ['-0', 0],
    ['-0s', 0],
    ['0\u00b5s', 0],
  ])('reads %s as %d seconds', (every, seconds) => {
    expect(secondsOf(every)).toBe(seconds);
  });

  it.each(['', '30', '00', '.s', 'soon', '30s later', '-30s'])(
    'reads no interval in "%s"',
    (every) => {
      expect(secondsOf(every)).toBeUndefined();
    },
  );
});

describe('everyChoices', () => {
  const values = (held: string): readonly string[] =>
    everyChoices(held).map((row) => row.value);

  it('offers no pictures first, for a camera that keeps none', () => {
    expect(values('')).toEqual([
      '',
      '10s',
      '30s',
      '1m',
      '2m',
      '5m',
      '10m',
      '30m',
      '1h',
    ]);
  });

  it('keeps an interval it does not offer as a choice of its own', () => {
    expect(everyChoices('1m30s').at(-1)).toEqual({ value: '1m30s' });
    expect(everyChoices('soon').at(-1)).toEqual({ value: 'soon' });
  });

  it('offers an interval once, however it was written', () => {
    expect(values('60s')).toContain('60s');
    expect(values('60s')).not.toContain('1m');
    expect(values('60s')).toHaveLength(values('').length);
  });
});
