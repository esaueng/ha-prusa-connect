import { STLLoader } from 'three/addons/loaders/STLLoader.js';

import {
  MAX_PLATE_TRIANGLES,
  ModelLimitError,
  ModelReadError,
  PLACED_HEADER,
} from './import-limits';
import type { MeshReader } from './mesh-import';

const HEADER_BYTES = 84;
const TRIANGLE_BYTES = 50;

const faceCount = (bytes: Uint8Array): number =>
  bytes.length < HEADER_BYTES
    ? 0
    : new DataView(bytes.buffer, bytes.byteOffset).getUint32(80, true);

const asciiHeader = (bytes: Uint8Array): boolean =>
  // STLLoader recognises the signature at any of the first five byte offsets.
  new TextDecoder('windows-1252')
    .decode(bytes.subarray(0, 9))
    .includes('solid');

// The first bytes of file formats a person may save under .stl by mistake:
// PNG, JPEG, GIF, PDF, ZIP (and 3MF), gzip and STEP.
const FOREIGN = [
  [0x89, 0x50, 0x4e, 0x47],
  [0xff, 0xd8, 0xff],
  [0x47, 0x49, 0x46, 0x38],
  [0x25, 0x50, 0x44, 0x46],
  [0x50, 0x4b, 0x03, 0x04],
  [0x50, 0x4b, 0x05, 0x06],
  [0x1f, 0x8b],
  [...new TextEncoder().encode('ISO-10303-21')],
];

/** The file starts with the signature of another format. */
const foreign = (bytes: Uint8Array): boolean =>
  FOREIGN.some(
    (magic) =>
      bytes.length >= magic.length &&
      magic.every((value, index) => bytes[index] === value),
  );

const binaryLength = (bytes: Uint8Array): number =>
  HEADER_BYTES + faceCount(bytes) * TRIANGLE_BYTES;

/**
 * The size the header's triangle count gives is the file's size. The 80-byte
 * header is free text, so this holds whatever the header starts with.
 */
const exactBinary = (bytes: Uint8Array): boolean =>
  bytes.length >= HEADER_BYTES && binaryLength(bytes) === bytes.length;

/** The header counts more triangles than the file holds. */
const overruns = (bytes: Uint8Array): boolean =>
  bytes.length >= HEADER_BYTES &&
  faceCount(bytes) > 0 &&
  binaryLength(bytes) > bytes.length;

const FACET = new TextEncoder().encode('facet');

/** An ASCII STL names each triangle with `facet`. */
const hasFacet = (bytes: Uint8Array): boolean => {
  const first = FACET[0];
  for (let at = bytes.indexOf(first ?? 0); at !== -1;) {
    if (FACET.every((value, index) => bytes[at + index] === value)) return true;
    at = bytes.indexOf(first ?? 0, at + 1);
  }
  return false;
};

/**
 * Decides in this order: a binary STL by its exact size, then an ASCII STL
 * by `solid` and `facet`. Only a file that is neither is judged by the
 * signature of another format.
 */
const isSTL = (bytes: Uint8Array): boolean => {
  if (bytes.length < 15) return false;
  if (exactBinary(bytes)) return faceCount(bytes) > 0;
  if (asciiHeader(bytes) && hasFacet(bytes)) return true;
  if (foreign(bytes)) return false;
  // A `solid` with no facet is an empty ASCII STL, unless it is a binary
  // STL whose header starts with `solid` and whose triangles are cut off.
  if (asciiHeader(bytes)) return !overruns(bytes);
  return faceCount(bytes) > 0 && binaryLength(bytes) <= bytes.length;
};

const isASCII = (bytes: Uint8Array): boolean =>
  !exactBinary(bytes) && asciiHeader(bytes);

export const stlReader: MeshReader = {
  matches: isSTL,
  mismatch(bytes) {
    if (foreign(bytes) || bytes.length < HEADER_BYTES) return 'signature';
    if (faceCount(bytes) === 0) return 'stlEmpty';
    if (overruns(bytes)) return 'stlTruncated';
    return 'signature';
  },
  read(bytes) {
    if (isASCII(bytes)) {
      const text = new TextDecoder().decode(bytes);
      const pattern = /vertex/gu;
      let vertices = 0;
      while (pattern.exec(text)) {
        vertices += 1;
        if (vertices > 3 * MAX_PLATE_TRIANGLES)
          throw new ModelLimitError(
            'STL has more triangles than the plate holds',
            'triangles',
          );
      }
      // A `solid` with no facet in it.
      if (vertices === 0)
        throw new ModelReadError('stlEmpty', 'STL has no triangles');
    } else if (faceCount(bytes) > MAX_PLATE_TRIANGLES) {
      throw new ModelLimitError(
        'STL has more triangles than the plate holds',
        'triangles',
      );
    }
    const buffer =
      bytes.buffer instanceof ArrayBuffer &&
      bytes.byteOffset === 0 &&
      bytes.byteLength === bytes.buffer.byteLength
        ? bytes.buffer
        : Uint8Array.from(bytes).buffer;
    return {
      parts: [{ geometry: new STLLoader().parse(buffer) }],
      preservePlacement: PLACED_HEADER.every(
        (value, index) => bytes[index] === value,
      ),
    };
  },
};
