// The parts of the binary G-code reader, each against bytes built in the test.
import { describe, expect, it } from 'vitest';

import {
  BgcodeError,
  BgcodeReader,
  crc32,
  inflate,
  INFLATE_SLICE,
} from './bgcode';
import { fixtureBytes } from './fixtures';
import { HeatshrinkError, unheatshrink } from './heatshrink';
import { MeatPack } from './meatpack';

/** Writes bits most significant first, the order heatshrink reads them. */
const bitsOf = (fields: readonly (readonly [number, number])[]): Uint8Array => {
  const out: number[] = [];
  let byte = 0;
  let used = 0;
  for (const [value, width] of fields)
    for (let bit = width - 1; bit >= 0; bit -= 1) {
      byte = (byte << 1) | ((value >> bit) & 1);
      used += 1;
      if (used === 8) {
        out.push(byte);
        byte = 0;
        used = 0;
      }
    }
  if (used > 0) out.push(byte << (8 - used));
  return Uint8Array.from(out);
};

describe('heatshrink', () => {
  it('copies literals and repeats a back reference', () => {
    const packed = bitsOf([
      [1, 1],
      [0x61, 8],
      [1, 1],
      [0x62, 8],
      // A reference two bytes back, four bytes long, stored less one.
      [0, 1],
      [1, 11],
      [3, 4],
    ]);
    expect(new TextDecoder().decode(unheatshrink(packed, 6, 11, 4))).toBe(
      'ababab',
    );
  });

  it('refuses a stream that holds more than its size', () => {
    const packed = bitsOf([
      [1, 1],
      [0x61, 8],
      [1, 1],
      [0x62, 8],
      [1, 1],
      [0x63, 8],
    ]);
    expect(() => unheatshrink(packed, 2, 11, 4)).toThrow(HeatshrinkError);
    expect(new TextDecoder().decode(unheatshrink(packed, 3, 11, 4))).toBe(
      'abc',
    );
  });

  it('refuses a back reference that runs past the size', () => {
    // A, then five back from one: AAAAA, where the block names 2 bytes.
    const packed = bitsOf([
      [1, 1],
      [0x41, 8],
      [0, 1],
      [0, 11],
      [3, 4],
    ]);
    expect(() => unheatshrink(packed, 2, 11, 4)).toThrow(HeatshrinkError);
    expect(new TextDecoder().decode(unheatshrink(packed, 5, 11, 4))).toBe(
      'AAAAA',
    );
  });

  it('reads zeros before the start, and refuses a stream that ends early', () => {
    expect(
      Array.from(
        unheatshrink(
          bitsOf([
            [0, 1],
            [4, 12],
            [1, 4],
          ]),
          2,
          12,
          4,
        ),
      ),
    ).toEqual([0, 0]);
    expect(() =>
      unheatshrink(
        bitsOf([
          [1, 1],
          [0x61, 8],
        ]),
        3,
        12,
        4,
      ),
    ).toThrow(HeatshrinkError);
  });
});

describe('MeatPack', () => {
  it('unpacks two characters a byte, and a character it escapes', () => {
    const decoder = new MeatPack();
    const text = decoder.decode(
      Uint8Array.from([
        0xff, 0xff, 0xfb,
        // G and 1, then a space and X, then 1 and the line's end.
        0x1d, 0xeb, 0xc1,
        // E is not in the table: its half is escaped and the byte follows.
        0x5f, 0x45,
        // A line's end with padding after it.
        0x0c,
      ]),
    );
    expect(text).toBe('G1 X1\nE5\n');
  });

  it('reads E for the space once spaces are left out, and stops packing', () => {
    const decoder = new MeatPack();
    expect(
      decoder.decode(
        Uint8Array.from([0xff, 0xff, 0xfb, 0xff, 0xff, 0xf7, 0x1b]),
      ),
    ).toBe('E1');
    expect(decoder.decode(Uint8Array.from([0xff, 0xff, 0xfa, 0x3b]))).toBe(';');
  });

  it('keeps its state from one block to the next', () => {
    const decoder = new MeatPack();
    expect(decoder.decode(Uint8Array.from([0xff, 0xff, 0xfb, 0xff]))).toBe('');
    expect(decoder.decode(Uint8Array.from([0x3b, 0x41]))).toBe(';A');
  });
});

