import { createRawSnippet } from 'svelte';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { page, userEvent } from 'vitest/browser';
import { render } from 'vitest-browser-svelte';

import {
  type Camera,
  CameraLive,
  CameraStill,
  createCameras,
  NoFrames,
} from '../../data';
import { fakeUpstream, stubUrlBuilder } from '../../data/stubs';
import { expectNoViolations } from '../../test/axe';
import { cameraFeed, cameraRow, PICTURE } from './camera.fixtures';
import CameraPlayer from './camera-player.svelte';
import type { CameraFeed, CameraPlayerProps } from './types';

const ALT = 'The camera on MK4S Left';

const draw = (feed: CameraFeed, over: Partial<CameraPlayerProps> = {}) =>
  render(CameraPlayer, {
    props: { feed, name: 'MK4S Left', alt: ALT, ...over },
  });

const button = (name: string) => page.getByRole('button', { name });
const PLAY = 'Play bed-cam live';
const STOP = 'Stop bed-cam';

const pill = (container: Element): string =>
  container.querySelector('[data-part="camera-state"]')?.textContent.trim() ??
  '';

const picture = async (): Promise<Blob> => {
  const canvas = new OffscreenCanvas(16, 9);
  canvas.getContext('2d')?.fillRect(0, 0, 16, 9);

  return canvas.convertToBlob({ type: 'image/png' });
};

/** The real still and live view, over a server the test plays. */
const running = (
  read: () => Promise<Blob | undefined>,
): {
  feed: CameraFeed;
  upstream: ReturnType<typeof fakeUpstream>;
  readonly reads: number;
} => {
  const upstream = fakeUpstream();
  let reads = 0;
  const still = new CameraStill(
    async () => {
      reads += 1;
      const blob = await read();

      return blob && { blob, taken: Date.now(), stamp: String(reads) };
    },
    { paceMs: () => 200 },
  );
  const live = new CameraLive(upstream, {
    paceMs: () => 200,
    onLast: (blob, taken) => still.keep(blob, taken),
  });

  return {
    feed: { camera: cameraRow(), still, live },
    upstream,
    get reads() {
      return reads;
    },
  };
};

beforeEach(() => {
  localStorage.clear();
});

/** The words of a live view that failed, on the picture. */
const failure = (words: string | RegExp) =>
  page
    .elementLocator(document.querySelector('[data-part="camera-failed"]')!)
    .getByText(words);

