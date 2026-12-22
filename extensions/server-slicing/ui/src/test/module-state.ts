// The core's module-state routes, for tests: one person's records held in
// memory behind a fetch, which a real SDK client calls. Every key is checked
// the way the server checks it, so a key the core would refuse is refused here
// too, with the same 422.

import { PrusaConnect } from '@prusa/connect';
import { ModuleStore } from '@prusa/connect-ui/slots';

import { ModuleRecords } from '../remembered.svelte';

/** The namespace the host gives this module. */
export const NAMESPACE = 'com.github.aux.prusa3d.server-slicing';

/** `defaultMaxStateValueBytes` in internal/transport/http/httpapi/modulestate.go. */
const MAX_VALUE_BYTES = 4096;

/** `maxStateKeyLength` in internal/transport/http/httpapi/modulestate.go. */
const MAX_KEY = 63;

/**
 * Why the server refuses a key, or undefined when it takes it: `validStateKey`
 * in internal/transport/http/httpapi/modulestate.go, rule for rule. Go counts
 * bytes, so the key is read as UTF-8.
 */
export const serverRefusal = (key: string): string | undefined => {
  const bytes = new TextEncoder().encode(key);
  if (bytes.length === 0) return 'the key is empty';
  if (bytes.length > MAX_KEY)
    return `the key is ${String(bytes.length)} characters and one label holds ${String(MAX_KEY)}`;
  for (const [index, byte] of bytes.entries()) {
    const char = String.fromCharCode(byte);
    if ((char >= 'a' && char <= 'z') || (char >= '0' && char <= '9')) continue;
    if (char === '-' && index > 0 && index < bytes.length - 1) continue;
    return `the key carries ${JSON.stringify(char)}, which one label does not hold`;
  }
  return undefined;
};

const json = (status: number, body: unknown, type = 'application/json') =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': type },
  });

const problem = (status: number, code: string, title: string, detail: string) =>
  json(
    status,
    { status, code, title, detail, retryable: false },
    'application/problem+json',
  );

const STATE_PATH = /^\/api\/v1\/modules\/([^/]+)\/state(?:\/([^/]*))?$/u;

/** The module-state routes of one core, for one person. */
export class StateBackend {
  /** The records the core holds, by key, each value as the JSON it was sent. */
  readonly records = new Map<string, unknown>();
  /** Every request the core refused, as `<method> <key>: <reason>`. */
  readonly refused: string[] = [];
  /** Every write that reached the core, in the order it arrived, as `<key>=<value>`. */
  readonly writes: string[] = [];
  /** Answers a write with this status instead, when it gives one. */
  refuse: ((key: string, value: unknown) => number | undefined) | undefined;
  /** How many of the next reads fail, as a core that is briefly down answers. */
  failReads = 0;
  readonly #flights = new Set<Promise<Response>>();
  #reads: Promise<void> | undefined;
  #holdingWrites = false;
  readonly #heldWrites: (() => void)[] = [];

