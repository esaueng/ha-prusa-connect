// The G-code reader, run in a Web Worker that `read-toolpath.ts` starts for
// each file. The page sends the file in the pieces the network delivers, and
// the worker answers each piece once it is read, so the page sends no more
// than a few pieces ahead. The first bytes say whether the file is text or
// binary G-code. The answer is the toolpath, whose arrays move to the page
// without a copy. The worker imports nothing the entry imports.
import { BgcodeReader, isBgcode, MAGIC } from './bgcode';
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
/** The first bytes, held until there are enough to tell text from binary. */
let head: Uint8Array | undefined = new Uint8Array();
let failed = false;
let queue: Promise<void> = Promise.resolve();

const reply = (message: ToolpathReply, transfer: ArrayBuffer[] = []): void => {
  self.postMessage(message, { transfer });
};

/** Hands bytes on to the reader the file's first bytes chose. */
const feed = async (bytes: Uint8Array): Promise<void> => {
  if (binary) await binary.push(bytes);
  else parser.write(text.decode(bytes, { stream: true }));
};

/**
 * Chooses text or binary once the file's first bytes are here, which may
 * take several pieces, then feeds what was held.
 */
const start = async (held: Uint8Array): Promise<void> => {
  head = undefined;
  if (isBgcode(held))
    binary = new BgcodeReader({
      text: (gcode) => {
        parser.write(gcode);
      },
      meta: (key, value) => {
        parser.meta(key, value);
      },
    });
  await feed(held);
};

const read = async (request: ToolpathRequest): Promise<void> => {
  if (request.type === 'chunk') {
    const { bytes } = request;
    if (head) {
      const held = new Uint8Array(head.length + bytes.length);
      held.set(head);
      held.set(bytes, head.length);
      if (held.length >= MAGIC.length) await start(held);
      else head = held;
    } else {
      await feed(bytes);
    }
    reply({ type: 'read', bytes: bytes.byteLength });
    return;
  }
  // A file shorter than the signature is text.
  if (head) await start(head);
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
