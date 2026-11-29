// Builds ZIP archives in memory for the import tests, so a test can name the
// exact records an archive holds: classic or ZIP64, and a broken field where a
// test needs one. The layout follows APPNOTE.TXT, sections 4.3 and 4.5.

export interface ZipEntry {
  name: string;
  data: Uint8Array | string;
}

/** The three fields of an entry that ZIP64 can widen. */
export type WideField = 'size' | 'compressedSize' | 'offset';

export interface ZipOptions {
  /** Write ZIP64 end records and a ZIP64 extra field on every entry. */
  zip64?: boolean;
  /** The entry fields set to 0xFFFFFFFF and moved to the extra field. */
  wide?: readonly WideField[];
  /** Writes the ZIP64 extra field. False leaves it out to test the refusal. */
  extra?: boolean;
  /** Changes a value before it goes into the ZIP64 extra field. */
  widen?: (field: WideField, value: bigint) => bigint;
  /** The entry count written in the ZIP64 end record. */
  count?: bigint;
  /** The ZIP64 end record offset written in the locator. */
  recordOffset?: bigint;
  /**
   * Puts the 0xFFFF marker in each entry's disk-start field and this disk
   * number at the end of its ZIP64 extra field.
   */
  disk?: number;
}

const NO_16 = 0xffff;
const NO_32 = 0xffffffff;
const encoder = new TextEncoder();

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

const deflate = async (bytes: Uint8Array): Promise<Uint8Array> =>
  new Uint8Array(
    await new Response(
      new Blob([Uint8Array.from(bytes)])
        .stream()
        .pipeThrough(new CompressionStream('deflate-raw')),
    ).arrayBuffer(),
  );

/** A little-endian record written field by field. */
class Writer {
  #bytes: number[] = [];

  u16(value: number): this {
    this.#bytes.push(value & 0xff, (value >>> 8) & 0xff);
    return this;
  }

  u32(value: number): this {
    return this.u16(value & 0xffff).u16(value >>> 16);
  }

  u64(value: bigint): this {
    return this.u32(Number(value & 0xffffffffn)).u32(Number(value >> 32n));
  }

  bytes(value: Uint8Array): this {
    this.#bytes.push(...value);
    return this;
  }

  get length(): number {
    return this.#bytes.length;
  }

