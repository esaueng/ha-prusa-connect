// The two ways a live view reaches this browser. Each opens one connection,
// says when a new frame arrives and when the connection ends, and is closed by
// the call it answers. When to open one again is `CameraLive`'s to decide.
import { readPictures } from './jpeg-stream';
import {
  type CamerasClient,
  openStream,
  watchCamera,
} from './services/cameras';

/** What a live view is drawn from: a video track, or one picture after another. */
export type LiveKind = 'video' | 'pictures';

export interface UpstreamEvents {
  /** The video a page plays. A stream of pictures has none. */
  onVideo(stream: MediaStream): void;
  /** A new frame. A stream of pictures hands it over. */
  onFrame(picture?: Blob): void;
  /** The connection is over, with what ended it when that is known. */
  onEnd(reason?: unknown): void;
}

export interface Upstream {
  readonly kind: LiveKind;
  open(events: UpstreamEvents): () => void;
}

/**
 * How long the browser may take to find its own addresses. On a network with
 * no ICE server it finds them in well under a second, and an offer sent
 * without some of them still connects on the others.
 */
const GATHER_MS = 2000;

/** How often the browser is asked how many frames it decoded. */
const COUNT_MS = 500;

/** How long a connection that dropped may take to come back by itself. */
const DROPPED_MS = 2000;

const gathered = (connection: RTCPeerConnection): Promise<void> =>
  new Promise((resolve) => {
    if (connection.iceGatheringState === 'complete') {
      resolve();

      return;
    }
    const timer = setTimeout(resolve, GATHER_MS);
    connection.addEventListener('icegatheringstatechange', () => {
      if (connection.iceGatheringState !== 'complete') return;
      clearTimeout(timer);
      resolve();
    });
  });

// The one count that says a picture was drawn, whatever the element that
// shows it is doing: a camera whose picture stands still still sends frames.
const framesDecoded = async (
  connection: RTCPeerConnection,
): Promise<number> => {
  let frames = 0;
  (await connection.getStats()).forEach((row: Record<string, unknown>) => {
    if (row.type === 'inbound-rtp' && typeof row.framesDecoded === 'number') {
      frames += row.framesDecoded;
    }
  });

  return frames;
};

/**
 * H.264 or H.265 over WebRTC, relayed by the server in the camera's own codec.
 * The negotiation is one request: the offer goes once every candidate of this
 * browser is in it, and the answer carries every candidate of the server.
 */
export const videoUpstream = (
  client: CamerasClient,
  camera: string,
): Upstream => ({
  kind: 'video',
  open: (events) => {
    const ending = new AbortController();
    const { signal } = ending;
    const connection = new RTCPeerConnection();
    let counter: ReturnType<typeof setInterval> | undefined;
    let dropped: ReturnType<typeof setTimeout> | undefined;
    let seen = 0;

    const close = (): void => {
      ending.abort();
      clearInterval(counter);
      clearTimeout(dropped);
      connection.close();
    };
    const end = (reason?: unknown): void => {
      if (signal.aborted) return;
      close();
      events.onEnd(reason);
    };

    connection.addTransceiver('video', { direction: 'recvonly' });
    connection.addEventListener('track', (event) => {
      events.onVideo(event.streams[0] ?? new MediaStream([event.track]));
    });
    connection.addEventListener('connectionstatechange', () => {
      const state = connection.connectionState;
      clearTimeout(dropped);
      if (state === 'failed' || state === 'closed') end();
      if (state === 'disconnected') dropped = setTimeout(end, DROPPED_MS);
    });

    const start = async (): Promise<void> => {
      await connection.setLocalDescription(await connection.createOffer());
      await gathered(connection);
      const offer = connection.localDescription?.sdp ?? '';
      const answer = await watchCamera(client, camera, offer, signal);
      if (signal.aborted) return;
      await connection.setRemoteDescription({ type: 'answer', sdp: answer });
      counter = setInterval(() => {
        framesDecoded(connection).then(
          (frames) => {
            if (signal.aborted || frames <= seen) return;
            seen = frames;
            events.onFrame();
          },
          () => undefined,
        );
      }, COUNT_MS);
    };
    start().catch(end);

    return close;
  },
});

/** MJPEG over HTTP: one long answer with a JPEG for each frame. */
export const pictureUpstream = (
  client: CamerasClient,
  camera: string,
): Upstream => ({
  kind: 'pictures',
  open: (events) => {
    const ending = new AbortController();
    const { signal } = ending;

    const start = async (): Promise<void> => {
      const { body } = await openStream(client, camera, signal);
      if (body === null) return;
      await readPictures(body, (picture) => {
        if (!signal.aborted) events.onFrame(picture);
      });
    };
    const end = (reason?: unknown): void => {
      if (signal.aborted) return;
      ending.abort();
      events.onEnd(reason);
    };
    start().then(() => {
      end();
    }, end);

    return () => {
      ending.abort();
    };
  },
});
