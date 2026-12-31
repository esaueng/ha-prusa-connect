import { createRawSnippet } from 'svelte';
import { beforeEach, describe, expect, it } from 'vitest';
import { page, userEvent } from 'vitest/browser';
import { render } from 'vitest-browser-svelte';

import type { Camera } from '../../data';
import { expectNoViolations } from '../../test/axe';
import { cameraFeed } from '../camera-player/camera.fixtures';
import {
  CAMERAS,
  declaration,
  fakeSettings,
  listingOf,
  NOT_WRITABLE,
  feedOf,
  PRINTER,
  PRINTER_NAME,
  PRINTERS,
  pushUrlOf,
} from './cameras.fixtures';
import PrinterCamerasPanel from './printer-cameras-panel.svelte';
import type { PrinterCamerasPanelProps } from './types';

const foot = createRawSnippet((camera: () => string) => ({
  render: () => `<p>section for ${camera()}</p>`,
}));

const draw = (
  settings = fakeSettings(),
  extra: {
    cameras?: readonly Camera[];
    loaded?: boolean;
    withFoot?: boolean;
    onOpenCamera?: PrinterCamerasPanelProps['onOpenCamera'];
  } = {},
) =>
  render(PrinterCamerasPanel, {
    props: {
      deviceId: PRINTER,
      printerName: PRINTER_NAME,
      cameras: extra.cameras ?? listingOf(settings.items),
      loaded: extra.loaded ?? true,
      feedOf,
      settings,
      printers: PRINTERS,
      pushUrlOf,
      ...(extra.withFoot === true ? { foot } : {}),
      onOpenCamera: extra.onOpenCamera,
    },
  });

const cardOf = (name: string) =>
  page
    .getByRole('heading', { name, level: 2 })
    .element()
    .closest('[data-part="camera"]');

// What a camera serves sits on the Information tab, or in plain view on a
// camera with no settings to change.
const openInfo = async (name: string): Promise<void> => {
  const tab = [...(cardOf(name)?.querySelectorAll('[role="tab"]') ?? [])].find(
    (element) => element.textContent.trim() === 'Information',
  );
  if (tab !== undefined) await userEvent.click(tab);
};

/** The text one camera shows beside its picture. */
const shownOf = (name: string): string => {
  const card = cardOf(name);

  return (
    card?.querySelector('[role="tabpanel"]:not([hidden])')?.textContent ??
    card?.textContent ??
    ''
  );
};