describe('the binary G-code reader', () => {
  it('refuses a file that is not binary G-code, and one cut inside a block', async () => {
    const text = new BgcodeReader({
      text: () => undefined,
      meta: () => undefined,
    });
    await expect(
      text.push(new TextEncoder().encode('G28 ; home all\n')),
    ).rejects.toThrow(BgcodeError);

    const bytes = await fixtureBytes('cube.bgcode');
    const cut = new BgcodeReader({
      text: () => undefined,
      meta: () => undefined,
    });
    await cut.push(bytes.subarray(0, bytes.byteLength - 100));
    expect(() => {
      cut.end();
    }).toThrow(BgcodeError);
  });

  it('hands on the metadata and the G-code text', async () => {
    const meta = new Map<string, string>();
    let gcode = '';
    const reader = new BgcodeReader({
      text: (more) => {
        gcode += more;
      },
      meta: (key, value) => {
        meta.set(key, value);
      },
    });
    await reader.push(await fixtureBytes('cube.bgcode'));
    reader.end();
    expect(meta.get('Producer')).toBe('PrusaSlicer 2.9.6');
    expect(meta.get('estimated printing time (normal mode)')).toBe('1m 40s');
    expect(meta.get('filament_diameter')).toBe('1.75');
    expect(gcode).toContain(';TYPE:External perimeter\n');
    expect(gcode).toContain(';LAYER_CHANGE\n;Z:2\n');
  });

  it('refuses a block whose checksum differs', async () => {
    const bytes = (await fixtureBytes('cube.bgcode')).slice();
    const last = bytes.length - 1;
    bytes[last] = (bytes[last] ?? 0) ^ 0xff;
    const reader = new BgcodeReader({
      text: () => undefined,
      meta: () => undefined,
    });
    await expect(reader.push(bytes)).rejects.toThrow(/checksum/u);
  });

  it('refuses a deflate block that unpacks to more or less than its size', async () => {
    const bytes = await fixtureBytes('cube.bgcode');
    const block = deflateBlock(bytes);
    for (const [change, reason] of [
      [-1, /more than its size/u],
      [1, /less than its size/u],
    ] as const) {
      const damaged = bytes.slice();
      const view = new DataView(damaged.buffer);
      view.setUint32(block.at + 4, block.size + change, true);
      // The checksum is made again, so only the size is wrong.
      view.setUint32(
        block.end,
        crc32(damaged.subarray(block.at, block.end)),
        true,
      );
      const reader = new BgcodeReader({
        text: () => undefined,
        meta: () => undefined,
      });
      await expect(reader.push(damaged)).rejects.toThrow(reason);
    }
  });

  it('never lets one burst of deflate output grow past a slice’s worth', async () => {
    // 4,086 bytes or so that inflate to 4 MiB, in a block that names 10.
    const packed = await deflated(new Uint8Array(4 * 1024 * 1024));
    const pieces: number[] = [];
    await expect(
      inflate(Uint8Array.from(packed), 10, (bytes) => pieces.push(bytes)),
    ).rejects.toThrow(/more than its size/u);
    // Deflate expands a byte at most about 1032 times.
    const burst = INFLATE_SLICE * 1032;
    expect(Math.max(...pieces)).toBeLessThanOrEqual(burst);
    expect(pieces.reduce((sum, piece) => sum + piece, 0)).toBeLessThanOrEqual(
      10 + burst,
    );
  });

  it('stops inflating at the size a block names', async () => {
    // One metadata block that names 10 bytes and inflates to 4 MiB.
    const big = await deflated(new Uint8Array(4 * 1024 * 1024));
    const header = new Uint8Array(12);
    const view = new DataView(header.buffer);
    view.setUint16(0, 0, true);
    view.setUint16(2, 1, true);
    view.setUint32(4, 10, true);
    view.setUint32(8, big.length, true);
    const body = concat(header, new Uint8Array(2), big);
    const crc = new Uint8Array(4);
    new DataView(crc.buffer).setUint32(0, crc32(body), true);
    const file = concat(
      Uint8Array.from([0x47, 0x43, 0x44, 0x45, 1, 0, 0, 0, 1, 0]),
      body,
      crc,
    );
    const reader = new BgcodeReader({
      text: () => undefined,
      meta: () => undefined,
    });
    await expect(reader.push(file)).rejects.toThrow(/more than its size/u);
  });

  it('knows when MeatPack bytes end inside a character', () => {
    const decoder = new MeatPack();
    decoder.decode(Uint8Array.from([0xff, 0xff, 0xfb, 0x5f]));
    expect(decoder.finished).toBe(false);
    decoder.decode(Uint8Array.from([0x45]));
    expect(decoder.finished).toBe(true);
  });
});

/** The print metadata block of a file: where it starts, its size, its CRC. */
const deflateBlock = (
  bytes: Uint8Array,
): { at: number; size: number; end: number } => {
  const view = new DataView(bytes.buffer, bytes.byteOffset);
  let at = 10;
  for (;;) {
    const type = view.getUint16(at, true);
    const compression = view.getUint16(at + 2, true);
    const size = view.getUint32(at + 4, true);
    const packed = compression === 0 ? size : view.getUint32(at + 8, true);
    const head = compression === 0 ? 8 : 12;
    const end = at + head + (type === 5 ? 6 : 2) + packed;
    if (compression === 1) return { at, size, end };
    at = end + 4;
  }
};

const deflated = async (bytes: Uint8Array<ArrayBuffer>): Promise<Uint8Array> =>
  new Uint8Array(
    await new Response(
      new Blob([bytes]).stream().pipeThrough(new CompressionStream('deflate')),
    ).arrayBuffer(),
  );

const concat = (...parts: Uint8Array[]): Uint8Array<ArrayBuffer> => {
  const out = new Uint8Array(parts.reduce((sum, part) => sum + part.length, 0));
  let at = 0;
  for (const part of parts) {
    out.set(part, at);
    at += part.length;
  }
  return out;
};