describe('CameraPlayer still', () => {
  it('draws the whole picture, and says how old it is', async () => {
    const { container } = await draw(cameraFeed({ still: { ageMs: 12_400 } }));

    const image = page.getByRole('img', { name: ALT });
    await expect.element(image).toHaveAttribute('src', PICTURE);
    await expect.element(image).toHaveClass(/object-contain/);
    expect(pill(container)).toMatch(/^1[23]s ago$/);
  });

  it('tells a camera that never sent a picture from one that does not answer', async () => {
    const empty = cameraFeed({ still: { status: 'empty' } });
    const { rerender } = await draw(empty);
    await expect
      .element(page.getByText('This camera has sent no picture yet.'))
      .toBeVisible();

    await rerender({
      feed: { ...empty, still: { ...empty.still, status: 'silent' } },
    });
    await expect
      .element(page.getByText('This camera is not answering.'))
      .toBeVisible();
  });

  it('keeps the last picture of a camera that does not answer, dimmed', async () => {
    const { container } = await draw(
      cameraFeed({ still: { status: 'silent', ageMs: 3 * 60_000 } }),
    );

    expect(pill(container)).toBe('Not answering, last picture 3m ago');
    await expect
      .element(page.getByRole('img', { name: ALT }))
      .toHaveClass(/opacity-50/);
  });

  it('takes its place before any picture, and keeps it as one lands', async () => {
    let answer: ((blob: Blob) => void) | undefined;
    const { feed } = running(
      () =>
        new Promise((resolve) => {
          answer = resolve;
        }),
    );
    const { container } = await draw(feed);
    const height = (): number =>
      container
        .querySelector('[data-part="camera-player"]')
        ?.getBoundingClientRect().height ?? 0;
    const before = height();
    expect(before).toBeGreaterThan(0);

    await vi.waitFor(() => {
      expect(answer).toBeDefined();
    });
    answer?.(await picture());
    await expect.element(page.getByRole('img', { name: ALT })).toBeVisible();
    expect(height()).toBe(before);
  });

  it('stops reading a camera once it is taken away', async () => {
    const frame = await picture();
    const source = running(() => Promise.resolve(frame));
    const { unmount } = await draw(source.feed);
    await vi.waitFor(() => {
      expect(source.reads).toBeGreaterThan(1);
    });

    await unmount();
    const before = source.reads;
    await new Promise((resolve) => setTimeout(resolve, 600));
    expect(source.reads).toBe(before);
  });

  it('asks for a new picture when a person does', async () => {
    const onRefresh = vi.fn();
    await draw(cameraFeed({ still: { onRefresh } }));

    await button('Get a new picture from MK4S Left now').click();

    expect(onRefresh).toHaveBeenCalledOnce();
  });

  it('draws nothing of a camera that is not running', async () => {
    await draw(cameraFeed({ camera: { serving: false } }));

    await expect
      .element(page.getByText('This camera is not running.'))
      .toBeVisible();
    expect(page.getByRole('button').elements()).toEqual([]);
    expect(page.getByRole('img').elements()).toEqual([]);
  });

  it('says when a camera has nothing this page can show', async () => {
    const nothing = {
      camera: { snapshot: false, stream: false },
      still: { status: 'waiting' as const },
    };
    const { rerender } = await draw(cameraFeed({ ...nothing, live: null }));
    await expect
      .element(
        page.getByText('This camera offers no picture this page can show.'),
      )
      .toBeVisible();

    await rerender({ feed: cameraFeed(nothing) });
    await expect
      .element(page.getByText('This camera sends live video only.'))
      .toBeVisible();
    await expect.element(button(PLAY)).toBeVisible();
  });
});

