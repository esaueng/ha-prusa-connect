import { flushSync } from 'svelte';
import { describe, expect, it } from 'vitest';
import { page } from 'vitest/browser';
import { render } from 'vitest-browser-svelte';

import type { Device, ReadonlyFleet } from '../../../domain';
import { fakeDevice } from '../../../test/fakes';
import { CameraFrames } from '../cameras.svelte';
import { Clock } from '../clock.svelte';
import { FleetViews } from '../fleet-views.svelte';
import { dashboardContextOver, fakeCore, heldCameras } from '../fixtures';
import TileStory from '../tile-story.svelte';
import CameraWallTile from './camera-wall-tile.svelte';

// Five seconds into a fifteen-second round.
const NOW = Date.UTC(2026, 11, 13, 9, 0, 5);

const printer = (id: string, name: string, tags: string[] = []): Device => ({
  ...fakeDevice(id, name),
  tags,
  state: { '/state': 'IDLE' },
});

const FLEET = [
  printer('xl', 'XL corner', ['workshop']),
  printer('core', 'CORE One bench', ['workshop']),
  printer('mk3', 'MK3S shelf'),
];

const contextOf = (silent: readonly string[] = []) => {
  const { context } = dashboardContextOver(fakeCore().client, FLEET);

  return {
    ...context,
    cameras: new CameraFrames(heldCameras(FLEET, silent)),
    clock: new Clock({ now: () => NOW, every: () => () => undefined }),
  };
};

const frameOf = (name: string): string =>
  page
    .getByRole('img', { name: `The newest picture from ${name}` })
    .element()
    .getAttribute('src') ?? '';

