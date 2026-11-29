// A 3MF and a STEP file are read whole as text or by a mesher, so they keep
// a smaller bound than an STL, whose triangles are read straight from its
// bytes. The plate holds as many triangles as an STL may bring.
export const MAX_MODEL_BYTES = 20 * 1024 * 1024;
export const MAX_TRIANGLES = 300_000;
/** The largest STL, which a binary STL of the plate's limit fits in. */
export const MAX_STL_BYTES = 128 * 1024 * 1024;
/** The most triangles the plate holds, and an STL may bring. */
export const MAX_PLATE_TRIANGLES = 2_500_000;

/** The largest file of a name's format. */
export const maxBytesOf = (name: string): number =>
  /\.stl$/iu.test(name) ? MAX_STL_BYTES : MAX_MODEL_BYTES;

/** The most triangles one file of a name's format may bring. */
export const maxTrianglesOf = (name: string): number =>
  /\.stl$/iu.test(name) ? MAX_PLATE_TRIANGLES : MAX_TRIANGLES;
export const MAX_COORDINATE_MM = 1_000_000;
export const PLACED_HEADER = new TextEncoder().encode('Prusa Connect Prepare');

/** Which import limit a file crossed, when one limit alone explains it. */
export const MODEL_LIMITS = ['fileSize', 'triangles', 'expanded'] as const;
export type ModelLimit = (typeof MODEL_LIMITS)[number];

export class ModelLimitError extends Error {
  readonly limit: ModelLimit | undefined;

  constructor(message: string, limit?: ModelLimit) {
    super(message);
    this.limit = limit;
  }
}

/**
 * Why a file could not be read, when the reader can tell. Each reason has a
 * text of its own on the page.
 */
export const MODEL_READ_REASONS = [
  // The extension is not one Prepare reads.
  'unsupported',
  // The bytes are not the format the extension names.
  'signature',
  // An STL that holds no triangles.
  'stlEmpty',
  // A binary STL shorter than its triangle count says.
  'stlTruncated',
  // A 3MF that is not a readable ZIP archive.
  'damaged',
  // A ZIP archive with no 3D model part in it.
  'noModel',
  // A 3MF whose build holds only modifiers, supports or other volumes.
  'noPrintable',
] as const;
export type ModelReadReason = (typeof MODEL_READ_REASONS)[number];

export class ModelReadError extends Error {
  readonly reason: ModelReadReason;
  /** The format the file's extension names, such as `STL`, when known. */
  readonly format: string | undefined;

  constructor(reason: ModelReadReason, message: string, format?: string) {
    super(message);
    this.name = 'ModelReadError';
    this.reason = reason;
    this.format = format;
  }
}