describe('CameraPlayer live', () => {
  it('is live only once a frame arrived, and stops reading stills', async () => {
    const frame = await picture();
    const source = running(() => Promise.resolve(frame));
    const { container } = await draw(source.feed);
    await vi.waitFor(() => {
      expect(pill(container)).toBe('Just now');
    });

    await button(PLAY).click();
    await vi.waitFor(() => {
      expect(pill(container)).toBe('Connecting');
    });
    await expect.element(button(STOP)).toHaveAttribute('aria-pressed', 'true');
    const before = source.reads;

    source.upstream.opened[0]?.onFrame(frame);
    await vi.waitFor(() => {
      expect(pill(container)).toBe('Live');
    });
    await new Promise((resolve) => setTimeout(resolve, 500));
    expect(source.reads).toBe(before);
  });

  // Two cards of one dashboard may show one camera, and it may serve one reader.
  it('refreshes from the live view another player has open', async () => {
    const frame = await picture();
    const upstream = fakeUpstream();
    let reads = 0;
    const store = createCameras(
      {
        listCameras: () => Promise.resolve({ items: [cameraRow()] }),
        watchCamera: () => Promise.resolve(''),
        transport: stubUrlBuilder(undefined, () => {
          reads += 1;

          return Promise.resolve(new Response(frame));
        }),
      },
      undefined,
      { upstreamOf: () => upstream },
    );
    await store.load();
    const feed = store.of(store.items[0]!);
    const card = await draw(feed);
    const wall = await draw(feed, { variant: 'tile', playable: false });
    await vi.waitFor(() => {
      expect(pill(wall.container)).toBe('Just now');
    });
    await card.getByRole('button', { name: PLAY }).click();
    upstream.opened[0]?.onFrame(frame);
    await vi.waitFor(() => {
      expect(pill(card.container)).toBe('Live');
    });
    const before = reads;

    await wall
      .getByRole('button', { name: 'Get a new picture from MK4S Left now' })
      .click();

    await vi.waitFor(() => {
      expect(feed.still.picture?.blob).toBe(frame);
    });
    expect(reads).toBe(before);
  });

  // A dashboard left open with one camera live in one card.
  it('never calls a camera silent on a tile while another plays it', async () => {
    // The browser says what is on screen in its own time.
    const later = setTimeout;
    const settle = (): Promise<void> =>
      new Promise((resolve) => later(resolve, 50));
    vi.useFakeTimers({
      toFake: [
        'Date',
        'setTimeout',
        'clearTimeout',
        'setInterval',
        'clearInterval',
      ],
    });
    try {
      const frame = await picture();
      const upstream = fakeUpstream();
      let reads = 0;
      const store = createCameras(
        {
          listCameras: () => Promise.resolve({ items: [cameraRow()] }),
          watchCamera: () => Promise.resolve(''),
          transport: stubUrlBuilder(undefined, () => {
            reads += 1;

            return Promise.resolve(new Response(frame));
          }),
        },
        undefined,
        { upstreamOf: () => upstream },
      );
      await store.load();
      const feed = store.of(store.items[0]!);
      const wall = await draw(feed, {
        variant: 'tile',
        playable: false,
        everyMs: 15_000,
      });
      await settle();
      expect(pill(wall.container)).toBe('Just now');
      const card = await draw(feed, { startLive: true });
      await settle();
      const before = reads;

      for (let second = 0; second < 180; second += 5) {
        upstream.opened[0]?.onFrame(new Blob([frame]));
        await vi.advanceTimersByTimeAsync(5000);
        await settle();
      }

      expect(pill(card.container)).toBe('Live');
      expect(pill(wall.container)).toMatch(/^(Just now|\d+s ago)$/);
      expect(reads).toBe(before);
      store.close();
    } finally {
      vi.useRealTimers();
    }
  });

  it('says it is reconnecting, and keeps the last frame meanwhile', async () => {
    const frame = await picture();
    const source = running(() => Promise.resolve(undefined));
    const { container } = await draw(source.feed);
    await button(PLAY).click();
    await vi.waitFor(() => {
      expect(source.upstream.opened).toHaveLength(1);
    });
    source.upstream.opened[0]?.onFrame(frame);
    await vi.waitFor(() => {
      expect(pill(container)).toBe('Live');
    });
    source.upstream.opened[0]?.onEnd();

    await vi.waitFor(() => {
      expect(pill(container)).toBe('Reconnecting');
      expect(
        container
          .querySelector('[data-part="camera-still"]')
          ?.getAttribute('src'),
      ).toMatch(/^blob:/);
    });
    expect(source.upstream.running).toBe(0);
  });

  it('says why it failed and offers to try again', async () => {
    const onRetry = vi.fn();
    await draw(
      cameraFeed({
        live: { phase: 'failed', fault: new NoFrames(), onRetry },
      }),
      { startLive: true },
    );

    await expect
      .element(failure('No live picture arrives from this camera.'))
      .toBeVisible();
    await button('Try again').click();

    expect(onRetry).toHaveBeenCalledOnce();
  });

  it('names the codec this browser cannot play', async () => {
    await draw(
      cameraFeed({
        live: {
          phase: 'failed',
          fault: {
            code: 'core.validation/CAMERA_CODEC_NOT_PLAYABLE',
            params: { codec: 'H.265' },
          },
        },
      }),
      { startLive: true },
    );

    await expect
      .element(failure(/^This camera sends H\.265 video/))
      .toBeVisible();
  });

  it("plays a module's own view in place of the core's, with no state of its own", async () => {
    const view = createRawSnippet((camera: () => Camera) => ({
      render: () => `<p>module view of ${camera().name}</p>`,
    }));
    const upstream = fakeUpstream();
    const { container } = await draw({
      ...cameraFeed(),
      live: new CameraLive(upstream),
      view,
    });

    await button(PLAY).click();

    await expect
      .element(page.getByText('module view of bed-cam'))
      .toBeVisible();
    expect(pill(container)).toBe('');
    expect(upstream.opened).toHaveLength(0);
  });

  // A camera just added has sent nothing, so there is nothing to watch yet.
  it("offers no module's view before the camera sent a picture", async () => {
    const view = createRawSnippet(() => ({ render: () => '<p>view</p>' }));
    await draw({ ...cameraFeed({ still: { status: 'empty' } }), view });

    expect(button(PLAY).query()).toBeNull();
  });

  it('starts on the live view where this browser left it', async () => {
    const first = await draw(cameraFeed(), { remember: true });
    await button(PLAY).click();
    await first.unmount();

    const second = await draw(cameraFeed(), { remember: true });
    await expect.element(button(STOP)).toBeInTheDocument();
    await button(STOP).click();
    await second.unmount();

    await draw(cameraFeed(), { remember: true });
    await expect.element(button(PLAY)).toBeInTheDocument();
  });

  it('keeps nothing of a choice made where it is not remembered', async () => {
    await draw(cameraFeed());
    await button(PLAY).click();
    await expect.element(button(STOP)).toBeInTheDocument();

    expect(localStorage).toHaveLength(0);
  });
});

