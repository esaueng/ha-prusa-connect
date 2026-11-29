// Pointer input as the browser itself delivers it, through Chromium's input
// domain. An event a test dispatches from script runs every listener in one
// task, while a real one lets the page run its microtasks, and its reactive
// effects, between two listeners. A defect that lives in that gap shows only
// with real input.
import { cdp } from 'vitest/browser';

export interface Point {
  readonly x: number;
  readonly y: number;
}

/** A place in this frame as the top page sees it, where input is sent. */
const onPage = ({ x, y }: Point): Point => {
  const frame = window.frameElement?.getBoundingClientRect();
  const scale = frame ? frame.width / window.innerWidth : 1;
  return {
    x: (frame?.left ?? 0) + x * scale,
    y: (frame?.top ?? 0) + y * scale,
  };
};

/** The places between `from` and `to`, `steps` of them, `to` the last. */
const path = (from: Point, to: Point, steps: number): Point[] =>
  Array.from({ length: steps }, (_, at) => ({
    x: from.x + ((to.x - from.x) * (at + 1)) / steps,
    y: from.y + ((to.y - from.y) * (at + 1)) / steps,
  }));

export const touch = async (
  type: 'touchStart' | 'touchMove' | 'touchEnd',
  points: readonly Point[],
): Promise<void> => {
  await cdp().send('Input.dispatchTouchEvent', {
    type,
    touchPoints: points.map((point, id) => ({ ...onPage(point), id })),
  });
};

/** One finger, or more, moved together from `from` to `to`, and lifted. */
export const gesture = async (
  from: readonly Point[],
  to: readonly Point[],
  steps = 8,
): Promise<void> => {
  await touch('touchStart', from);
  const ways = from.map((start, at) => path(start, to[at] ?? start, steps));
  for (let step = 0; step < steps; step += 1)
    await touch(
      'touchMove',
      ways.map((way) => way[step] ?? { x: 0, y: 0 }),
    );
  await touch('touchEnd', []);
};

/** A tap of one finger. */
export const tap = async (at: Point): Promise<void> => {
  await touch('touchStart', [at]);
  await touch('touchEnd', []);
};

/** A press of the left mouse button at `from`, moved to `to`, and released. */
export const mouseDrag = async (
  from: Point,
  to: Point,
  steps = 8,
): Promise<void> => {
  const send = (
    type: 'mousePressed' | 'mouseReleased' | 'mouseMoved',
    point: Point,
    buttons: number,
  ) =>
    cdp().send('Input.dispatchMouseEvent', {
      type,
      ...onPage(point),
      button: 'left',
      buttons,
      clickCount: 1,
    });
  await send('mouseMoved', from, 0);
  await send('mousePressed', from, 1);
  for (const point of path(from, to, steps)) await send('mouseMoved', point, 1);
  await send('mouseReleased', to, 0);
};
