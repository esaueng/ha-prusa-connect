import { expect, it } from 'vitest';

import { threeMF, WEDGE_MODEL, zip, type ZipOptions } from '../../test/zip';
import { ModelLimitError, ModelReadError } from './import-limits';
import { combineParts, readMeshFile } from './mesh-import';

const file = async (options: ZipOptions): Promise<File> =>
  new File(
    [Uint8Array.from(await zip(threeMF(WEDGE_MODEL), options))],
    'wedge.3mf',
  );

const wedgeBounds = async (options: ZipOptions): Promise<number[][]> => {
  const { parts } = await readMeshFile(await file(options));
  const geometry = combineParts(parts);
  geometry.computeBoundingBox();
  const box = geometry.boundingBox;
  geometry.dispose();
  for (const part of parts) part.geometry.dispose();
  if (!box) throw new Error('The wedge has no bounds');
  return [box.min.toArray(), box.max.toArray()];
};

const WEDGE = [
  [10, 20, 0],
  [50, 50, 1.5],
];

it('reads a classic ZIP 3MF', async () => {
  expect(await wedgeBounds({})).toEqual(WEDGE);
});

// Bambu Studio writes its 3MF files this way: every entry's sizes and offset
// in a ZIP64 extra field, and the directory found through the ZIP64 records.
it('reads a ZIP64 3MF with its sizes and offsets in the extra field', async () => {
  expect(await wedgeBounds({ zip64: true })).toEqual(WEDGE);
});

it('reads a ZIP64 extra field that holds only the fields the entry widened', async () => {
  expect(await wedgeBounds({ zip64: true, wide: ['offset'] })).toEqual(WEDGE);
  expect(
    await wedgeBounds({ zip64: true, wide: ['compressedSize', 'offset'] }),
  ).toEqual(WEDGE);
});

it.each<[string, ZipOptions]>([
  [
    'an offset above the largest safe integer',
    {
      zip64: true,
      widen: (field, value) =>
        field === 'offset' ? BigInt(Number.MAX_SAFE_INTEGER) + 1n : value,
    },
  ],
  ['a widened entry with no ZIP64 extra field', { zip64: true, extra: false }],
  [
    'a locator that points past the end record',
    { zip64: true, recordOffset: 2n ** 60n },
  ],
  [
    'an entry offset that points at the wrong place',
    {
      zip64: true,
      widen: (field, value) => (field === 'offset' ? value + 1n : value),
    },
  ],
])('refuses a ZIP64 archive with %s as damaged', async (_name, options) => {
  const result = readMeshFile(await file(options));
  await expect(result).rejects.toBeInstanceOf(ModelReadError);
  await expect(result).rejects.toMatchObject({ reason: 'damaged' });
});

it('keeps the 64 MiB expanded limit for a size in the ZIP64 extra field', async () => {
  const result = readMeshFile(
    await file({
      zip64: true,
      widen: (field, value) =>
        field === 'size' ? BigInt(64 * 1024 * 1024 + 1) : value,
    }),
  );
  await expect(result).rejects.toBeInstanceOf(ModelLimitError);
  await expect(result).rejects.toThrow('exceeds 64 MiB');
});

it('keeps the entry cap for a count in the ZIP64 end record', async () => {
  const result = readMeshFile(await file({ zip64: true, count: 5000n }));
  await expect(result).rejects.toBeInstanceOf(ModelLimitError);
  await expect(result).rejects.toThrow('Too many 3MF archive entries');
});

it('checks the CRC of a ZIP64 entry', async () => {
  const bytes = await zip(threeMF(WEDGE_MODEL), { zip64: true });
  // The CRC of the first entry, in its central directory record.
  const directory = bytes.findIndex(
    (_, at) =>
      bytes[at] === 0x50 &&
      bytes[at + 1] === 0x4b &&
      bytes[at + 2] === 0x01 &&
      bytes[at + 3] === 0x02,
  );
  const changed = Uint8Array.from(bytes);
  changed[directory + 16] = (changed[directory + 16] ?? 0) ^ 0xff;
  const result = readMeshFile(new File([changed], 'wedge.3mf'));
  await expect(result).rejects.toMatchObject({ reason: 'damaged' });
});

// Some ZIP64 writers mark the disk-start field and keep disk 0 in the extra
// field, as APPNOTE.TXT 4.4.13 and 4.5.3 allow.
it('reads a ZIP64 entry whose disk start is in the extra field', async () => {
  expect(await wedgeBounds({ zip64: true, disk: 0 })).toEqual(WEDGE);
  expect(await wedgeBounds({ zip64: true, wide: ['offset'], disk: 0 })).toEqual(
    WEDGE,
  );
});

it('refuses an entry that starts on another disk', async () => {
  const result = readMeshFile(await file({ zip64: true, disk: 1 }));
  await expect(result).rejects.toMatchObject({ reason: 'damaged' });
});
