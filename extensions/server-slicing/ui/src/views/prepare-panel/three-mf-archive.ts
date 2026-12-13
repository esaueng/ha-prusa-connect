import { ModelLimitError, ModelReadError } from './import-limits';

const MAX_EXPANDED_BYTES = 64 * 1024 * 1024;
const MAX_ENTRIES = 4096;
const EOCD = 0x06054b50;
// ZIP64 keeps the counts, sizes and offsets that do not fit the classic
// records in a second end record, found through a locator, and in an extra
// field of each entry (APPNOTE.TXT 4.3.14, 4.3.15 and 4.5.3).
const ZIP64_EOCD = 0x06064b50;
const ZIP64_LOCATOR = 0x07064b50;
const ZIP64_EXTRA = 0x0001;
const NO_16 = 0xffff;
const NO_32 = 0xffffffff;
const CENTRAL_FILE = 0x02014b50;
export const LOCAL_FILE = 0x04034b50;
const ZIP_STORED = 0;
const ZIP_DEFLATE = 8;

interface Entry {
  offset: number;
  size: number;
  compressedSize: number;
  method: number;
  crc: number;
  flags: number;
  name: string;
}

const invalidZip = (): Error =>
  new ModelReadError('damaged', 'Invalid 3MF ZIP archive');

/** A 64-bit field as a number, refused when a double cannot hold it exactly. */
const uint64 = (view: DataView, offset: number): number => {
  const value = view.getBigUint64(offset, true);
  if (value > BigInt(Number.MAX_SAFE_INTEGER)) throw invalidZip();
  return Number(value);
};

interface Directory {
  /** Where the central directory starts. */
  offset: number;
  /** Where the central directory must end: the first end record. */
  end: number;
  count: number;
}

/** Reads the classic end record, then the ZIP64 one when a locator is there. */
const directoryOf = (view: DataView): Directory => {
  const end = endOfDirectory(view);
  const disk = view.getUint16(end + 4, true);
  const directoryDisk = view.getUint16(end + 6, true);
  const onDisk = view.getUint16(end + 8, true);
  const count = view.getUint16(end + 10, true);
  const length = view.getUint32(end + 12, true);
  const offset = view.getUint32(end + 16, true);
  const locator = end - 20;
  if (locator < 0 || view.getUint32(locator, true) !== ZIP64_LOCATOR) {
    if (disk !== 0 || directoryDisk !== 0 || onDisk !== count)
      throw invalidZip();
    if (offset + length !== end) throw invalidZip();
    return { offset, end, count };
  }

  // A ZIP64 archive: the classic fields may hold 0xFFFF or 0xFFFFFFFF, and
  // the ZIP64 end record holds the values.
  if (
    (disk !== 0 && disk !== NO_16) ||
    (directoryDisk !== 0 && directoryDisk !== NO_16) ||
    view.getUint32(locator + 4, true) !== 0 ||
    view.getUint32(locator + 16, true) > 1
  )
    throw invalidZip();
  const record = uint64(view, locator + 8);
  if (record + 56 > locator || view.getUint32(record, true) !== ZIP64_EOCD)
    throw invalidZip();
  // The record's size field counts the bytes after itself, so the record
  // ends at the locator.
  if (record + 12 + uint64(view, record + 4) !== locator) throw invalidZip();
  const count64 = uint64(view, record + 32);
  const length64 = uint64(view, record + 40);
  const offset64 = uint64(view, record + 48);
  if (
    view.getUint32(record + 16, true) !== 0 ||
    view.getUint32(record + 20, true) !== 0 ||
    uint64(view, record + 24) !== count64 ||
    offset64 + length64 !== record
  )
    throw invalidZip();
  // A classic field that is not the ZIP64 marker must agree with the record.
  if (
    (onDisk !== NO_16 && onDisk !== count64) ||
    (count !== NO_16 && count !== count64) ||
    (length !== NO_32 && length !== length64) ||
    (offset !== NO_32 && offset !== offset64)
  )
    throw invalidZip();
  return { offset: offset64, end: record, count: count64 };
};

interface Wide {
  size?: number;
  compressedSize?: number;
  offset?: number;
  disk?: number;
}

/**
 * The ZIP64 extra field of a central directory entry. It holds, in this
 * order, only the fields whose classic value is the marker: three of 8 bytes
 * and the disk number of 4 bytes (APPNOTE.TXT 4.5.3).
 */
const zip64Fields = (
  view: DataView,
  start: number,
  end: number,
  need: Readonly<Record<keyof Wide, boolean>>,
): Wide => {
  for (let at = start; at + 4 <= end;) {
    const id = view.getUint16(at, true);
    const length = view.getUint16(at + 2, true);
    const data = at + 4;
    if (data + length > end) throw invalidZip();
    if (id === ZIP64_EXTRA) {
      const fields: Wide = {};
      let field = data;
      for (const name of ['size', 'compressedSize', 'offset'] as const) {
        if (!need[name]) continue;
        if (field + 8 > data + length) throw invalidZip();
        fields[name] = uint64(view, field);
        field += 8;
      }
      if (need.disk) {
        if (field + 4 > data + length) throw invalidZip();
        fields.disk = view.getUint32(field, true);
      }
      return fields;
    }
    at = data + length;
  }
  throw invalidZip();
};

const endOfDirectory = (view: DataView): number => {
  // The end record is 22 bytes plus a comment of at most 65,535 bytes.
  for (
    let offset = view.byteLength - 22;
    offset >= Math.max(0, view.byteLength - 22 - 65535);
    offset -= 1
  ) {
    if (
      view.getUint32(offset, true) === EOCD &&
      offset + 22 + view.getUint16(offset + 20, true) === view.byteLength
    )
      return offset;
  }
  throw invalidZip();
};

