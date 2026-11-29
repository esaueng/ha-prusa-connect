// Streams a G-code file into the reader worker and answers its toolpath. The
// page reads the file from the network piece by piece and sends each piece to
// the worker without a copy. It keeps at most a few pieces waiting there, so
// a slow parse slows the download instead of filling the memory. A signal
// stops both at once: the download is cancelled and the worker is stopped,
// which gives its memory back.
import type { Toolpath } from './toolpath';
import type { ToolpathReply, ToolpathRequest } from './gcode-worker';

/** How many pieces may wait in the worker before the page stops reading. */
const AHEAD = 4;

/** The file to read: its bytes as they arrive, and its size when known. */
export interface ToolpathSource {
  readonly body: ReadableStream<Uint8Array>;
  readonly size: number | undefined;
}

/** The read was stopped through its signal. */
export class ToolpathAbortedError extends Error {
  constructor() {
    super('The G-code read was stopped');
    this.name = 'ToolpathAbortedError';
  }
}

/** The worker could not read the file. */
export class ToolpathError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ToolpathError';
  }
}

/** A piece the worker may take: a view of a buffer of its own. */
const owned = (chunk: Uint8Array): Uint8Array<ArrayBuffer> =>
  chunk.byteOffset === 0 &&
  chunk.byteLength === chunk.buffer.byteLength &&
  chunk.buffer instanceof ArrayBuffer
    ? new Uint8Array(chunk.buffer)
    : chunk.slice();

export interface ReadOptions {
  readonly signal: AbortSignal;
  /** Called with the bytes read so far, after every piece. */
  readonly progress?: (bytes: number) => void;
}

export const readToolpath = async (
  source: ToolpathSource,
  { signal, progress }: ReadOptions,
): Promise<Toolpath> => {
  // A function, so each wait reads the signal anew.
  const stopped = (): boolean => signal.aborted;
  if (stopped()) throw new ToolpathAbortedError();
  const worker = new Worker(new URL('./gcode-worker.ts', import.meta.url), {
    type: 'module',
  });
  const reader = source.body.getReader();
  /** The read has ended, by an answer, a failure or the signal. */
  let ended = false;
  const over = (): boolean => ended;
  let waiting = 0;
  let read = 0;
  let wake: (() => void) | undefined;
  let settle: ((path: Toolpath) => void) | undefined;
  let fail: ((error: Error) => void) | undefined;
  const answer = new Promise<Toolpath>((resolve, reject) => {
    settle = resolve;
    fail = reject;
  });
  // The loop below waits on `answer` only at the end, so a failure before
  // then must not count as unhandled.
  answer.catch(() => undefined);

  const stop = (error: Error): void => {
    ended = true;
    worker.terminate();
    void reader.cancel().catch(() => undefined);
    fail?.(error);
    wake?.();
  };
  const aborted = (): void => {
    stop(new ToolpathAbortedError());
  };
  signal.addEventListener('abort', aborted, { once: true });

  worker.addEventListener('message', (event: MessageEvent<ToolpathReply>) => {
    const message = event.data;
    if (message.type === 'read') {
      waiting -= 1;
      read += message.bytes;
      progress?.(read);
      wake?.();
    } else if (message.type === 'done') {
      ended = true;
      settle?.(message.path);
    } else {
      stop(new ToolpathError(message.message));
    }
  });
  worker.addEventListener('error', (event) => {
    event.preventDefault();
    stop(new ToolpathError(event.message || 'The G-code reader stopped'));
  });

  const send = (request: ToolpathRequest, transfer: ArrayBuffer[]): void => {
    worker.postMessage(request, { transfer });
  };

  let failure: unknown;
  try {
    for (;;) {
      while (waiting >= AHEAD && !over())
        await new Promise<void>((resolve) => {
          wake = resolve;
        });
      if (over()) break;
      const { value, done } = await reader.read();
      if (done || over()) break;
      const bytes = owned(value);
      waiting += 1;
      send({ type: 'chunk', bytes }, [bytes.buffer]);
    }
    if (!over()) send({ type: 'end' }, []);
  } catch (error) {
    failure = error;
  }
  try {
    if (stopped()) throw new ToolpathAbortedError();
    if (failure !== undefined) {
      stop(
        failure instanceof Error
          ? failure
          : new ToolpathError('The G-code could not be read'),
      );
    }
    return await answer;
  } finally {
    signal.removeEventListener('abort', aborted);
    worker.terminate();
    reader.releaseLock();
  }
};