  done(): Uint8Array {
    return Uint8Array.from(this.#bytes);
  }
}

const concat = (parts: readonly Uint8Array[]): Uint8Array => {
  const out = new Uint8Array(parts.reduce((sum, part) => sum + part.length, 0));
  let at = 0;
  for (const part of parts) {
    out.set(part, at);
    at += part.length;
  }
  return out;
};

/** Every entry is deflated, the way slicers write a 3MF. */
export const zip = async (
  entries: readonly ZipEntry[],
  options: ZipOptions = {},
): Promise<Uint8Array> => {
  const zip64 = options.zip64 ?? false;
  const wide = new Set<WideField>(
    zip64 ? (options.wide ?? ['size', 'compressedSize', 'offset']) : [],
  );
  const widen = options.widen ?? ((_field, value) => value);
  const files: Uint8Array[] = [];
  const central: Uint8Array[] = [];
  let offset = 0;

  for (const entry of entries) {
    const name = encoder.encode(entry.name);
    const raw =
      typeof entry.data === 'string' ? encoder.encode(entry.data) : entry.data;
    const body = await deflate(raw);
    const crc = crc32(raw);
    const values: Record<WideField, bigint> = {
      size: BigInt(raw.length),
      compressedSize: BigInt(body.length),
      offset: BigInt(offset),
    };
    const field = (key: WideField): number =>
      wide.has(key) ? NO_32 : Number(values[key]);

    const extra = new Writer();
    const disk = options.disk;
    if ((wide.size > 0 || disk !== undefined) && options.extra !== false) {
      const data = new Writer();
      for (const key of ['size', 'compressedSize', 'offset'] as const)
        if (wide.has(key)) data.u64(widen(key, values[key]));
      if (disk !== undefined) data.u32(disk);
      extra.u16(0x0001).u16(data.length).bytes(data.done());
    }
    const extraBytes = extra.done();

    const local = new Writer()
      .u32(0x04034b50)
      .u16(zip64 ? 45 : 20)
      .u16(0)
      .u16(8)
      .u32(0)
      .u32(crc)
      .u32(body.length)
      .u32(raw.length)
      .u16(name.length)
      .u16(0)
      .bytes(name)
      .done();
    files.push(local, body);

    central.push(
      new Writer()
        .u32(0x02014b50)
        .u16(zip64 ? 45 : 20)
        .u16(zip64 ? 45 : 20)
        .u16(0)
        .u16(8)
        .u32(0)
        .u32(crc)
        .u32(field('compressedSize'))
        .u32(field('size'))
        .u16(name.length)
        .u16(extraBytes.length)
        .u16(0)
        .u16(disk === undefined ? 0 : NO_16)
        .u16(0)
        .u32(0)
        .u32(field('offset'))
        .bytes(name)
        .bytes(extraBytes)
        .done(),
    );
    offset += local.length + body.length;
  }

  const directory = concat(central);
  const tail: Uint8Array[] = [];
  const count = entries.length;
  if (zip64) {
    const record = BigInt(offset + directory.length);
    const total = options.count ?? BigInt(count);
    tail.push(
      new Writer()
        .u32(0x06064b50)
        .u64(44n)
        .u16(45)
        .u16(45)
        .u32(0)
        .u32(0)
        .u64(total)
        .u64(total)
        .u64(BigInt(directory.length))
        .u64(BigInt(offset))
        .done(),
      new Writer()
        .u32(0x07064b50)
        .u32(0)
        .u64(options.recordOffset ?? record)
        .u32(1)
        .done(),
    );
  }
  tail.push(
    new Writer()
      .u32(0x06054b50)
      .u16(0)
      .u16(0)
      .u16(zip64 ? NO_16 : count)
      .u16(zip64 ? NO_16 : count)
      .u32(zip64 ? NO_32 : directory.length)
      .u32(zip64 ? NO_32 : offset)
      .u16(0)
      .done(),
  );
  return concat([...files, directory, ...tail]);
};

/** A 3MF of one wedge, 40 × 30 × 1.5 mm, placed at (10, 20, 0). */
export const WEDGE_MODEL = `<?xml version="1.0" encoding="UTF-8"?>
<model unit="millimeter" xmlns="http://schemas.microsoft.com/3dmanufacturing/core/2015/02">
  <resources>
    <object id="1" type="model">
      <mesh>
        <vertices>
          <vertex x="0" y="0" z="0"/>
          <vertex x="40" y="0" z="0"/>
          <vertex x="0" y="30" z="0"/>
          <vertex x="0" y="0" z="1.5"/>
        </vertices>
        <triangles>
          <triangle v1="0" v2="2" v3="1"/>
          <triangle v1="0" v2="1" v3="3"/>
          <triangle v1="1" v2="2" v3="3"/>
          <triangle v1="2" v2="0" v3="3"/>
        </triangles>
      </mesh>
    </object>
  </resources>
  <build>
    <item objectid="1" transform="1 0 0 0 1 0 0 0 1 10 20 0"/>
  </build>
</model>
`;

const RELS = `<?xml version="1.0" encoding="UTF-8"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Target="/3D/3dmodel.model" Id="rel-1" Type="http://schemas.microsoft.com/3dmanufacturing/2013/01/3dmodel"/>
</Relationships>
`;

/** The entries of a 3MF package around one model part. */
export const threeMF = (model: string): ZipEntry[] => [
  { name: '3D/3dmodel.model', data: model },
  { name: '_rels/.rels', data: RELS },
];