  /** Keeps every read waiting until the function returned is called. */
  holdReads(): () => void {
    let release = (): void => undefined;
    this.#reads = new Promise((resolve) => {
      release = () => {
        this.#reads = undefined;
        resolve();
      };
    });
    return release;
  }

  /**
   * Keeps every write waiting until it is let through. The core does each
   * write when it is let through, so the order they are let through in is the
   * order the core applies them.
   */
  holdWrites(): void {
    this.#holdingWrites = true;
  }

  /** How many writes are waiting to be let through. */
  get heldWrites(): number {
    return this.#heldWrites.length;
  }

  /** Lets the newest waiting write through. */
  releaseNewest(): void {
    this.#heldWrites.pop()?.();
  }

  /** Resolves once every request sent so far has been answered. */
  async settled(): Promise<void> {
    while (this.#flights.size > 0) await Promise.allSettled([...this.#flights]);
  }

  readonly fetch = (
    input: RequestInfo | URL,
    init?: RequestInit,
  ): Promise<Response> => {
    const method = (init?.method ?? 'GET').toUpperCase();
    const flight = (async () => {
      if (method === 'GET') {
        await this.#reads;
        if (this.failReads > 0) {
          this.failReads -= 1;
          return problem(
            503,
            'core.internal/UNAVAILABLE',
            'Service Unavailable',
            'the records could not be read',
          );
        }
      } else if (this.#holdingWrites)
        await new Promise<void>((resolve) => {
          this.#heldWrites.push(resolve);
        });
      return this.#answer(input, init);
    })();
    this.#flights.add(flight);
    void flight.finally(() => this.#flights.delete(flight));
    return flight;
  };

  /** An SDK client that reaches this core. */
  client(): PrusaConnect {
    return new PrusaConnect({
      auth: { kind: 'session' },
      fetch: this.fetch,
      retries: 0,
    });
  }

  /**
   * The store a page opened now is handed: the library's own, reading this
   * core through the SDK. It resolves once the first read has answered.
   */
  async open(): Promise<{ store: ModuleStore; remembered: ModuleRecords }> {
    const opened = this.connect();
    await opened.store.ready();
    return opened;
  }

  /** The same store, handed over before its first read has answered. */
  connect(): { store: ModuleStore; remembered: ModuleRecords } {
    const store = new ModuleStore(NAMESPACE, {
      client: this.client(),
      storage: null,
    });
    return { store, remembered: new ModuleRecords(store) };
  }

  #answer(input: RequestInfo | URL, init?: RequestInit): Response {
    const url = new URL(
      input instanceof Request ? input.url : input.toString(),
      'http://core.test',
    );
    const method = (init?.method ?? 'GET').toUpperCase();
    const route = STATE_PATH.exec(url.pathname);
    if (!route || decodeURIComponent(route[1] ?? '') !== NAMESPACE)
      return problem(
        404,
        'core.routing/ROUTE_NOT_FOUND',
        'Not Found',
        url.pathname,
      );

    if (route[2] === undefined) {
      if (method !== 'GET')
        return problem(
          405,
          'core.routing/METHOD_NOT_ALLOWED',
          'Method Not Allowed',
          method,
        );
      return json(200, { items: [...this.records.keys()].sort() });
    }

    const key = decodeURIComponent(route[2]);
    const refusal = serverRefusal(key);
    if (refusal !== undefined) {
      this.refused.push(`${method} ${key}: ${refusal}`);
      return problem(
        422,
        'core.validation/REQUEST_INVALID',
        'Unprocessable Entity',
        refusal,
      );
    }

    if (method !== 'GET') {
      const text = typeof init?.body === 'string' ? init.body : '{}';
      const value =
        method === 'PUT'
          ? (JSON.parse(text) as { value: unknown }).value
          : undefined;
      this.writes.push(`${key}=${String(value)}`);
      const status = this.refuse?.(key, value);
      if (status !== undefined) {
        this.refused.push(`${method} ${key}: answered ${String(status)}`);
        return problem(
          status,
          'core.internal/UNEXPECTED',
          'Internal Server Error',
          'the record could not be written',
        );
      }
    }

    switch (method) {
      case 'GET': {
        if (!this.records.has(key))
          return problem(404, 'core.routing/ROUTE_NOT_FOUND', 'Not Found', key);
        return json(200, { key, value: this.records.get(key) });
      }
      case 'PUT': {
        // The SDK sends the body as JSON text.
        const text = typeof init?.body === 'string' ? init.body : '{}';
        const body = JSON.parse(text) as { value: unknown };
        // `defaultMaxStateValueBytes` in modulestate.go, which counts the
        // value as the JSON it was sent.
        const size = new TextEncoder().encode(
          JSON.stringify(body.value),
        ).length;
        if (size > MAX_VALUE_BYTES) {
          this.refused.push(`PUT ${key}: the value is ${String(size)} bytes`);
          return problem(
            413,
            'core.validation/STATE_VALUE_TOO_LARGE',
            'Value too large',
            key,
          );
        }
        this.records.set(key, body.value);
        return json(200, { key, value: body.value });
      }
      case 'DELETE': {
        this.records.delete(key);
        return new Response(null, { status: 204 });
      }
    }
    return problem(
      405,
      'core.routing/METHOD_NOT_ALLOWED',
      'Method Not Allowed',
      method,
    );
  }
}

/**
 * A store that keeps records for one test and no longer: the library's own,
 * with no core behind it, so it refuses a key the core would refuse.
 */
export const memory = (): ModuleRecords =>
  new ModuleRecords(new ModuleStore(NAMESPACE, { storage: null }));

/** Such records of a person who left the object list open. */
export const listing = (): ModuleRecords => {
  const records = memory();
  records.write('plate.objects', 'open');
  return records;
};
