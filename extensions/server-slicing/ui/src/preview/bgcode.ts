// Reads Prusa's binary G-code (.bgcode) a piece at a time and hands on its
// G-code as text, the way libbgcode writes the format. A file is a 10-byte
// header and then blocks: metadata, pictures and G-code. Each block is a
// header, its parameters, its data packed with deflate or heatshrink, and a
// CRC32 when the header says so. G-code is also encoded with MeatPack. A
// block whose CRC32 differs, or whose data unpacks to any size but the one
// its header names, stops the read: a damaged file is refused, never drawn.
import { unheatshrink } from './heatshrink';
import { MeatPack } from './meatpack';

export const MAGIC = [0x47, 0x43, 0x44, 0x45] as const; // "GCDE"

const FILE_HEADER = 10;
const BLOCK_HEADER = 8;
const GCODE = 1;
const THUMBNAIL = 5;
const METADATA = new Set([0, 2, 3, 4]);
/** libbgcode writes blocks of 64 KiB, so a larger one is a damaged file. */
const MAX_BLOCK_BYTES = 16 * 1024 * 1024;

export class BgcodeError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'BgcodeError';
  }
}

/** True when `bytes` start the way a binary G-code file does. */
export const isBgcode = (bytes: Uint8Array): boolean =>
  MAGIC.every((value, at) => bytes[at] === value);

/** Where the reader hands what it unpacks. */
export interface BgcodeSink {
  text(gcode: string): void;
  meta(key: string, value: string): void;
}

/** The CRC-32 of zlib and libbgcode, with its table built once. */
const CRC_TABLE = Uint32Array.from({ length: 256 }, (_, at) => {
  let value = at;
  for (let bit = 0; bit < 8; bit += 1)
    value = value & 1 ? 0xedb88320 ^ (value >>> 1) : value >>> 1;
  return value >>> 0;
});

export const crc32 = (bytes: Uint8Array): number => {
  let crc = 0xffffffff;
  for (const byte of bytes)
    crc = (CRC_TABLE[(crc ^ byte) & 0xff] ?? 0) ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
};

/** The compressed bytes given to the inflater at a time. */
export const INFLATE_SLICE = 128;

/**
 * Inflates a block into exactly `size` bytes. The compressed bytes go in
 * INFLATE_SLICE at a time, and the next slice waits until the output of the
 * last one is read. Deflate expands a byte at most about 1032 times, so no
 * single burst of output passes about 132 KB, and the read stops at the first
 * byte past `size`: a block that names a small size cannot make the page hold
 * a large one. `chunk` hears the size of each piece of output, for a test.
 */
export const inflate = async (
  data: Uint8Array<ArrayBuffer>,
  size: number,
  chunk?: (bytes: number) => void,
): Promise<Uint8Array> => {
  // libbgcode writes deflate with the zlib header, which is what the
  // platform calls 'deflate'.
  const stream = new DecompressionStream('deflate');
  const writer = stream.writable.getWriter();
  const reader = stream.readable.getReader();
  let stopped = false;
  // A function, so each slice reads the flag anew.
  const going = (): boolean => !stopped;
  const feeding = (async () => {
    for (let at = 0; at < data.length && going(); at += INFLATE_SLICE)
      await writer.write(data.subarray(at, at + INFLATE_SLICE));
    if (going()) await writer.close();
  })();
  // A failure of the feed shows on the read side too.
  feeding.catch(() => undefined);
  const out = new Uint8Array(size);
  let written = 0;
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      chunk?.(value.byteLength);
      if (written + value.byteLength > size)
        throw new BgcodeError('A deflate block holds more than its size');
      out.set(value, written);
      written += value.byteLength;
    }
  } catch (error) {
    stopped = true;
    void reader.cancel().catch(() => undefined);
    void writer.abort().catch(() => undefined);
    if (error instanceof BgcodeError) throw error;
    throw new BgcodeError('A deflate block is damaged');
  }
  if (written !== size)
    throw new BgcodeError('A deflate block holds less than its size');
  return out;
};

export class BgcodeReader {
  #buffer = new Uint8Array(1 << 16);
  #length = 0;
  #headerRead = false;
  #checksum = 0;
  readonly #meatpack = new MeatPack();
  readonly #text = new TextDecoder();
  readonly #sink: BgcodeSink;

