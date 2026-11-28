import { STLLoader } from 'three/addons/loaders/STLLoader.js';

import {
  MAX_TRIANGLES,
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

const isASCII = (bytes: Uint8Array): boolean =>
  binaryLength(bytes) !== bytes.length && asciiHeader(bytes);

export const stlReader: MeshReader = {
  matches: (bytes) =>
    bytes.length >= 15 &&
    !foreign(bytes) &&
    (asciiHeader(bytes) ||
      (faceCount(bytes) > 0 && binaryLength(bytes) <= bytes.length)),
  mismatch(bytes) {
    if (foreign(bytes) || bytes.length < HEADER_BYTES) return 'signature';
    if (faceCount(bytes) === 0) return 'stlEmpty';
    // The header counts more triangles than the file holds.
    return 'stlTruncated';
  },
  read(bytes) {
    if (isASCII(bytes)) {
      const text = new TextDecoder().decode(bytes);
      const pattern = /vertex/gu;
      let vertices = 0;
      while (pattern.exec(text)) {
        vertices += 1;
        if (vertices > 3 * MAX_TRIANGLES)
          throw new ModelLimitError(
            'STL has more than 300,000 triangles',
            'triangles',
          );
      }
      // A `solid` with no facet in it.
      if (vertices === 0)
        throw new ModelReadError('stlEmpty', 'STL has no triangles');
    } else if (faceCount(bytes) > MAX_TRIANGLES) {
      throw new ModelLimitError(
        'STL has more than 300,000 triangles',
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
