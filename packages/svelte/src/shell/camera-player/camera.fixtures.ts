// Cameras in every state a player draws, for stories and tests. Nothing here
// opens a connection: a picture is drawn in the page, and a live view is a
// value that stands still unless a test moves it.
import type {
  Camera,
  LiveSource,
  StillSource,
  StillStatus,
  LivePhase,
} from '../../data';
import type { CameraFeed } from './types';

const svgOf = (sky: string, bed: string): string =>
  `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 160 90" width="640" height="360"><rect width="160" height="90" fill="${sky}"/><rect y="62" width="160" height="28" fill="${bed}"/><rect x="62" y="34" width="36" height="28" rx="2" fill="#e8702a"/><rect x="76" y="0" width="8" height="28" fill="#555"/><path d="M76 28h8l-4 6z" fill="#999"/></svg>`;

const DARK = svgOf('#20262e', '#39424d');
/** What a controls' contrast is judged on: a camera that looks into a lamp. */
const BRIGHT = svgOf('#ffffff', '#f3f3f3');

const urlOf = (svg: string): string =>
  `data:image/svg+xml,${encodeURIComponent(svg)}`;

/** The address of the picture a fixture shows. */
export const PICTURE = urlOf(DARK);

export const cameraRow = (over: Partial<Camera> = {}): Camera => ({
  name: 'bed-cam',
  type: 'generic',
  device_id: 'p1',
  formats: ['jpeg', 'mjpeg'],
  serving: true,
  snapshot: true,
  stream: true,
  watch: false,
  ...over,
});

export interface FixtureStill {
  status?: StillStatus;
  /** How old the picture is. Without a picture, `empty` or `silent` says why. */
  ageMs?: number;
  bright?: boolean;
  onRefresh?: () => void;
}

/** A still that has a picture unless its status says it cannot. */
export const fixtureStill = ({
  status = 'shown',
  ageMs = status === 'empty' || status === 'waiting' ? undefined : 2000,
  bright = false,
  onRefresh,
}: FixtureStill = {}): StillSource => {
  const svg = bright ? BRIGHT : DARK;

  return {
    picture:
      ageMs === undefined
        ? undefined
        : {
            url: urlOf(svg),
            blob: new Blob([svg], { type: 'image/svg+xml' }),
            taken: Date.now() - ageMs,
          },
    status,
    refreshing: false,
    held: true,
    lateAfterMs: 150_000,
    hold: () => () => undefined,
    refresh: () => {
      onRefresh?.();

      return Promise.resolve();
    },
    keep: () => Promise.resolve(),
  };
};

export interface FixtureLive {
  phase?: LivePhase;
  fault?: unknown;
  onRetry?: () => void;
}

/** A live view that stands in `phase`, drawn as a red frame once it is live. */
export const fixtureLive = ({
  phase = 'live',
  fault,
  onRetry,
}: FixtureLive = {}): LiveSource => ({
  kind: 'pictures',
  phase,
  fault,
  showing: phase === 'live',
  hold: () => () => undefined,
  retry: () => {
    onRetry?.();
  },
  attach: (node) => {
    if (node instanceof HTMLCanvasElement && phase === 'live') {
      node.width = 640;
      node.height = 360;
      const image = new Image();
      image.onload = () => {
        node.getContext('2d')?.drawImage(image, 0, 0, 640, 360);
      };
      image.src = urlOf(DARK);
    }

    return () => undefined;
  },
  grab: () => Promise.resolve(new Blob(['frame'], { type: 'image/jpeg' })),
  pin: () => () => undefined,
});

export const cameraFeed = (
  over: {
    camera?: Partial<Camera>;
    still?: FixtureStill;
    live?: FixtureLive | null;
  } = {},
): CameraFeed => ({
  camera: cameraRow(over.camera),
  still: fixtureStill(over.still),
  live: over.live === null ? undefined : fixtureLive(over.live),
});
