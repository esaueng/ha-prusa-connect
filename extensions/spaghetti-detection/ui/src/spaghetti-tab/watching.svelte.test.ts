import { describe, expect, it } from 'vitest';

import { ago, printer } from '../test/module';
import { BLIND_AFTER_MS, watchingOf, type Watching } from './watching';

const blind = ago(BLIND_AFTER_MS / 1000 + 1);

describe('what the detection does now', () => {
  it.each<[string, Parameters<typeof printer>[0], string, Watching]>([
    [
      'no model',
      { detector: 'missing', enabled: false },
      'PRINTING',
      'missing',
    ],
    ['a download', { detector: 'downloading' }, 'PRINTING', 'downloading'],
    ['turned off', { enabled: false }, 'PRINTING', 'off'],
    ['no print', { pictured: blind }, 'IDLE', 'idle'],
    ['a paused print', { pictured: blind }, 'PAUSED', 'paused'],
    ['old pictures', { pictured: blind }, 'PRINTING', 'blind'],
    ['an unread one', { problem: 'server' }, 'PRINTING', 'server'],
    ['a print that starts', { readings: [] }, 'PRINTING', 'waiting'],
    ['a print', {}, 'PRINTING', 'watching'],
  ])('with %s', (_, extra, state, want) => {
    expect(watchingOf(printer(extra), state, Date.now())).toBe(want);
  });

  it('is blind when no camera stored a picture', () => {
    const never = printer();
    delete never.pictured;
    expect(watchingOf(never, 'PRINTING', Date.now())).toBe('blind');
  });
});
