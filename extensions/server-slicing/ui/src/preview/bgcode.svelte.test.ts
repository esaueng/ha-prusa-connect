// The parts of the binary G-code reader, each against bytes built in the test.
import { describe, expect, it } from 'vitest';

import { BgcodeError, BgcodeReader } from './bgcode';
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
});
