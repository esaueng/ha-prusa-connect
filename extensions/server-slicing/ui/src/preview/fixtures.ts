// The sliced files under testdata/, for the preview's tests and stories.
// testdata/README.md says how each was made.
import { BgcodeReader } from './bgcode';
import { GcodeParser } from './gcode-parse';
import type { ToolpathSource } from './read-toolpath';
import type { Toolpath } from './toolpath';

export type FixtureName =
  | 'cube.gcode'
  | 'cube.bgcode'
  | 'cube-absolute-e.gcode'
  | 'tee-supports.bgcode'
  | 'plate-objects.bgcode'
  | 'plate-paint.bgcode'
  | 'hand-written.gcode';

export const fixtureBytes = async (
  name: FixtureName,
): Promise<Uint8Array<ArrayBuffer>> => {
  const url = new URL(`./testdata/${name}`, import.meta.url);
  // eslint-disable-next-line no-restricted-globals -- The fixture is a bundled asset and calls no core API.
  const response = await fetch(url);
  if (!response.ok) throw new Error(`Could not load fixture ${name}`);
  return new Uint8Array(await response.arrayBuffer());
};

/** A fixture as the network would deliver it, in pieces of `piece` bytes. */
export const fixtureSource = async (
  name: FixtureName,
  piece = 4096,
): Promise<ToolpathSource> => {
  const bytes = await fixtureBytes(name);
  let at = 0;
  return {
    size: bytes.byteLength,
    body: new ReadableStream<Uint8Array>({
      pull(controller) {
        if (at >= bytes.byteLength) {
          controller.close();
          return;
        }
        controller.enqueue(bytes.slice(at, at + piece));
        at += piece;
      },
    }),
  };
};

/** Parses a fixture on this thread, in pieces, the way the worker does. */
export const parseFixture = async (
  name: FixtureName,
  piece = 4096,
): Promise<Toolpath> => {
  const bytes = await fixtureBytes(name);
  const parser = new GcodeParser();
  if (name.endsWith('.bgcode')) {
    const reader = new BgcodeReader({
      text: (gcode) => {
        parser.write(gcode);
      },
      meta: (key, value) => {
        parser.meta(key, value);
      },
    });
    for (let at = 0; at < bytes.byteLength; at += piece)
      await reader.push(bytes.subarray(at, at + piece));
    reader.end();
  } else {
    const text = new TextDecoder();
    for (let at = 0; at < bytes.byteLength; at += piece)
      parser.write(
        text.decode(bytes.subarray(at, at + piece), { stream: true }),
      );
    parser.write(text.decode());
  }
  return parser.end();
};
