// Reads Prusa's binary G-code (.bgcode) a piece at a time and hands on its
// G-code as text, the way libbgcode writes the format. A file is a 10-byte
// header and then blocks: metadata, pictures and G-code. Each block is a
// header, its parameters, its data packed with deflate or heatshrink, and a
// CRC32 when the header says so. G-code is also encoded with MeatPack. The
// CRC is not checked: the file came from the server's own storage, and a
// damaged block fails to unpack.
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

const inflate = async (data: Uint8Array<ArrayBuffer>): Promise<Uint8Array> => {
  // libbgcode writes deflate with the zlib header, which is what the
  // platform calls 'deflate'.
  const stream = new Blob([data])
    .stream()
    .pipeThrough(new DecompressionStream('deflate'));
  return new Uint8Array(await new Response(stream).arrayBuffer());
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
      this.#checksum = view.getUint16(8, true) === 1 ? 4 : 0;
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

  /** Says whether the file ended on a block's end. */
  end(): void {
    if (!this.#headerRead || this.#length > 0)
      throw new BgcodeError('The binary G-code file ends inside a block');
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
        return inflate(data);
      case 2:
        return unheatshrink(data, size, 11, 4);
      case 3:
        return unheatshrink(data, size, 12, 4);
    }
    throw new BgcodeError(`Compression ${String(compression)} is not read`);
  }
}
