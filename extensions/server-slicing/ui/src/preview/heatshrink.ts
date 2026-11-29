// The heatshrink decoder, for the G-code blocks of a binary G-code file.
// heatshrink is an LZSS format: a bit stream, most significant bit first, of
// literals and back references into the bytes already written. A 1 bit is
// followed by one literal byte. A 0 bit is followed by an index of `window`
// bits and a count of `lookahead` bits, each stored as its value less one.
// libbgcode uses a window of 11 or 12 bits and a lookahead of 4. The window
// starts filled with zeros, and the encoder may refer to them, so a reference
// before the first byte written reads a zero.

/** The input ended before `size` bytes came out, or holds more than them. */
export class HeatshrinkError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'HeatshrinkError';
  }
}

/**
 * Unpacks `input` into exactly `size` bytes. A block's header says its
 * unpacked size. The output must end there: a back reference that runs past
 * it, or bytes left after it, are refused. Only the padding bits at the end
 * of the last byte are ignored.
 */
export const unheatshrink = (
  input: Uint8Array,
  size: number,
  window: number,
  lookahead: number,
): Uint8Array<ArrayBuffer> => {
  const out = new Uint8Array(size);
  let written = 0;
  let byte = 0;
  let bit = 0;

  const bits = (count: number): number => {
    let value = 0;
    for (let left = count; left > 0; left -= 1) {
      if (bit === 0) {
        if (byte >= input.length)
          throw new HeatshrinkError('The heatshrink stream ended early');
        bit = 8;
        byte += 1;
      }
      bit -= 1;
      value = (value << 1) | (((input[byte - 1] ?? 0) >> bit) & 1);
    }
    return value;
  };

  while (written < size) {
    if (bits(1) === 1) {
      out[written] = bits(8);
      written += 1;
      continue;
    }
    const distance = bits(window) + 1;
    const count = bits(lookahead) + 1;
    // A reference that runs past the size is data past it, not padding.
    if (written + count > size)
      throw new HeatshrinkError(
        'The heatshrink stream holds more than its size',
      );
    for (let at = 0; at < count; at += 1) {
      out[written] = written >= distance ? (out[written - distance] ?? 0) : 0;
      written += 1;
    }
  }
  // Only the padding of the last byte may be left: anything more is data
  // past the size the block names.
  if (byte < input.length)
    throw new HeatshrinkError('The heatshrink stream holds more than its size');
  return out;
};
