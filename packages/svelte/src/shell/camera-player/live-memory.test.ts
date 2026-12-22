import { describe, expect, it } from 'vitest';

import type { RememberedStorage } from '../../remembered';
import { rememberLive, wasLive } from './live-memory';

const storageOf = (
  held?: string,
): RememberedStorage & { held: string | null } => {
  const storage = {
    held: held ?? null,
    getItem: () => storage.held,
    setItem: (_key: string, value: string) => {
      storage.held = value;
    },
  };

  return storage;
};

describe('the cameras left live', () => {
  it('starts with none', () => {
    expect(wasLive('bed-cam', storageOf())).toBe(false);
  });

  it('keeps each camera apart, and forgets one that was stopped', () => {
    const storage = storageOf();

    rememberLive('bed-cam', true, storage);
    rememberLive('side-cam', true, storage);
    rememberLive('bed-cam', false, storage);

    expect(wasLive('bed-cam', storage)).toBe(false);
    expect(wasLive('side-cam', storage)).toBe(true);
  });

  it.each(['not json', '{"bed-cam":true}', 'null', '[1, null]'])(
    'reads %s as none',
    (held) => {
      expect(wasLive('bed-cam', storageOf(held))).toBe(false);
    },
  );

  it('goes on in a browser that keeps nothing', () => {
    const refusing: RememberedStorage = {
      getItem: () => {
        throw new Error('blocked');
      },
      setItem: () => {
        throw new Error('blocked');
      },
    };

    expect(() => {
      rememberLive('bed-cam', true, refusing);
    }).not.toThrow();
    expect(wasLive('bed-cam', refusing)).toBe(false);
    expect(wasLive('bed-cam', null)).toBe(false);
  });
});
