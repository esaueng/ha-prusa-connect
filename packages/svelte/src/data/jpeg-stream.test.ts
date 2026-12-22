import { describe, expect, it } from 'vitest';

import { readPictures } from './jpeg-stream';

const bytes = (text: string): Uint8Array<ArrayBuffer> =>
  new TextEncoder().encode(text);

const part = (picture: string): string =>
  `--frame\r\nContent-Type: image/jpeg\r\nContent-Length: ${String(picture.length)}\r\n\r\n${picture}\r\n`;

const bodyOf = (chunks: readonly string[]): ReadableStream<Uint8Array> =>
  new ReadableStream({
    start: (controller) => {
      for (const chunk of chunks) controller.enqueue(bytes(chunk));
      controller.close();
    },
  });

const read = async (chunks: readonly string[]): Promise<string[]> => {
  const pictures: Blob[] = [];
  await readPictures(bodyOf(chunks), (picture) => pictures.push(picture));

  return Promise.all(pictures.map((picture) => picture.text()));
};

/** The same stream cut into chunks of `size` bytes. */
const cut = (whole: string, size: number): string[] =>
  Array.from({ length: Math.ceil(whole.length / size) }, (_, at) =>
    whole.slice(at * size, (at + 1) * size),
  );

describe('readPictures', () => {
  it.each([1, 7, 40, 90])(
    'reads each picture whole from chunks of %i bytes',
    async (size) => {
      const pictures = ['first', 'a picture\r\n\r\nwith a blank line', 'third'];

      const seen = await read(cut(pictures.map(part).join(''), size));

      // A chunk that ends two pictures gives the newer one.
      expect(pictures).toEqual(expect.arrayContaining(seen));
      expect(seen.at(-1)).toBe('third');
      if (size < 40) expect(seen).toEqual(pictures);
    },
  );

  it('skips a picture that a newer one arrived with', async () => {
    expect(await read([part('old') + part('new')])).toEqual(['new']);
  });

  it('leaves a picture cut short', async () => {
    expect(await read([part('whole'), part('cut').slice(0, -4)])).toEqual([
      'whole',
    ]);
  });

  it('refuses a stream whose parts name no length', async () => {
    await expect(
      read(['--frame\r\nContent-Type: image/jpeg\r\n\r\npicture']),
    ).rejects.toThrow('names no length');
  });
});
