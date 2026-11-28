// The G-code reader, run in a Web Worker that `read-toolpath.ts` starts for
// each file. The page sends the file in the pieces the network delivers, and
// the worker answers each piece once it is read, so the page sends no more
// than a few pieces ahead. The first bytes say whether the file is text or
// binary G-code. The answer is the toolpath, whose arrays move to the page
// without a copy. The worker imports nothing the entry imports.
import { BgcodeReader, isBgcode } from './bgcode';
import { GcodeParser } from './gcode-parse';
import { buffersOf, type Toolpath } from './toolpath';

/** What the page sends: a piece of the file, or its end. */
export type ToolpathRequest =
  { type: 'chunk'; bytes: Uint8Array<ArrayBuffer> } | { type: 'end' };

/** What the worker answers. */
export type ToolpathReply =
  | { type: 'read'; bytes: number }
  | { type: 'done'; path: Toolpath }
  | { type: 'failed'; message: string };

const parser = new GcodeParser();
const text = new TextDecoder();
let binary: BgcodeReader | undefined;
let started = false;
let failed = false;
let queue: Promise<void> = Promise.resolve();

const reply = (message: ToolpathReply, transfer: ArrayBuffer[] = []): void => {
  self.postMessage(message, { transfer });
};

const read = async (request: ToolpathRequest): Promise<void> => {
  if (request.type === 'chunk') {
    const { bytes } = request;
    if (!started) {
      started = true;
      if (isBgcode(bytes))
        binary = new BgcodeReader({
          text: (gcode) => {
            parser.write(gcode);
          },
          meta: (key, value) => {
            parser.meta(key, value);
          },
        });
    }
    if (binary) await binary.push(bytes);
    else parser.write(text.decode(bytes, { stream: true }));
    reply({ type: 'read', bytes: bytes.byteLength });
    return;
  }
  if (binary) binary.end();
  else parser.write(text.decode());
  const path = parser.end();
  reply({ type: 'done', path }, buffersOf(path));
};

self.addEventListener('message', (event: MessageEvent<ToolpathRequest>) => {
  queue = queue.then(async () => {
    if (failed) return;
    try {
      await read(event.data);
    } catch (error) {
      failed = true;
      reply({
        type: 'failed',
        message: error instanceof Error ? error.message : String(error),
      });
    }
  });
});
