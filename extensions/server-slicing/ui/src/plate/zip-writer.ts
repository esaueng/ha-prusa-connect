// Writes a ZIP archive of a few entries, each compressed with deflate by the
// browser's own CompressionStream. The layout is APPNOTE.TXT, sections 4.3
// and 4.4, without ZIP64: a plate is far smaller than 4 GiB.

const LOCAL_FILE = 0x04034b50;
const CENTRAL_FILE = 0x02014b50;
const END_OF_DIRECTORY = 0x06054b50;
const DEFLATE = 8;
/** Version 2.0, the first that reads deflate. */
const VERSION = 20;
/** Bit 11: the names are UTF-8. */
const UTF8_NAMES = 0x0800;
/** 1980-01-01 00:00 in MS-DOS time, so the same plate writes the same bytes. */
const DOS_DATE = (0 << 9) | (1 << 5) | 1;

const crcTable = Uint32Array.from({ length: 256 }, (_, byte) => {
  for (let bit = 0; bit < 8; bit += 1)
    byte = (byte >>> 1) ^ (byte & 1 ? 0xedb88320 : 0);
  return byte;
});

/** Carries a CRC-32 over one more chunk. */
const crcOver = (crc: number, chunk: Uint8Array): number => {
  let next = crc;
  for (const byte of chunk)
    next = (next >>> 8) ^ (crcTable[(next ^ byte) & 0xff] ?? 0);
  return next;
};

/** Lets the page draw and answer the pointer before the work goes on. */
const nextTask = (): Promise<void> =>
  new Promise((resolve) => {
    setTimeout(resolve, 0);
  });

/**
 * The bytes compressed with raw deflate, and their CRC-32, in one pass. A
 * stream piped whole runs in microtasks and holds the page for as long as a
 * large plate's project takes, about a second at two million triangles. So
 * each chunk, about 1 MB, is written on its own, with a pause after it.
 */
const deflateWithCrc = async (
  chunks: readonly Uint8Array<ArrayBuffer>[],
): Promise<{ crc: number; data: Uint8Array<ArrayBuffer> }> => {
  const stream = new CompressionStream('deflate-raw');
  const writer = stream.writable.getWriter();
  const read = new Response(stream.readable).arrayBuffer();
  let crc = 0xffffffff;
  for (const chunk of chunks) {
    crc = crcOver(crc, chunk);
    await writer.write(chunk);
    await nextTask();
  }
  await writer.close();
  return {
    crc: (crc ^ 0xffffffff) >>> 0,
    data: new Uint8Array(await read),
  };
};

export interface ZipEntry {
  readonly name: string;
  /** The entry's bytes, in pieces, so a large text need not be one string. */
  readonly data: readonly Uint8Array<ArrayBuffer>[];
}

/** A little-endian record written field by field. */
class Record {
  readonly bytes: Uint8Array<ArrayBuffer>;
  readonly #view: DataView;
  #at = 0;

  constructor(size: number) {
    this.bytes = new Uint8Array(size);
    this.#view = new DataView(this.bytes.buffer);
  }

  u16(value: number): this {
    this.#view.setUint16(this.#at, value, true);
    this.#at += 2;
    return this;
  }

  u32(value: number): this {
    this.#view.setUint32(this.#at, value, true);
    this.#at += 4;
    return this;
  }

  raw(value: Uint8Array): this {
    this.bytes.set(value, this.#at);
    this.#at += value.length;
    return this;
  }
}

const encoder = new TextEncoder();

/** The archive of the entries, in order. */
export const writeZip = async (entries: readonly ZipEntry[]): Promise<Blob> => {
  const parts: Uint8Array<ArrayBuffer>[] = [];
  const central: Uint8Array<ArrayBuffer>[] = [];
  let offset = 0;

  for (const entry of entries) {
    const name = encoder.encode(entry.name);
    const size = entry.data.reduce((total, chunk) => total + chunk.length, 0);
    const { crc, data: packed } = await deflateWithCrc(entry.data);

    const local = new Record(30 + name.length)
      .u32(LOCAL_FILE)
      .u16(VERSION)
      .u16(UTF8_NAMES)
      .u16(DEFLATE)
      .u16(0)
      .u16(DOS_DATE)
      .u32(crc)
      .u32(packed.length)
      .u32(size)
      .u16(name.length)
      .u16(0)
      .raw(name);

    central.push(
      new Record(46 + name.length)
        .u32(CENTRAL_FILE)
        .u16(VERSION)
        .u16(VERSION)
        .u16(UTF8_NAMES)
        .u16(DEFLATE)
        .u16(0)
        .u16(DOS_DATE)
        .u32(crc)
        .u32(packed.length)
        .u32(size)
        .u16(name.length)
        .u16(0)
        .u16(0)
        .u16(0)
        .u16(0)
        .u32(0)
        .u32(offset)
        .raw(name).bytes,
    );

    parts.push(local.bytes, packed);
    offset += local.bytes.length + packed.length;
  }

  const directorySize = central.reduce((total, one) => total + one.length, 0);
  const end = new Record(22)
    .u32(END_OF_DIRECTORY)
    .u16(0)
    .u16(0)
    .u16(entries.length)
    .u16(entries.length)
    .u32(directorySize)
    .u32(offset)
    .u16(0);

  return new Blob([...parts, ...central, end.bytes], {
    type: 'application/vnd.ms-package.3dmanufacturing-3dmodel+xml',
  });
};