describe('CameraWallTile', () => {
  it('draws the camera of each printer, by name, and counts down to the next round', async () => {
    await render(TileStory, {
      props: { context: contextOf(), tile: CameraWallTile, type: 'cameras' },
    });

    await expect
      .element(page.getByRole('img', { name: /CORE One bench/ }))
      .toBeVisible();
    const names = [
      ...document.querySelectorAll('[data-part="camera-wall"] li'),
    ].map((item) =>
      item
        .querySelector('[data-part="print-strip"] [title]')
        ?.textContent.trim(),
    );
    expect(names).toEqual(['CORE One bench', 'MK3S shelf', 'XL corner']);
    await expect.element(page.getByText('New pictures in 10 s')).toBeVisible();
  });

  it('keeps the printers with the tag it is set to', async () => {
    await render(TileStory, {
      props: {
        context: contextOf(),
        tile: CameraWallTile,
        type: 'cameras',
        config: { tag: 'workshop' },
      },
    });

    await expect
      .element(page.getByRole('img', { name: /XL corner/ }))
      .toBeVisible();
    expect(
      page.getByRole('img', { name: /MK3S shelf/ }).elements(),
    ).toHaveLength(0);
  });

  it('asks one camera for a new picture when its button is pressed', async () => {
    await render(TileStory, {
      props: { context: contextOf(), tile: CameraWallTile, type: 'cameras' },
    });
    await expect
      .element(page.getByRole('img', { name: /MK3S shelf/ }))
      .toBeVisible();
    const core = frameOf('CORE One bench');
    const mk3 = frameOf('MK3S shelf');

    await page
      .getByRole('button', {
        name: 'Get a new picture from CORE One bench now',
      })
      .click();

    await expect.poll(() => frameOf('CORE One bench')).not.toBe(core);
    expect(frameOf('MK3S shelf')).toBe(mk3);
  });

  it('asks every camera for a new picture from the title', async () => {
    await render(TileStory, {
      props: { context: contextOf(), tile: CameraWallTile, type: 'cameras' },
    });
    await expect
      .element(page.getByRole('img', { name: /MK3S shelf/ }))
      .toBeVisible();
    const core = frameOf('CORE One bench');
    const mk3 = frameOf('MK3S shelf');
    // The pointer may rest where an earlier test pressed a camera's button,
    // and that button's tip would cover the title.
    await page.getByText(/^New pictures in/).hover({ force: true });

    await page
      .getByRole('button', { name: 'Get new pictures from every camera now' })
      .click();

    await expect.poll(() => frameOf('CORE One bench')).not.toBe(core);
    await expect.poll(() => frameOf('MK3S shelf')).not.toBe(mk3);
  });

  it('tells two cameras of one printer apart', async () => {
    const cameras = heldCameras([printer('core', '')]);
    const [first] = cameras.items;
    await render(TileStory, {
      props: {
        context: {
          ...contextOf(),
          cameras: new CameraFrames({
            ...cameras,
            items: [first!, { ...first!, name: 'side-cam' }],
          }),
        },
        tile: CameraWallTile,
        type: 'cameras',
      },
    });

    await expect
      .element(page.getByText('CORE One bench, core-cam'))
      .toBeVisible();
    await expect
      .element(
        page.getByRole('button', {
          name: 'Open a larger view of CORE One bench, side-cam',
        }),
      )
      .toBeInTheDocument();
  });

  it('opens the large view of the camera that was pressed', async () => {
    const context = contextOf();
    const watched: string[] = [];
    await render(TileStory, {
      props: {
        context: {
          ...context,
          navigation: {
            ...context.navigation,
            openCamera: (camera: string) => {
              watched.push(camera);
            },
          },
        },
        tile: CameraWallTile,
        type: 'cameras',
      },
    });

    await page
      .getByRole('button', { name: 'Open a larger view of CORE One bench' })
      .click();

    expect(watched).toEqual(['core-cam']);
  });

  it('writes the print of each printer on its picture', async () => {
    const { context } = dashboardContextOver(fakeCore().client, [
      {
        ...printer('core', 'CORE One bench'),
        state: { '/state': 'PRINTING' },
        job: {
          id: 'job-core',
          device_job_id: '64',
          display_name: 'bracket.bgcode',
          path: 'usb/bracket.bgcode',
          progress: 64,
          running: true,
          state: 'PRINTING',
          time_remaining_ms: 2_520_000,
        },
      },
    ]);
    await render(TileStory, {
      props: {
        context: {
          ...context,
          cameras: new CameraFrames(heldCameras([printer('core', '')])),
        },
        tile: CameraWallTile,
        type: 'cameras',
      },
    });

    await expect.element(page.getByText('Printing')).toBeVisible();
    await expect.element(page.getByText('64%')).toBeVisible();
    await expect.element(page.getByText('42 min')).toBeVisible();
    await expect
      .element(
        page.getByRole('progressbar', {
          name: 'Print progress on CORE One bench',
        }),
      )
      .toBeVisible();
  });

  it('says so for a camera that sends nothing, and still opens it', async () => {
    await render(TileStory, {
      props: {
        context: contextOf(['mk3']),
        tile: CameraWallTile,
        type: 'cameras',
      },
    });

    await expect
      .element(page.getByText('This camera is not running.'))
      .toBeVisible();
    expect(
      page
        .getByRole('button', { name: 'Get a new picture from MK3S shelf now' })
        .elements(),
    ).toHaveLength(0);
  });

  it('opens from a press anywhere on the picture', async () => {
    await render(TileStory, {
      props: { context: contextOf(), tile: CameraWallTile, type: 'cameras' },
    });
    await expect
      .element(page.getByRole('img', { name: /CORE One bench/ }))
      .toBeVisible();

    const press = document.querySelector('[data-part="camera-press"]')!;
    const button = press.getBoundingClientRect();
    const picture = press.parentElement!.getBoundingClientRect();
    expect(button.height).toBeGreaterThan(picture.height - 2);
    expect(button.width).toBeGreaterThan(picture.width - 2);
  });

  it('loads a picture only once its place is on screen', async () => {
    await render(TileStory, {
      props: { context: contextOf(), tile: CameraWallTile, type: 'cameras' },
    });
    await expect
      .element(page.getByRole('img', { name: /CORE One bench/ }))
      .toBeVisible();
    expect(
      page.getByRole('img', { name: /XL corner/ }).elements(),
    ).toHaveLength(0);
    // Its buttons are there all the same, for a keyboard to reach.
    await expect
      .element(
        page.getByRole('button', {
          name: 'Get a new picture from XL corner now',
        }),
      )
      .toBeInTheDocument();
    await expect
      .element(
        page.getByRole('button', { name: 'Open a larger view of XL corner' }),
      )
      .toBeInTheDocument();

    [...document.querySelectorAll('[data-part="camera-wall"] li')]
      .at(-1)
      ?.scrollIntoView();

    await expect
      .element(page.getByRole('img', { name: /XL corner/ }))
      .toBeVisible();
  });

  // Both cards read one store, so a camera is asked once and both show it.
  it('shows a new picture on every card of the camera', async () => {
    const context = contextOf();
    await render(TileStory, {
      props: { context, tile: CameraWallTile, type: 'cameras' },
    });
    await render(TileStory, {
      props: { context, tile: CameraWallTile, type: 'cameras' },
    });
    const frames = page.getByRole('img', {
      name: 'The newest picture from CORE One bench',
    });
    await expect.element(frames.nth(1)).toBeVisible();
    const before = frames.nth(0).element().getAttribute('src');

    await page
      .getByRole('button', {
        name: 'Get a new picture from CORE One bench now',
      })
      .nth(0)
      .click();

    await expect
      .poll(() => frames.nth(1).element().getAttribute('src'))
      .not.toBe(before);
    expect(frames.nth(0).element().getAttribute('src')).toBe(
      frames.nth(1).element().getAttribute('src'),
    );
  });

  it('keeps the place of a key that reached a camera off screen', async () => {
    await render(TileStory, {
      props: { context: contextOf(), tile: CameraWallTile, type: 'cameras' },
    });
    await expect
      .element(page.getByRole('img', { name: /CORE One bench/ }))
      .toBeVisible();
    const opener = page
      .getByRole('button', { name: 'Open a larger view of XL corner' })
      .element() as HTMLElement;

    // Reaching the button brings its picture on screen.
    opener.focus();
    await expect
      .element(page.getByRole('img', { name: /XL corner/ }))
      .toBeVisible();

    expect(opener.isConnected).toBe(true);
    expect(document.activeElement).toBe(opener);
  });

  it('keeps a picture on screen when its printer changes state', async () => {
    let devices = $state(FLEET);
    const fleet: ReadonlyFleet = {
      get devices() {
        return devices;
      },
      loading: false,
      loaded: true,
      error: undefined,
      device: (id) => devices.find((device) => device.id === id),
    };
    await render(TileStory, {
      props: {
        context: { ...contextOf(), printers: new FleetViews(fleet) },
        tile: CameraWallTile,
        type: 'cameras',
      },
    });
    const picture = page.getByRole('img', { name: /CORE One bench/ });
    await expect.element(picture).toBeVisible();
    const drawn = picture.element();

    devices = devices.map((device) =>
      device.id === 'core'
        ? { ...device, state: { '/state': 'PRINTING' } }
        : device,
    );
    flushSync();

    expect(drawn.isConnected).toBe(true);
  });
});