describe('CameraPlayer controls', () => {
  it('saves the picture as a file named after the printer and the time', async () => {
    const saved: string[] = [];
    const click = vi
      .spyOn(HTMLAnchorElement.prototype, 'click')
      .mockImplementation(function (this: HTMLAnchorElement) {
        saved.push(this.download);
      });
    await draw(cameraFeed({ camera: { stream: true } }), { startLive: true });

    await button('Save the picture from MK4S Left').click();

    await vi.waitFor(() => {
      expect(saved[0]).toMatch(
        /^MK4S-Left_\d{4}-\d\d-\d\d_\d\d-\d\d-\d\d\.jpg$/,
      );
    });
    click.mockRestore();
  });

  it('opens the large view from the picture and from its button', async () => {
    const onOpen = vi.fn();
    const { container } = await draw(cameraFeed(), { onOpen });

    await userEvent.click(page.getByRole('img', { name: ALT }), {
      force: true,
    });
    expect(onOpen).toHaveBeenCalledTimes(1);

    await button('Open a larger view of MK4S Left').click();
    expect(onOpen).toHaveBeenCalledTimes(2);
    // One name for one act, so a screen reader hears it once.
    expect(
      container
        .querySelector('[data-part="camera-press"]')
        ?.getAttribute('aria-hidden'),
    ).toBe('true');
  });

  it('shows a tile its controls once the keyboard reaches them', async () => {
    const { container } = await draw(cameraFeed(), {
      variant: 'tile',
      onOpen: () => undefined,
    });
    const controls = container.querySelector('[data-part="camera-controls"]');
    const opacity = (): string =>
      controls === null ? '' : getComputedStyle(controls).opacity;
    await userEvent.unhover(document.body);
    await expect.poll(opacity).toBe('0');

    await userEvent.tab();

    await expect.poll(opacity).toBe('1');
  });

  it('has no control in a passive player, which sits inside a link', async () => {
    const { container } = await draw(cameraFeed(), {
      variant: 'passive',
      onOpen: () => undefined,
    });

    expect(container.querySelector('button')).toBeNull();
    expect(pill(container)).toBe('Just now');
  });

  it('offers no small window for a view that is no video', async () => {
    await draw(cameraFeed(), { startLive: true });

    expect(
      button('Show MK4S Left in a small window on top').query(),
    ).toBeNull();
  });

  it.each(['full', 'tile', 'passive'] as const)(
    'has nothing axe refuses as %s',
    async (variant) => {
      const { container } = await draw(
        cameraFeed({ still: { bright: true } }),
        { variant, onOpen: () => undefined },
      );

      await expectNoViolations(container);
    },
  );
});
