// The cameras a printer declares, their still pictures and their live views. A
// service names the SDK operation and its parameters and keeps no state
// (svelte-data.md).
//
// A picture is read through the SDK rather than by an `<img>`, because the
// answer says what an element cannot: when the camera took the picture, and
// whether a camera with none has sent nothing or does not answer.
import type { PrusaConnect, Operation, OperationRequest } from '@prusa/connect';

/** The cameras this caller may see, as `list-cameras` answers. */
export type CameraPage = Awaited<ReturnType<PrusaConnect['listCameras']>>;

/** One camera: its name, its device, and whether it is serving. */
export type Camera = NonNullable<CameraPage['items']>[number];

/**
 * What builds a URL from an operation. `PrusaConnect.transport` satisfies it,
 * and naming the one method is what lets a test pass a small object.
 */
export interface UrlBuilder {
  urlOf(operation: Operation, request: OperationRequest): string;
}

/**
 * What sends an operation whose answer is not JSON. `PrusaConnect.transport`
 * satisfies it.
 */
export interface RawCaller {
  call(
    operation: Operation,
    request: OperationRequest,
    signal?: AbortSignal,
  ): Promise<Response>;
}

/** What the cameras store needs of the SDK, and no more. */
export type CamerasClient = Pick<
  PrusaConnect,
  'listCameras' | 'watchCamera'
> & {
  readonly transport: UrlBuilder & RawCaller;
};

/** One still picture as the server answered it. */
export interface StillAnswer {
  readonly blob: Blob;
  /** When the camera took it, in milliseconds of this browser's clock. */
  readonly taken: number;
  /** What the server calls the picture's time. The same twice is one picture. */
  readonly stamp: string;
}

// `get-camera-snapshot`, `stream-camera` and `put-camera-snapshot`, as the operation table declares
// them. They are written out here because this package imports the SDK for
// its types alone, and the table is a value.
const SNAPSHOT: Operation = {
  id: 'get-camera-snapshot',
  method: 'GET',
  path: '/api/v1/cameras/{camera}/snapshot',
  response: 'raw',
  anonymous: false,
};

const STREAM: Operation = {
  id: 'stream-camera',
  method: 'GET',
  path: '/api/v1/cameras/{camera}/stream',
  response: 'raw',
  anonymous: false,
};

const PUSH: Operation = {
  id: 'put-camera-snapshot',
  method: 'PUT',
  path: '/api/v1/cameras/{camera}/snapshot',
  body: 'image/jpeg',
  response: 'none',
  anonymous: false,
};

/** Every camera, or the ones one printer declares. */
export const readCameras = (
  client: CamerasClient,
  deviceId?: string,
): Promise<CameraPage> =>
  client.listCameras(
    deviceId === undefined ? {} : { query: { device: deviceId } },
  );

const NO_CONTENT = 204;

const dateOf = (response: Response, header: string): number =>
  Date.parse(response.headers.get(header) ?? '');

/**
 * When the camera took the picture an answer carries. Both dates are the
 * server's, so how far they are apart holds however wrong this browser's clock
 * is. An answer without them counts as taken now.
 */
const takenAt = (response: Response): number => {
  const age = dateOf(response, 'Date') - dateOf(response, 'Last-Modified');

  return Date.now() - (Number.isFinite(age) ? Math.max(0, age) : 0);
};

/**
 * One still picture, or undefined for a camera that has sent none. `at` goes
 * onto the query, so no cache on the way answers with an older one.
 */
export const readPicture = async (
  client: CamerasClient,
  camera: string,
  at: number,
  signal?: AbortSignal,
): Promise<StillAnswer | undefined> => {
  const response = await client.transport.call(
    SNAPSHOT,
    { path: { camera }, query: { tick: at } },
    signal,
  );
  if (response.status === NO_CONTENT) return undefined;
  const taken = takenAt(response);
  const blob = await response.blob();
  if (blob.size === 0) return undefined;

  return { blob, taken, stamp: response.headers.get('Last-Modified') ?? '' };
};

/**
 * The address of one still frame. `tick` goes onto the query so that a new
 * value gives the browser a new URL, which is what makes it load a new frame
 * instead of the one in its cache.
 */
export const snapshotUrl = (
  client: CamerasClient,
  camera: string,
  tick: number,
): string =>
  client.transport.urlOf(SNAPSHOT, { path: { camera }, query: { tick } });

/** The address a push camera sends its JPEG to, with a PUT and a credential. */
export const pushUrl = (client: CamerasClient, camera: string): string =>
  client.transport.urlOf(PUSH, { path: { camera } });

/**
 * Answers a browser's SDP offer for one camera's H.264 or H.265 live view,
 * which the server relays over WebRTC. The answer already carries every candidate.
 */
export const watchCamera = (
  client: CamerasClient,
  camera: string,
  offer: string,
  signal?: AbortSignal,
): Promise<string> =>
  client.watchCamera({ path: { camera }, body: offer }, signal);

/** The address of the live view. The browser reads it as a multipart stream. */
export const streamUrl = (client: CamerasClient, camera: string): string =>
  client.transport.urlOf(STREAM, { path: { camera } });

/** Opens one camera's MJPEG live view, whose body is a multipart stream. */
export const openStream = (
  client: CamerasClient,
  camera: string,
  signal?: AbortSignal,
): Promise<Response> =>
  client.transport.call(STREAM, { path: { camera } }, signal);

// How long a camera says it waits between two frames.
//
// `min_interval_ms` on the published `Camera` schema is the answer, and it is
// milliseconds. A camera that declares no cadence carries no member.
//
// `min_interval` is the driver settings key the core reads that number from,
// and a row is still checked for it. An older core, and a module that answers
// this listing with its own rows, both send the settings spelling, so the
// untyped read is the fallback rather than the first thing tried.
const MIN_INTERVAL = 'min_interval';

const UNIT_MS: Readonly<Record<string, number>> = {
  ms: 1,
  s: 1000,
  m: 60_000,
  h: 3_600_000,
};

// The spelling Go writes a duration in: a number and a unit, repeated. `200ms`
// and `1h30m` are both this shape.
const DURATION_PART = /(\d+(?:\.\d+)?)(ms|s|m|h)/g;

const memberOf = (camera: Camera, name: string): unknown =>
  (camera as unknown as Record<string, unknown>)[name];

/** A wait is only a wait when it is a positive, finite number of milliseconds. */
const waitOf = (value: number): number | undefined =>
  Number.isFinite(value) && value > 0 ? value : undefined;

/**
 * The wait one camera declares, in milliseconds, or undefined when it declares
 * none. `min_interval_ms` answers it, and a row carrying the settings key
 * instead is read too: a number as milliseconds, a string as a Go duration.
 *
 * ```ts
 * declaredIntervalMs({ ...camera, min_interval_ms: 200 }); // 200
 * ```
 */
export const declaredIntervalMs = (camera: Camera): number | undefined => {
  const published = camera.min_interval_ms;
  if (typeof published === 'number') return waitOf(published);

  const given = memberOf(camera, MIN_INTERVAL);

  if (typeof given === 'number') return waitOf(given);
  if (typeof given !== 'string') return undefined;

  let total = 0;
  for (const part of given.matchAll(DURATION_PART)) {
    const value = Number(part[1]);
    const unit = UNIT_MS[part[2] ?? ''];
    if (!Number.isFinite(value) || unit === undefined) return undefined;
    total += value * unit;
  }

  return total > 0 ? total : undefined;
};
