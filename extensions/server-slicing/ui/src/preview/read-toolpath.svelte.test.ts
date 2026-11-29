// The worker that reads G-code, driven the way the page drives it: a stream
// of pieces, a signal, and a count of the bytes read.
import { afterEach, describe, expect, it, vi } from 'vitest';

import { fixtureBytes, fixtureSource, parseFixture } from './fixtures';
import {
  readToolpath,
  ToolpathAbortedError,
  ToolpathError,
  type ToolpathSource,
} from './read-toolpath';

/** A stream of `bytes` in pieces, counting each piece it hands out. */
const counted = (
  bytes: Uint8Array,
  piece: number,
): { source: ToolpathSource; pulled: () => number } => {
  let at = 0;
  let pulls = 0;
  return {
    pulled: () => pulls,
    source: {
      size: bytes.byteLength,
      body: new ReadableStream<Uint8Array>(
        {
          pull(controller) {
            if (at >= bytes.byteLength) {
              controller.close();
              return;
            }
            pulls += 1;
            controller.enqueue(bytes.slice(at, at + piece));
            at += piece;
          },
        },
        { highWaterMark: 0 },
      ),
    },
  };
};

afterEach(() => {
  vi.restoreAllMocks();
});

describe('reading a toolpath in a worker', () => {
  it('answers what this thread reads, and counts every byte', async () => {
    const source = await fixtureSource('tee-supports.bgcode', 8192);
    const seen: number[] = [];
    const path = await readToolpath(source, {
      signal: new AbortController().signal,
      progress: (bytes) => seen.push(bytes),
    });
    const here = await parseFixture('tee-supports.bgcode');
    expect(path.points).toEqual(here.points);
    expect(path.layerZ).toEqual(here.layerZ);
    expect(seen.at(-1)).toBe(source.size);
    expect(seen).toEqual([...seen].sort((a, b) => a - b));
  });

  it.each([1, 2, 3])(
    'tells binary from text when the file arrives %i bytes at a time',
    async (piece) => {
      const binary = await readToolpath(
        counted(await fixtureBytes('cube.bgcode'), piece).source,
        { signal: new AbortController().signal },
      );
      const text = await parseFixture('cube.gcode');
      expect(binary.points).toEqual(text.points);
      const short = await readToolpath(
        counted(new TextEncoder().encode('G1'), piece).source,
        { signal: new AbortController().signal },
      );
      expect(short.kinds).toHaveLength(0);
    },
  );

  it('sends no more than a few pieces before the worker has read them', async () => {
    const bytes = await fixtureBytes('cube.gcode');
    const { source, pulled } = counted(bytes, 512);
    let ahead = 0;
    let read = 0;
    await readToolpath(source, {
      signal: new AbortController().signal,
      progress: (total) => {
        read += 1;
        ahead = Math.max(ahead, pulled() - read);
        expect(total).toBeLessThanOrEqual(bytes.byteLength);
      },
    });
    expect(read).toBe(Math.ceil(bytes.byteLength / 512));
    expect(ahead).toBeLessThanOrEqual(5);
  });

  it('stops the worker and the download when the signal aborts', async () => {
    const terminate = vi.spyOn(Worker.prototype, 'terminate');
    const bytes = await fixtureBytes('cube.gcode');
    const { source, pulled } = counted(bytes, 256);
    const controller = new AbortController();
    const read = readToolpath(source, {
      signal: controller.signal,
      progress: () => {
        controller.abort();
      },
    });
    await expect(read).rejects.toBeInstanceOf(ToolpathAbortedError);
    expect(terminate).toHaveBeenCalled();
    const stoppedAt = pulled();
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(pulled()).toBe(stoppedAt);
    expect(stoppedAt).toBeLessThan(bytes.byteLength / 256);
  });

  it('starts no worker for a signal that has already aborted', async () => {
    const controller = new AbortController();
    controller.abort();
    const spawned = vi.spyOn(window, 'Worker');
    await expect(
      readToolpath(await fixtureSource('cube.gcode'), {
        signal: controller.signal,
      }),
    ).rejects.toBeInstanceOf(ToolpathAbortedError);
    expect(spawned).not.toHaveBeenCalled();
  });

  it('reports a damaged binary file', async () => {
    const bytes = await fixtureBytes('cube.bgcode');
    // A block header that claims a size far beyond any block.
    const damaged = bytes.slice();
    new DataView(damaged.buffer).setUint32(14, 0xffff_fff0, true);
    await expect(
      readToolpath(counted(damaged, 4096).source, {
        signal: new AbortController().signal,
      }),
    ).rejects.toBeInstanceOf(ToolpathError);
  });

  it('reports a download that fails', async () => {
    const broken: ToolpathSource = {
      size: undefined,
      body: new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(new TextEncoder().encode('G1 X1\n'));
          controller.error(new Error('The connection dropped'));
        },
      }),
    };
    await expect(
      readToolpath(broken, { signal: new AbortController().signal }),
    ).rejects.toThrow('The connection dropped');
  });
});
