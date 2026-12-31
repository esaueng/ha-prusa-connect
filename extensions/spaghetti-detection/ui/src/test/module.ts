// The module under test: what its routes answer, and the module set up on a
// host that answers it.
import type { Device, ReadonlyFleet } from '@prusa/connect-ui/domain';

import type { Alert, Detector, Printer, Reading } from '../api';
import setup from '../index';
import { stubHost, type Answer, type Stub, type StubOptions } from './host';

const MODULE = '/api/v1/modules/com.github.aux.esaueng.spaghetti-detection';

export const PRINTER = 'mk4';

/** Where each route is. */
export const ROUTES = {
  detector: `${MODULE}/detector`,
  download: `${MODULE}/detector/download`,
  alerts: `${MODULE}/alerts`,
  printer: `${MODULE}/printers/${PRINTER}`,
  dismiss: `${MODULE}/printers/${PRINTER}/alerts/a1/dismiss`,
  grants: `/api/v1/grants/device/${PRINTER}`,
} as const;

export const ok = (body: unknown, status = 200): Answer => ({ status, body });

/** A refusal as the server sends it. */
export const refusal = (status: number, code: string): Answer => ({
  status,
  contentType: 'application/problem+json',
  body: { type: 'about:blank', title: 'Refused', status, code, detail: 'why' },
});

export const detector = (extra: Partial<Detector> = {}): Detector => ({
  phase: 'missing',
  done: 0,
  total: 51_518_279,
  name: 'PrintGuard Standard',
  version: '3.2.0',
  author: 'Oliver Bravery',
  license: 'AGPL-3.0-only',
  home: 'https://example.test/project',
  terms: 'https://example.test/license',
  ...extra,
});

/** A moment some seconds ago. */
export const ago = (seconds: number): string =>
  new Date(Date.now() - seconds * 1000).toISOString();

export const reading = (score: number, seconds: number): Reading => ({
  id: `${String(seconds)}-cam`,
  camera: 'cam',
  taken: ago(seconds),
  score,
  picture: true,
});

export const alert = (extra: Partial<Alert> = {}): Alert => ({
  id: 'a1',
  printer: PRINTER,
  job: 'job-1',
  job_name: 'benchy.bgcode',
  raised: ago(30),
  score: 0.97,
  pictures: [
    { camera: 'cam', taken: ago(90), score: 0.4 },
    { camera: 'cam', taken: ago(60), score: 0.91 },
    { camera: 'cam', taken: ago(30), score: 0.97 },
  ],
  ...extra,
});

export const printer = (extra: Partial<Printer> = {}): Printer => ({
  enabled: true,
  sensitivity: 'normal',
  threshold: 0.85,
  may_change: true,
  pauses: false,
  detector: 'ready',
  job: 'job-1',
  job_name: 'benchy.bgcode',
  readings: [reading(0.02, 90), reading(0.05, 60), reading(0.11, 30)],
  pictured: ago(30),
  alerts: [],
  ...extra,
});

/** A fleet of the one printer. */
export const fleetOf = (
  state: string,
  actions: readonly string[] = ['observe', 'operate', 'administer'],
): ReadonlyFleet => {
  const device = {
    id: PRINTER,
    name: 'MK4',
    state: { '/state': state },
    actions: [...actions],
  } as unknown as Device;

  return {
    devices: [device],
    loading: false,
    loaded: true,
    error: undefined,
    device: (id) => (id === PRINTER ? device : undefined),
  };
};

/** The module, set up on a host whose routes answer from `routed`. */
export const moduleOn = (
  routed: Readonly<Record<string, readonly Answer[]>>,
  options: StubOptions = {},
): Stub => {
  const stub = stubHost([ok({})], {
    fleet: fleetOf('PRINTING'),
    ...options,
    routed,
  });
  void setup(stub.host);

  return stub;
};
