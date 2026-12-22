// The pictures in a multipart stream, the format an MJPEG live view arrives in.

const CR = 13;
const LF = 10;
const LENGTH = /^content-length:\s*(\d+)\s*$/im;

/** A part longer than this is not a picture, and the stream is not one either. */
const LONGEST_PART = 32 * 1024 * 1024;

const join = (left: Uint8Array, right: Uint8Array): Uint8Array => {
  const whole = new Uint8Array(left.length + right.length);
  whole.set(left);
  whole.set(right, left.length);

  return whole;
};

/** Where the blank line that ends a part's headers starts, or -1. */
const endOfHeaders = (bytes: Uint8Array): number => {
  for (let at = 0; at + 3 < bytes.length; at += 1) {
    if (
      bytes[at] === CR &&
      bytes[at + 1] === LF &&
      bytes[at + 2] === CR &&
      bytes[at + 3] === LF
    ) {
      return at;
    }
  }

  return -1;
};

/**
 * Calls `onPicture` with each picture until the stream ends. Every part names
 * its length, so a picture is known to be whole without looking into it. A
 * picture is dropped when a newer one is already here, so a slow page falls
 * behind by nothing.
 */
export const readPictures = async (
  body: ReadableStream<Uint8Array>,
  onPicture: (picture: Blob) => void,
): Promise<void> => {
  const reader = body.getReader();
  const decoder = new TextDecoder('latin1');
  // The parts of the picture under way. They are joined once it is whole, so
  // a large picture in small chunks is copied once.
  let head: Uint8Array = new Uint8Array();
  let chunks: Uint8Array[] = [];
  let missing = 0;

  const take = (chunk: Uint8Array): Blob | undefined => {
    let rest = chunk;
    let newest: Blob | undefined;
    for (;;) {
      if (missing > 0) {
        const part = rest.subarray(0, missing);
        chunks.push(part);
        missing -= part.length;
        if (missing > 0) return newest;
        newest = new Blob(chunks as BlobPart[], { type: 'image/jpeg' });
        chunks = [];
        rest = rest.subarray(part.length);
      }
      head = head.length === 0 ? rest : join(head, rest);
      const end = endOfHeaders(head);
      if (end === -1) return newest;
      const length = Number(
        LENGTH.exec(decoder.decode(head.subarray(0, end)))?.[1],
      );
      if (!(length > 0 && length <= LONGEST_PART)) {
        throw new Error('a part of the stream names no length');
      }
      missing = length;
      rest = head.subarray(end + 4);
      head = new Uint8Array();
    }
  };

  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) return;
      const newest = take(value);
      if (newest !== undefined) onPicture(newest);
    }
  } finally {
    reader.cancel().catch(() => undefined);
  }
};
