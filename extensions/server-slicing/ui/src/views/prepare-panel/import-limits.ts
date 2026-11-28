export const MAX_MODEL_BYTES = 20 * 1024 * 1024;
export const MAX_TRIANGLES = 300_000;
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
