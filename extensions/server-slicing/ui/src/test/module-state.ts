// The core's module-state routes, for tests: one person's records held in
// memory behind a fetch, which a real SDK client calls. Every key is checked
// the way the server checks it, so a key the core would refuse is refused here
// too, with the same 422.

import { PrusaConnect } from '@prusa/connect';
import { ModuleStore } from '@prusa/connect-ui/slots';

import { ModuleRecords } from '../remembered.svelte';

/** The namespace the host gives this module. */
export const NAMESPACE = 'com.github.aux.prusa3d.server-slicing';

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
  /** Answers every write with this status instead, when set. */
  failWrites: number | undefined;
  readonly #flights = new Set<Promise<Response>>();

  /** Resolves once every request sent so far has been answered. */
  async settled(): Promise<void> {
    while (this.#flights.size > 0) await Promise.allSettled([...this.#flights]);
  }

  readonly fetch = (
    input: RequestInfo | URL,
    init?: RequestInit,
  ): Promise<Response> => {
    const flight = Promise.resolve().then(() => this.#answer(input, init));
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
    const store = new ModuleStore(NAMESPACE, {
      client: this.client(),
      storage: null,
    });
    await store.ready();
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

    if (method !== 'GET' && this.failWrites !== undefined) {
      this.refused.push(
        `${method} ${key}: answered ${String(this.failWrites)}`,
      );
      return problem(
        this.failWrites,
        'core.internal/UNEXPECTED',
        'Internal Server Error',
        'the record could not be written',
      );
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
