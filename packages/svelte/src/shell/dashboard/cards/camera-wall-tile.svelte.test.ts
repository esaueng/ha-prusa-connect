import { flushSync } from 'svelte';
import { describe, expect, it } from 'vitest';
import { page, userEvent } from 'vitest/browser';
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
    ].map((item) => item.querySelector('.truncate')?.textContent.trim());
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
    await page
      .getByRole('button', { name: 'Open a larger view of MK3S shelf' })
      .hover();

    await page
      .getByRole('button', { name: 'Get new pictures from every camera now' })
      .click();

    await expect.poll(() => frameOf('CORE One bench')).not.toBe(core);
    await expect.poll(() => frameOf('MK3S shelf')).not.toBe(mk3);
  });

  it('opens a camera larger, with its printer', async () => {
    await render(TileStory, {
      props: { context: contextOf(), tile: CameraWallTile, type: 'cameras' },
    });

    await page
      .getByRole('button', { name: 'Open a larger view of CORE One bench' })
      .click();

    const dialog = page.getByRole('dialog', { name: 'CORE One bench' });
    await expect.element(dialog).toBeVisible();
    await expect
      .element(dialog.getByRole('img', { name: /CORE One bench/ }))
      .toBeVisible();
    await expect
      .element(dialog.getByRole('link', { name: 'Open the printer' }))
      .toBeVisible();
    await expect
      .element(dialog.getByRole('button', { name: 'New picture' }))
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
      .element(
        page.getByRole('button', { name: 'Open a larger view of MK3S shelf' }),
      )
      .toHaveTextContent('The camera sends no pictures.');
    expect(
      page
        .getByRole('button', { name: 'Get a new picture from MK3S shelf now' })
        .elements(),
    ).toHaveLength(0);
  });

  it('covers the whole picture with the button that opens it', async () => {
    await render(TileStory, {
      props: { context: contextOf(), tile: CameraWallTile, type: 'cameras' },
    });
    const opener = page.getByRole('button', {
      name: 'Open a larger view of CORE One bench',
    });
    await expect.element(opener).toBeVisible();

    const picture = opener.element().parentElement!.getBoundingClientRect();
    const button = opener.element().getBoundingClientRect();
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

  it('gives two cards pressed at one moment two different pictures', async () => {
    const context = contextOf();
    await render(TileStory, {
      props: { context, tile: CameraWallTile, type: 'cameras' },
    });
    await render(TileStory, {
      props: { context, tile: CameraWallTile, type: 'cameras' },
    });
    const refresh = page.getByRole('button', {
      name: 'Get a new picture from CORE One bench now',
    });
    const frames = page.getByRole('img', {
      name: 'The newest picture from CORE One bench',
    });
    await expect.element(frames.nth(1)).toBeVisible();
    const before = frames.nth(0).element().getAttribute('src');

    await refresh.nth(0).click();
    await refresh.nth(1).click();

    await expect
      .poll(() => frames.nth(1).element().getAttribute('src'))
      .not.toBe(before);
    expect(frames.nth(0).element().getAttribute('src')).not.toBe(
      frames.nth(1).element().getAttribute('src'),
    );
  });

  it('draws the larger view inside the wall view, where it can be reached', async () => {
    const kiosk = document.createElement('dialog');
    kiosk.dataset.part = 'kiosk';
    document.body.append(kiosk);
    kiosk.showModal();

    try {
      await render(TileStory, {
        target: kiosk,
        props: { context: contextOf(), tile: CameraWallTile, type: 'cameras' },
      });

      await page
        .getByRole('button', { name: 'Open a larger view of CORE One bench' })
        .click();

      const dialog = page.getByRole('dialog', { name: 'CORE One bench' });
      await expect.element(dialog).toBeVisible();
      expect(kiosk.contains(dialog.element())).toBe(true);
      await dialog.getByRole('button', { name: 'New picture' }).click();
    } finally {
      kiosk.close();
      kiosk.remove();
    }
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
    await userEvent.keyboard('{Enter}');
    await expect
      .element(page.getByRole('dialog', { name: 'XL corner' }))
      .toBeVisible();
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