  constructor(sink: BgcodeSink) {
    this.#sink = sink;
  }

  /** Takes the next bytes of the file and unpacks every block they finish. */
  async push(bytes: Uint8Array): Promise<void> {
    this.#append(bytes);
    let at = 0;
    if (!this.#headerRead) {
      if (this.#length < FILE_HEADER) return;
      if (!isBgcode(this.#buffer))
        throw new BgcodeError('Not a binary G-code file');
      const view = new DataView(this.#buffer.buffer);
      const version = view.getUint32(4, true);
      if (version !== 1)
        throw new BgcodeError(
          `Binary G-code version ${String(version)} is not read`,
        );
      const checksum = view.getUint16(8, true);
      if (checksum > 1)
        throw new BgcodeError(
          `Binary G-code checksum ${String(checksum)} is not read`,
        );
      this.#checksum = checksum === 1 ? 4 : 0;
      this.#headerRead = true;
      at = FILE_HEADER;
    }
    for (;;) {
      const used = await this.#block(at);
      if (used === 0) break;
      at += used;
    }
    this.#buffer.copyWithin(0, at, this.#length);
    this.#length -= at;
  }

  /** Says whether the file ended on a block's end, and between characters. */
  end(): void {
    if (!this.#headerRead || this.#length > 0)
      throw new BgcodeError('The binary G-code file ends inside a block');
    if (!this.#meatpack.finished)
      throw new BgcodeError('The binary G-code ends inside a character');
  }

  #append(bytes: Uint8Array): void {
    const needed = this.#length + bytes.length;
    if (needed > this.#buffer.length) {
      let size = this.#buffer.length;
      while (size < needed) size *= 2;
      const bigger = new Uint8Array(size);
      bigger.set(this.#buffer.subarray(0, this.#length));
      this.#buffer = bigger;
    }
    this.#buffer.set(bytes, this.#length);
    this.#length = needed;
  }

  /** Unpacks the block at `at` and answers its length, or 0 if it is not all here. */
  async #block(at: number): Promise<number> {
    const left = this.#length - at;
    if (left < BLOCK_HEADER) return 0;
    const view = new DataView(this.#buffer.buffer, at);
    const type = view.getUint16(0, true);
    const compression = view.getUint16(2, true);
    const size = view.getUint32(4, true);
    let head = BLOCK_HEADER;
    let packed = size;
    if (compression !== 0) {
      if (left < head + 4) return 0;
      packed = view.getUint32(head, true);
      head += 4;
    }
    if (size > MAX_BLOCK_BYTES || packed > MAX_BLOCK_BYTES)
      throw new BgcodeError('A binary G-code block is too large');
    const params = type === THUMBNAIL ? 6 : 2;
    const total = head + params + packed + this.#checksum;
    if (left < total) return 0;
    const encoding = view.getUint16(head, true);
    const start = at + head + params;
    if (this.#checksum > 0) {
      const end = start + packed;
      const stored = new DataView(this.#buffer.buffer).getUint32(end, true);
      if (crc32(this.#buffer.subarray(at, end)) !== stored)
        throw new BgcodeError('A binary G-code block fails its checksum');
    }
    // A copy, because the buffer is reused for the next bytes.
    const data = this.#buffer.slice(start, start + packed);
    if (type === GCODE) {
      const raw = await this.#unpack(compression, data, size);
      this.#sink.text(
        encoding === 0
          ? this.#text.decode(raw, { stream: true })
          : this.#meatpack.decode(raw),
      );
    } else if (METADATA.has(type) && encoding === 0) {
      const raw = await this.#unpack(compression, data, size);
      for (const line of new TextDecoder().decode(raw).split('\n')) {
        const equals = line.indexOf('=');
        if (equals > 0)
          this.#sink.meta(line.slice(0, equals), line.slice(equals + 1));
      }
    }
    return total;
  }

  async #unpack(
    compression: number,
    data: Uint8Array<ArrayBuffer>,
    size: number,
  ): Promise<Uint8Array> {
    switch (compression) {
      case 0:
        return data;
      case 1:
        return inflate(data, size);
      case 2:
        return unheatshrink(data, size, 11, 4);
      case 3:
        return unheatshrink(data, size, 12, 4);
    }
    throw new BgcodeError(`Compression ${String(compression)} is not read`);
  }
}
