// A 100 MB G-code file, generated as it is read, through the worker. The page
// must keep answering while the worker parses, and the read must finish in
// time. The file is never held whole: the generator writes each piece when
// the reader asks for it.
import { describe, expect, it } from 'vitest';

import { CHUNK_SEGMENTS, LOD_SEGMENTS, previewScene } from './preview-scene';
import { readToolpath } from './read-toolpath';
import { layerCount, segmentCount } from './toolpath';

const MEGABYTE = 1024 * 1024;
const TARGET_BYTES = 100 * MEGABYTE;
const PIECE_BYTES = 256 * 1024;
/** The longest the page may go without running a timer, in ms. */
const LONGEST_STALL_MS = 100;
/** The slowest read accepted, in megabytes a second, on a CI runner. */
const SLOWEST_MB_PER_S = 8;

/** One layer of PrusaSlicer-shaped G-code: walls, infill zigzags, an arc. */
const layerOf = (layer: number): string => {
  const z = ((layer + 1) * 0.2).toFixed(2);
  const lines = [
    ';LAYER_CHANGE',
    `;Z:${z}`,
    ';HEIGHT:0.2',
    'G1 E-.7 F2100',
    `G1 Z${z} F720`,
    'G1 X20 Y20 F12000',
    'G1 E.7 F1500',
    ';TYPE:External perimeter',
    ';WIDTH:0.45',
    'G1 F2700',
    'G1 X120 Y20 E3.1',
    'G1 X120 Y120 E3.1',
    'G3 X20 Y120 I-50 J0 E4.9',
    'G1 X20 Y20 E3.1',
    ';TYPE:Internal infill',
    'G1 F9000',
  ];
  for (let row = 0; row < 900; row += 1) {
    const y = (21 + row * 0.11).toFixed(3);
    lines.push(`G1 X${row % 2 ? '21.000' : '119.000'} Y${y} E3.05312`);
  }
  return `${lines.join('\n')}\n`;
};

const generated = (): ReadableStream<Uint8Array> => {
  const encoder = new TextEncoder();
  let layer = 0;
  let written = 0;
  let pending = '';
  return new ReadableStream<Uint8Array>(
    {
      pull(controller) {
        if (written >= TARGET_BYTES) {
          controller.close();
          return;
        }
        while (pending.length < PIECE_BYTES) {
          pending += layerOf(layer);
          layer += 1;
        }
        const piece = encoder.encode(pending);
        pending = '';
        written += piece.byteLength;
        controller.enqueue(piece);
      },
    },
    { highWaterMark: 0 },
  );
};

describe('a 100 MB G-code file', () => {
  it('reads in the worker while the page keeps answering', async () => {
    let longest = 0;
    let last = performance.now();
    const ticker = setInterval(() => {
      const now = performance.now();
      longest = Math.max(longest, now - last);
      last = now;
    }, 10);
    const started = performance.now();
    let read = 0;
    try {
      const path = await readToolpath(
        { body: generated(), size: TARGET_BYTES },
        {
          signal: new AbortController().signal,
          progress: (bytes) => {
            read = bytes;
          },
        },
      );
      const seconds = (performance.now() - started) / 1000;
      const megabytes = read / MEGABYTE;
      // The measurement the pull request quotes.
      // eslint-disable-next-line no-console -- a benchmark reports its figures.
      console.info(
        `read ${megabytes.toFixed(1)} MB, ${String(segmentCount(path))} segments, ` +
          `${String(layerCount(path))} layers in ${seconds.toFixed(2)} s ` +
          `(${(megabytes / seconds).toFixed(1)} MB/s), longest stall ${longest.toFixed(0)} ms`,
      );
      expect(read).toBeGreaterThanOrEqual(TARGET_BYTES);
      expect(segmentCount(path)).toBeGreaterThan(3_000_000);
      expect(megabytes / seconds).toBeGreaterThan(SLOWEST_MB_PER_S);
      expect(longest).toBeLessThan(LONGEST_STALL_MS);

      // Drawn whole, a print this large is drawn as flat strips; a few
      // layers of it are drawn as boxes again.
      const canvas = document.createElement('canvas');
      document.body.append(canvas);
      const scene = previewScene(canvas);
      try {
        scene.toolpath(path);
        const all = {
          first: 0,
          topStart: 0,
          last: segmentCount(path) - 1,
          hidden: 0,
          travel: true,
          retractions: true,
          seams: true,
          highlight: false,
        };
        scene.visible(all);
        expect(segmentCount(path)).toBeGreaterThan(LOD_SEGMENTS);
        expect(scene.detail).toBe('strip');
        scene.visible({
          ...all,
          first: path.layerStarts[100] ?? 0,
          last: (path.layerStarts[110] ?? 0) - 1,
        });
        expect(scene.detail).toBe('box');

        // The top ten layers submit their own instances and at most one
        // chunk's worth before them, never the millions below.
        const layers = layerCount(path);
        const first = path.layerStarts[layers - 10] ?? 0;
        scene.visible({ ...all, first });
        const shown = segmentCount(path) - first;
        expect(scene.drawn).toBeGreaterThanOrEqual(shown);
        expect(scene.drawn).toBeLessThanOrEqual(shown + CHUNK_SEGMENTS);
        scene.visible(all);
        expect(scene.drawn).toBe(segmentCount(path));
      } finally {
        scene.dispose();
        canvas.remove();
      }
    } finally {
      clearInterval(ticker);
    }
  }, 120_000);
});
