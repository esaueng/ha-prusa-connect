import { flushSync } from 'svelte';
import { describe, expect, it, vi } from 'vitest';

import { gate } from '../test/host';
import { keepReading } from './keep-reading';
import { Latest } from './latest.svelte';

const forever = new AbortController().signal;

describe('the newest answer', () => {
  it('is not there before one came, and a failed read says so', async () => {
    const ask = vi
      .fn()
      .mockRejectedValueOnce(new Error('no server'))
      .mockResolvedValue({ n: 1 });
    const latest = new Latest<{ n: number }>(ask, forever);
    expect(latest.value).toBeUndefined();
    expect(latest.readAt).toBe(0);

    await latest.read();
    expect(latest.value).toBeUndefined();
    expect(latest.fault).toEqual(new Error('no server'));

    await latest.read();
    expect(latest.value).toEqual({ n: 1 });
    expect(latest.fault).toBeUndefined();
  });

  it('comes from one request when two ask at once', async () => {
    const ask = vi.fn().mockResolvedValue({ n: 1 });
    const latest = new Latest<{ n: number }>(ask, forever);
    await Promise.all([latest.read(), latest.read()]);
    expect(ask).toHaveBeenCalledTimes(1);
  });

  it('draws nothing again when the server says the same', async () => {
    const latest = new Latest(() => Promise.resolve({ n: 1 }), forever);
    const drawn: unknown[] = [];
    const stop = $effect.root(() => {
      $effect(() => {
        drawn.push(latest.value);
      });
    });
    flushSync();

    await latest.read();
    flushSync();
    const before = latest.value;
    await latest.read();
    flushSync();

    expect(latest.value).toBe(before);
    expect(drawn).toEqual([undefined, { n: 1 }]);
    stop();
  });

  it('is what the change answered, not what a read before it did', async () => {
    const slow = gate();
    const latest = new Latest(async () => {
      await slow.held;

      return 'old';
    }, forever);
    const read = latest.read();
    expect(await latest.change(() => Promise.resolve('new'))).toBe(true);
    slow.open();
    await read;
    expect(latest.value).toBe('new');
  });

  it('is read again after a change that answers nothing', async () => {
    const ask = vi.fn().mockResolvedValue('after');
    const latest = new Latest<string>(ask, forever);
    await latest.change(() => Promise.resolve(undefined));
    expect(latest.value).toBe('after');
  });

  it('keeps a refusal until the next change, and stays as it was', async () => {
    const latest = new Latest(() => Promise.resolve('kept'), forever);
    await latest.read();
    expect(
      await latest.change(() => Promise.reject(new Error('refused'))),
    ).toBe(false);
    expect(latest.refused).toEqual(new Error('refused'));
    expect(latest.changing).toBe(false);

    await latest.read();
    expect(latest.value).toBe('kept');
    expect(latest.refused).toEqual(new Error('refused'));

    await latest.change(() => Promise.resolve('next'));
    expect(latest.refused).toBeUndefined();
  });

  it('takes one change at a time', async () => {
    const slow = gate();
    const latest = new Latest(() => Promise.resolve('x'), forever);
    const first = latest.change(async () => {
      await slow.held;

      return 'first';
    });
    const second = vi.fn(() => Promise.resolve('second'));
    expect(await latest.change(second)).toBe(false);
    expect(second).not.toHaveBeenCalled();
    slow.open();
    await first;
    expect(latest.value).toBe('first');
  });
});

describe('reading while somebody looks', () => {
  it('waits for a hidden page and ends with the signal', () => {
    vi.useFakeTimers();
    let turned = (): void => undefined;
    const page = {
      hidden: true,
      onChange: (listener: () => void) => {
        turned = listener;

        return () => {
          turned = () => undefined;
        };
      },
    };
    const ended = new AbortController();
    const read = vi.fn();
    keepReading(read, 1000, ended.signal, page);
    vi.advanceTimersByTime(5000);
    expect(read).toHaveBeenCalledTimes(0);

    page.hidden = false;
    turned();
    expect(read).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(2000);
    expect(read).toHaveBeenCalledTimes(3);

    ended.abort();
    vi.advanceTimersByTime(5000);
    turned();
    expect(read).toHaveBeenCalledTimes(3);
    vi.useRealTimers();
  });
});