const crcTable = Uint32Array.from({ length: 256 }, (_, byte) => {
  for (let bit = 0; bit < 8; bit += 1)
    byte = (byte >>> 1) ^ (byte & 1 ? 0xedb88320 : 0);
  return byte;
});

const crc32 = (bytes: Uint8Array): number => {
  let crc = 0xffffffff;
  for (const byte of bytes)
    crc = (crc >>> 8) ^ (crcTable[(crc ^ byte) & 0xff] ?? 0);
  return (crc ^ 0xffffffff) >>> 0;
};

const inflate = async (
  compressed: Uint8Array,
  size: number,
): Promise<Uint8Array> => {
  let offset = 0;
  const source = new ReadableStream<BufferSource>({
    pull(controller) {
      // Limit how much compressed data the inflater sees in one push.
      const next = Math.min(offset + 4096, compressed.length);
      if (offset < next) controller.enqueue(compressed.slice(offset, next));
      offset = next;
      if (offset === compressed.length) controller.close();
    },
  });
  const reader = source
    .pipeThrough(new DecompressionStream('deflate-raw'))
    .getReader();
  const expanded = new Uint8Array(size);
  let written = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (written + value.length > size)
        throw new ModelLimitError('3MF expands beyond its declared size');
      expanded.set(value, written);
      written += value.length;
    }
  } finally {
    void reader.cancel().catch(() => undefined);
    reader.releaseLock();
  }
  if (written !== size) throw invalidZip();
  return expanded;
};

/** Reads only the parts used by Prepare from a single-disk OPC ZIP archive. */
export class ThreeMFArchive {
  #bytes: Uint8Array;
  #view: DataView;
  #directory: number;
  #entries = new Map<string, Entry>();

  constructor(bytes: Uint8Array) {
    this.#bytes = bytes;
    this.#view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const view = this.#view;
    const { offset, end, count } = directoryOf(view);
    this.#directory = offset;
    if (count > MAX_ENTRIES)
      throw new ModelLimitError('Too many 3MF archive entries');

    const decoder = new TextDecoder('utf-8', { fatal: true });
    let total = 0;
    let at = this.#directory;
    for (let i = 0; i < count; i += 1) {
      if (at + 46 > end || view.getUint32(at, true) !== CENTRAL_FILE)
        throw invalidZip();
      const nameEnd = at + 46 + view.getUint16(at + 28, true);
      const extraEnd = nameEnd + view.getUint16(at + 30, true);
      const next = extraEnd + view.getUint16(at + 32, true);
      if (next > end) throw invalidZip();

      const name = decoder.decode(bytes.subarray(at + 46, nameEnd));
      const key = name.toLowerCase();
      const size = view.getUint32(at + 24, true);
      const compressedSize = view.getUint32(at + 20, true);
      const offset = view.getUint32(at + 42, true);
      const disk = view.getUint16(at + 34, true);
      const need = {
        size: size === NO_32,
        compressedSize: compressedSize === NO_32,
        offset: offset === NO_32,
        disk: disk === NO_16,
      };
      const wide = Object.values(need).some(Boolean)
        ? zip64Fields(view, nameEnd, extraEnd, need)
        : {};
      // A single-disk archive: every entry starts on disk 0. A ZIP64 writer
      // may keep that 0 in the extra field and put the marker here.
      if ((wide.disk ?? disk) !== 0) throw invalidZip();
      const entry = {
        offset: wide.offset ?? offset,
        size: wide.size ?? size,
        compressedSize: wide.compressedSize ?? compressedSize,
        method: view.getUint16(at + 10, true),
        crc: view.getUint32(at + 16, true),
        flags: view.getUint16(at + 8, true),
        name,
      };
      if (this.#entries.has(key)) throw invalidZip();
      this.#entries.set(key, entry);
      at = next;
      total += entry.size;
      if (total > MAX_EXPANDED_BYTES)
        throw new ModelLimitError(
          '3MF archive exceeds 64 MiB when expanded',
          'expanded',
        );
    }
    if (at !== end) throw invalidZip();
  }

  has(name: string): boolean {
    return this.#entries.has(name.toLowerCase());
  }

  async read(name: string): Promise<Uint8Array | undefined> {
    const entry = this.#entries.get(name.toLowerCase());
    if (!entry) return undefined;
    const { offset, size, compressedSize, method, crc, flags } = entry;
    const view = this.#view;
    if (
      offset + 30 > this.#directory ||
      view.getUint32(offset, true) !== LOCAL_FILE ||
      view.getUint16(offset + 6, true) !== flags ||
      view.getUint16(offset + 8, true) !== method ||
      (flags & 1) !== 0
    )
      throw invalidZip();

    const nameEnd = offset + 30 + view.getUint16(offset + 26, true);
    const start = nameEnd + view.getUint16(offset + 28, true);
    const end = start + compressedSize;
    if (
      end > this.#directory ||
      new TextDecoder('utf-8', { fatal: true }).decode(
        this.#bytes.subarray(offset + 30, nameEnd),
      ) !== entry.name
    )
      throw invalidZip();

    if (method !== ZIP_STORED && method !== ZIP_DEFLATE) throw invalidZip();
    const compressed = this.#bytes.subarray(start, end);
    const data =
      method === ZIP_STORED ? compressed : await inflate(compressed, size);
    if (data.length !== size || crc32(data) !== crc) throw invalidZip();
    return data;
  }
}