describe('PrinterCamerasPanel', () => {
  // A browser remembers a camera left on live.
  beforeEach(() => {
    localStorage.clear();
  });

  it('draws each camera, and plays its live view where a person asks', async () => {
    await draw();

    await expect
      .element(
        page.getByRole('img', {
          name: `The camera bed-cam on ${PRINTER_NAME}`,
        }),
      )
      .toBeVisible();

    await page.getByRole('button', { name: 'Play bed-cam live' }).click();
    await expect
      .element(page.getByRole('button', { name: 'Stop bed-cam' }))
      .toBeInTheDocument();
    // One camera's live view starts no other's.
    await expect
      .element(page.getByRole('button', { name: 'Play shelf-cam live' }))
      .toBeInTheDocument();
  });

  it('opens the large view of the camera whose picture is pressed', async () => {
    const opened: string[] = [];
    await draw(fakeSettings(), {
      onOpenCamera: (camera: string) => opened.push(camera),
    });

    await page
      .getByRole('button', {
        name: `Open a larger view of ${PRINTER_NAME}, shelf-cam`,
      })
      .click();

    expect(opened).toEqual(['shelf-cam']);
  });

  it('keeps the cameras it has when a later read fails', async () => {
    await render(PrinterCamerasPanel, {
      props: {
        deviceId: PRINTER,
        printerName: PRINTER_NAME,
        cameras: listingOf(),
        loaded: true,
        error: NOT_WRITABLE,
        feedOf,
        settings: fakeSettings(),
        printers: PRINTERS,
        pushUrlOf,
      },
    });

    await expect
      .element(page.getByRole('heading', { name: 'bed-cam' }))
      .toBeVisible();
  });

  it.each([
    ['h264/annexb', 'H.264'],
    ['h265/annexb', 'H.265'],
  ])('names the codec of a camera that sends %s', async (format, codec) => {
    const rows = listingOf([
      declaration('shelf-cam', 'core/generic', {
        stream_url: 'rtsp://192.168.1.41/live',
      }),
    ]).map((row) => ({ ...row, formats: ['jpeg', format] }));
    await draw(fakeSettings([]), { cameras: rows });

    await expect
      .poll(() => shownOf('shelf-cam'))
      .toMatch(new RegExp(`Stream\\s*${codec}`));
  });

  it('offers to play only a camera that has a live view', async () => {
    await draw();

    expect(
      page.getByRole('button', { name: 'Play door-cam live' }).query(),
    ).toBe(null);
  });

  it('says why the cameras could not be read, in place of a skeleton', async () => {
    await render(PrinterCamerasPanel, {
      props: {
        deviceId: PRINTER,
        printerName: PRINTER_NAME,
        cameras: [],
        loaded: false,
        error: NOT_WRITABLE,
        feedOf,
        settings: fakeSettings([]),
        printers: PRINTERS,
        pushUrlOf,
      },
    });

    await expect.element(page.getByRole('alert')).toBeVisible();
    expect(page.getByLabelText('Loading cameras').query()).toBe(null);
  });

  it('draws no picture for a camera that is not running', async () => {
    await draw();

    await expect.element(page.getByText('Not running')).toBeVisible();
    expect(
      page
        .getByRole('img', { name: `The camera buddy3d on ${PRINTER_NAME}` })
        .query(),
    ).toBe(null);
  });

  it('names each camera its type', async () => {
    await draw();

    await expect.element(page.getByText('Push').first()).toBeVisible();
  });

  it('hands each camera to the sections modules draw beside it', async () => {
    await draw(fakeSettings(), { withFoot: true });

    for (const camera of CAMERAS) {
      await expect
        .element(page.getByText(`section for ${camera.name}`))
        .toBeVisible();
    }
  });

  it('shows the upload address of a push camera and of no other', async () => {
    await draw();

    await openInfo('bed-cam');
    await expect.poll(() => shownOf('bed-cam')).toContain(pushUrlOf('bed-cam'));
    await expect
      .element(page.getByRole('button', { name: 'Copy Upload address' }))
      .toBeVisible();
    await openInfo('door-cam');
    await expect.poll(() => shownOf('door-cam')).toContain('Stream');
    expect(shownOf('door-cam')).not.toContain('Upload address');
  });

  it('offers the upload address of a generic camera that takes the pictures it is sent', async () => {
    await draw(
      fakeSettings([
        declaration('sent-cam', 'core/generic', {}),
        declaration('fetched-cam', 'core/generic', {
          snapshot_url: 'http://192.168.1.42/snap.jpg',
        }),
      ]),
    );

    await openInfo('sent-cam');
    await expect
      .poll(() => shownOf('sent-cam'))
      .toContain(pushUrlOf('sent-cam'));
    await openInfo('fetched-cam');
    await expect.poll(() => shownOf('fetched-cam')).toContain('Stream');
    expect(shownOf('fetched-cam')).not.toContain('Upload address');
  });

  it("names a module's type by its title, and offers it when adding a camera", async () => {
    const settings = fakeSettings([
      declaration('bed-cam', 'com.github.aux.acme.cams/buddy3d', {}),
    ]);
    await draw(settings);

    await expect
      .element(page.getByText('Buddy3D camera').first())
      .toBeVisible();

    await page.getByRole('button', { name: 'Add camera' }).click();
    await userEvent.fill(page.getByLabelText('Name'), 'door-cam');
    await page.getByRole('combobox', { name: 'Type' }).click();
    await page.getByRole('option', { name: 'Buddy3D camera' }).click();
    // A module's type takes no address: its module feeds the camera.
    expect(page.getByLabelText('Snapshot address').query()).toBe(null);
    await page
      .getByRole('dialog')
      .getByRole('button', { name: 'Add camera' })
      .click();

    expect(settings.saved).toEqual([
      {
        name: 'door-cam',
        type: 'com.github.aux.acme.cams/buddy3d',
        printer: PRINTER,
        snapshotUrl: '',
        streamUrl: '',
      },
    ]);
  });

  it("plays a module's own live view of a camera of its type", async () => {
    const view = createRawSnippet((camera: () => Camera) => ({
      render: () => `<p>module view of ${camera().name}</p>`,
    }));
    await render(PrinterCamerasPanel, {
      props: {
        deviceId: PRINTER,
        printerName: PRINTER_NAME,
        cameras: listingOf([
          declaration('bed-cam', 'com.github.aux.acme.cams/buddy3d', {}),
        ]),
        loaded: true,
        feedOf: (camera: Camera) => ({ ...feedOf(camera), view }),
        settings: fakeSettings([]),
        printers: PRINTERS,
        pushUrlOf,
      },
    });

    expect(page.getByText('module view of bed-cam').query()).toBe(null);
    await page.getByRole('button', { name: 'Play bed-cam live' }).click();
    await expect
      .element(page.getByText('module view of bed-cam'))
      .toBeVisible();
  });

  it('draws a declared camera the server does not run, so it can be removed', async () => {
    const settings = fakeSettings();
    await draw(settings, {
      cameras: listingOf(settings.items).filter(
        (camera) => camera.name !== 'bed-cam',
      ),
    });

    const card = cardOf('bed-cam');
    expect(card?.textContent).toContain('Not running');
    expect(card?.textContent).toContain('Remove');
  });

  // A camera that stops answering keeps its last picture, with its age, so a
  // person sees where the print was.
  it('keeps the last picture of a camera that stopped answering', async () => {
    const settings = fakeSettings();
    const { rerender } = await draw(settings);
    const name = `The camera bed-cam on ${PRINTER_NAME}`;
    await expect.element(page.getByRole('img', { name })).toBeVisible();

    await rerender({
      feedOf: (camera: Camera) =>
        cameraFeed({
          camera,
          still: { status: 'silent', ageMs: 3 * 60_000 },
        }),
    });

    await expect.element(page.getByRole('img', { name })).toBeVisible();
    await expect
      .poll(() => cardOf('bed-cam')?.textContent)
      .toContain('Not answering, last picture 3m ago');
  });

  it('offers no control to a person who may not declare cameras', async () => {
    await draw(fakeSettings(CAMERAS, { allowed: false }));

    await expect.element(page.getByText('bed-cam')).toBeVisible();
    expect(page.getByRole('button', { name: 'Add camera' }).query()).toBe(null);
    expect(page.getByRole('button', { name: 'Save' }).query()).toBe(null);
    expect(page.getByRole('button', { name: 'Remove' }).query()).toBe(null);
  });

  it('says there are none, apart from a list not read yet', async () => {
    const { unmount } = await draw(fakeSettings([]));
    await expect.element(page.getByText('No cameras')).toBeVisible();
    await unmount();

    await draw(fakeSettings([]), { loaded: false });
    await expect.element(page.getByLabelText('Loading cameras')).toBeVisible();
    expect(page.getByText('No cameras').query()).toBe(null);
  });

  it('adds a generic camera that watches this printer', async () => {
    const settings = fakeSettings([]);
    await draw(settings);

    await page.getByRole('button', { name: 'Add camera' }).click();
    await userEvent.fill(page.getByLabelText('Name'), 'bed-cam');
    await page
      .getByRole('dialog')
      .getByRole('button', { name: 'Add camera' })
      .click();

    expect(settings.saved).toEqual([
      {
        name: 'bed-cam',
        type: 'generic',
        printer: PRINTER,
        snapshotUrl: '',
        streamUrl: '',
      },
    ]);
  });

  it('refuses a name the server would refuse, and one already taken', async () => {
    const settings = fakeSettings();
    await draw(settings);

    await page.getByRole('button', { name: 'Add camera' }).click();
    const submit = page
      .getByRole('dialog')
      .getByRole('button', { name: 'Add camera' });

    await userEvent.fill(page.getByLabelText('Name'), 'Bed Cam');
    await expect
      .element(page.getByText(/Use lowercase letters, digits and dashes/))
      .toBeVisible();
    await expect.element(submit).toBeDisabled();

    await userEvent.fill(page.getByLabelText('Name'), 'bed-cam');
    await expect
      .element(page.getByText('A camera already has this name.'))
      .toBeVisible();
    await expect.element(submit).toBeDisabled();
    expect(settings.saved).toEqual([]);
  });

  it('removes a camera only once the person confirms', async () => {
    const settings = fakeSettings([declaration('bed-cam', 'push', {})]);
    await draw(settings);

    await page.getByRole('button', { name: 'Remove' }).click();
    expect(settings.removed).toEqual([]);
    await page
      .getByRole('alertdialog')
      .getByRole('button', { name: 'Remove' })
      .click();

    expect(settings.removed).toEqual(['bed-cam']);
  });

  it('changes a camera in place, beside its picture', async () => {
    const settings = fakeSettings([
      declaration('sent-cam', 'core/generic', {}),
    ]);
    await draw(settings);

    const save = page.getByRole('button', { name: 'Save' });
    await expect.element(save).toBeDisabled();
    await userEvent.fill(
      page.getByLabelText('Snapshot address'),
      'http://192.168.1.42/snap.jpg',
    );
    await save.click();

    expect(settings.saved).toEqual([
      {
        name: 'sent-cam',
        type: 'core/generic',
        printer: PRINTER,
        snapshotUrl: 'http://192.168.1.42/snap.jpg',
        streamUrl: '',
        snapshotEvery: '',
        // Not changed here, so the camera keeps what it has.
        snapshotKeep: undefined,
      },
    ]);
  });

  it.each([
    ['generic', 'core/generic'],
    ["a module's", 'com.github.aux.acme.cams/buddy3d'],
  ])('sets how often a picture of %s camera is kept', async (_name, type) => {
    const settings = fakeSettings([declaration('bed-cam', type, {})]);
    await draw(settings);

    const every = page.getByRole('combobox', { name: 'Keep a picture' });
    await expect.element(every).toHaveTextContent('Never');
    await every.click();
    await page.getByRole('option', { name: 'Every 30 sec' }).click();
    await page.getByRole('button', { name: 'Save' }).click();

    expect(settings.saved.map((draft) => draft.snapshotEvery)).toEqual(['30s']);
  });

  it.each(['0', '0ns'])(
    'reads an interval of %s as no pictures',
    async (every) => {
      await draw(
        fakeSettings([
          declaration('bed-cam', 'push', { snapshot_every: every }),
        ]),
      );

      await expect
        .element(page.getByRole('combobox', { name: 'Keep a picture' }))
        .toHaveTextContent('Never');
    },
  );

  it('sets how often a picture is kept and when it is deleted', async () => {
    const settings = fakeSettings([declaration('bed-cam', 'push', {})]);
    await draw(settings);

    const keep = page.getByRole('combobox', { name: 'Delete the pictures' });
    await page.getByRole('combobox', { name: 'Keep a picture' }).click();
    await page.getByRole('option', { name: 'Every 30 sec' }).click();
    // What the server does for a camera that does not say.
    await expect.element(keep).toHaveTextContent('After 7 days');
    await keep.click();
    await page.getByRole('option', { name: 'After 1 day' }).click();
    await page.getByRole('button', { name: 'Save' }).click();

    expect(
      settings.saved.map(({ snapshotEvery, snapshotKeep }) => [
        snapshotEvery,
        snapshotKeep,
      ]),
    ).toEqual([['30s', '24h']]);
  });

  // The server deletes the pictures from before, so their age stays a choice.
  it('sets when the pictures go, for a camera that stores no new ones', async () => {
    const settings = fakeSettings([declaration('bed-cam', 'push', {})]);
    await draw(settings);

    await page.getByRole('combobox', { name: 'Delete the pictures' }).click();
    await page.getByRole('option', { name: 'Never', exact: true }).click();
    await page.getByRole('button', { name: 'Save' }).click();

    expect(
      settings.saved.map(({ snapshotEvery, snapshotKeep }) => [
        snapshotEvery,
        snapshotKeep,
      ]),
    ).toEqual([['', '0']]);
  });

  // The server deletes nothing for an age it cannot read. Without the setting
  // it would delete after a week.
  it('leaves an age it cannot write alone when something else is saved', async () => {
    const settings = fakeSettings([
      declaration('bed-cam', 'push', { snapshot_keep: 0 }),
    ]);
    await draw(settings);

    await expect
      .element(page.getByRole('combobox', { name: 'Delete the pictures' }))
      .toHaveTextContent('Never');
    await page.getByRole('combobox', { name: 'Keep a picture' }).click();
    await page.getByRole('option', { name: 'Every 30 sec' }).click();
    await page.getByRole('button', { name: 'Save' }).click();

    expect(
      settings.saved.map(({ snapshotEvery, snapshotKeep }) => [
        snapshotEvery,
        snapshotKeep,
      ]),
    ).toEqual([['30s', undefined]]);
  });

  it.each([
    ['0', 'Never'],
    ['72h', 'After 3 days'],
    ['36h', 'After 36h'],
  ])('shows an age of %s set elsewhere', async (held, shown) => {
    await draw(
      fakeSettings([
        declaration('bed-cam', 'push', {
          snapshot_every: '30s',
          snapshot_keep: held,
        }),
      ]),
    );

    await expect
      .element(page.getByRole('combobox', { name: 'Delete the pictures' }))
      .toHaveTextContent(shown);
    await expect
      .element(page.getByRole('button', { name: 'Save' }))
      .toBeDisabled();
  });

  // The camera API takes any text here, and the recorder refuses it later.
  it('corrects a text that is no interval, whatever it says', async () => {
    const settings = fakeSettings([
      declaration('bed-cam', 'push', { snapshot_every: 'never' }),
    ]);
    await draw(settings);

    const every = page.getByRole('combobox', { name: 'Keep a picture' });
    await expect.element(every).toHaveTextContent('Every never');
    await every.click();
    await page.getByRole('option', { name: 'Never', exact: true }).click();
    await expect.element(every).toHaveTextContent('Never');
    await page.getByRole('button', { name: 'Save' }).click();

    expect(settings.saved.map((draft) => draft.snapshotEvery)).toEqual(['']);
  });

  // A refused save reads the cameras again, which hands over a new object
  // that says the same.
  it('keeps everything typed after a refused save, for another try', async () => {
    const held = () =>
      declaration('bed-cam', 'core/generic', {
        snapshot_url: 'http://cam/old.jpg',
      });
    const { rerender } = await draw(fakeSettings([held()]));
    const address = page.getByLabelText('Snapshot address');
    const every = page.getByRole('combobox', { name: 'Keep a picture' });
    await userEvent.fill(address, 'http://cam/new.jpg');
    await every.click();
    await page.getByRole('option', { name: 'Every 30 sec' }).click();
    await page.getByRole('button', { name: 'Save' }).click();

    const again = fakeSettings([held()], {
      failed: 'save',
      error: NOT_WRITABLE,
    });
    await rerender({ settings: again });

    await expect.element(page.getByRole('alert')).toBeVisible();
    await expect.element(address).toHaveValue('http://cam/new.jpg');
    await expect.element(every).toHaveTextContent('Every 30 sec');
    await page.getByRole('button', { name: 'Save' }).click();
    expect(
      again.saved.map(({ snapshotUrl, snapshotEvery }) => [
        snapshotUrl,
        snapshotEvery,
      ]),
    ).toEqual([['http://cam/new.jpg', '30s']]);
  });

  // Another person's change came first. Half of the draft over it would save
  // something nobody chose.
  it.each([
    [
      'another person changed the interval',
      declaration('bed-cam', 'core/generic', { snapshot_every: '1m' }),
      'Every 1 min',
    ],
    [
      'the name now holds a camera of another type',
      declaration('bed-cam', 'core/mjpeg', { snapshot_every: '10s' }),
      'Every 10 sec',
    ],
  ])('starts the whole draft over when %s', async (_name, next, shown) => {
    const { rerender } = await draw(
      fakeSettings([
        declaration('bed-cam', 'core/generic', { snapshot_every: '10s' }),
      ]),
    );
    const address = page.getByLabelText('Snapshot address');
    const every = page.getByRole('combobox', { name: 'Keep a picture' });
    await userEvent.fill(address, 'http://cam/new.jpg');
    await every.click();
    await page.getByRole('option', { name: 'Every 30 sec' }).click();
    await expect.element(every).toHaveTextContent('Every 30 sec');

    await rerender({ settings: fakeSettings([next]) });

    await expect.element(every).toHaveTextContent(shown);
    await expect.element(address).toHaveValue('');
    await expect
      .element(page.getByRole('button', { name: 'Save' }))
      .toBeDisabled();
  });

  it('shows an interval set elsewhere, and turns it off', async () => {
    const settings = fakeSettings([
      declaration('bed-cam', 'push', { snapshot_every: '1m30s' }),
    ]);
    await draw(settings);

    const every = page.getByRole('combobox', { name: 'Keep a picture' });
    await expect.element(every).toHaveTextContent('Every 1m30s');
    await every.click();
    await page.getByRole('option', { name: 'Never' }).click();
    await page.getByRole('button', { name: 'Save' }).click();

    expect(settings.saved.map((draft) => draft.snapshotEvery)).toEqual(['']);
  });

  it('holds every control while a change is on its way', async () => {
    await draw(fakeSettings(CAMERAS, { pending: 'save' }));

    await expect
      .element(page.getByRole('button', { name: 'Add camera' }))
      .toBeDisabled();
    await expect
      .element(page.getByRole('button', { name: 'Remove' }).first())
      .toBeDisabled();
  });

  it('has no accessibility violations', async () => {
    const { container } = await draw();

    await expect.element(page.getByText('bed-cam')).toBeVisible();
    await expectNoViolations(container);
  });
});
