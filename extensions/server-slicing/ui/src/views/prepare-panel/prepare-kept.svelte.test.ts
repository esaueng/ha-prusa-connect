// The plate the workspace keeps in the browser: a reload, which opens the
// workspace again, puts back the parts the person left, where they left them.
import { page, userEvent } from 'vitest/browser';
import { describe, expect, it, vi } from 'vitest';
import { render } from 'vitest-browser-svelte';

import { readKeptPlate } from '../../plate/kept-plate';
import { type PlateShelf, plateShelfIn } from '../../plate/plate-shelf';
import { t } from '../../test/fakes';
import { OwnPresetServer } from '../../test/presets';
import type { PrepareApi } from './prepare-api';
import {
  charlie,
  henry,
  listing,
  modelFile,
  testPrepare,
  xl,
} from './prepare-fixtures';
import PreparePanel from './prepare-panel.svelte';

const status = () => page.getByTestId('plate-status');
const placeX = () => page.getByLabelText('Position X (mm)');
const objects = () => page.getByTestId('object-list');
/** The names in the object list, in its order. */
const names = () =>
  objects()
    .getByTestId('object-select')
    .elements()
    .map((one) => one.textContent.trim());
/** Selects the first object in the list, so the transform panel shows it. */
const selectFirst = async (): Promise<void> => {
  await objects().getByTestId('object-select').first().click();
};

const shelf = (): PlateShelf =>
  plateShelfIn(`prepare-kept-test-${crypto.randomUUID()}`, 'user:alice');

/** Opens the workspace on `source`, as the page does after a reload. */
const open = async (
  plates: PlateShelf,
  source?: string,
  read: PrepareApi['read'] = (ref) =>
    Promise.resolve(modelFile(ref.split('/').at(-1))),
  more: Partial<PrepareApi> = {},
) => {
  await page.viewport(1440, 900);
  const api: PrepareApi = {
    ...testPrepare,
    ownPresets: new OwnPresetServer(),
    read,
    plates,
    ...more,
  };
  return render(PreparePanel, {
    props: {
      api,
      hasSlicer: true,
      devices: [henry, charlie, xl],
      remember: listing(),
      ...(source === undefined ? {} : { source }),
      t,
    },
  });
};

/** Puts a file on the plate through the workspace's file picker. */
const pick = async (container: HTMLElement, file: File): Promise<void> => {
  const picker =
    container.querySelector<HTMLInputElement>('input[type="file"]');
  if (!picker) throw new Error('The workspace drew no file picker');
  await page.elementLocator(picker).upload(file);
};

/** The notices under the plate, as they read now. */
const noticeNow = (): string =>
  [...document.querySelectorAll('[data-part="plate-notice"]')]
    .map((one) => one.textContent)
    .join('\n');

/** Waits until the shelf holds a plate of `count` parts. */
const kept = async (plates: PlateShelf, count: number): Promise<void> => {
  await expect
    .poll(async () => readKeptPlate((await plates.read())?.plate)?.parts.length)
    .toBe(count);
};

/** Puts the one part at X = 80 mm and waits until the shelf holds that place. */
const moveTo80 = async (plates: PlateShelf): Promise<void> => {
  await placeX().fill('80');
  await userEvent.keyboard('{Enter}');
  await expect.element(placeX()).toHaveValue(80);
  await expect
    .poll(async () => readKeptPlate((await plates.read())?.plate)?.parts[0]?.x)
    .toBe(80);
};

describe('the plate kept between visits', () => {
  it('puts back a part after a reload, where it was moved to', async () => {
    const plates = shelf();
    const first = await open(plates, 'local:parts/bracket.stl');
    await expect.element(status()).toMatchTextContent('1 part');
    await moveTo80(plates);
    await first.unmount();

    // The page opens on its bare address, as the sidebar link opens it.
    await open(plates);
    await expect.element(status()).toMatchTextContent('1 part');
    expect(names()).toEqual(['bracket.stl']);
    await selectFirst();
    await expect.element(placeX()).toHaveValue(80);
    // Putting the plate back is not a step to undo.
    await expect
      .element(page.getByRole('button', { name: 'Undo' }))
      .toBeDisabled();
  });

  // A model's page lists the slices of the model by these.
  it('names the models of Storage it slices, after a reload too', async () => {
    const plates = shelf();
    const first = await open(plates, 'local:parts/bracket.stl');
    await expect.element(status()).toMatchTextContent('1 part');
    await kept(plates, 1);
    await first.unmount();

    const submit = vi.fn(testPrepare.submit);
    const second = await open(plates, undefined, undefined, { submit });
    await expect.element(status()).toMatchTextContent('1 part');
    // A file of this computer has no place in Storage to name.
    await pick(second.container, modelFile('own.stl'));
    await expect.element(status()).toMatchTextContent('2 parts');
    await page.getByRole('button', { name: 'Slice', exact: true }).click();

    await expect.poll(() => submit.mock.calls.length).toBe(1);
    expect(submit.mock.calls[0]?.[0].models).toEqual([
      { storage: 'local', path: 'parts/bracket.stl' },
    ]);
  });

  it('puts back the plate once, with its changes, when the page opens on the same model again', async () => {
    const plates = shelf();
    const first = await open(plates, 'local:parts/bracket.stl');
    await expect.element(status()).toMatchTextContent('1 part');
    await moveTo80(plates);
    await first.unmount();

    await open(plates, 'local:parts/bracket.stl');
    await expect.element(status()).toMatchTextContent('1 part');
    expect(names()).toEqual(['bracket.stl']);
    await selectFirst();
    await expect.element(placeX()).toHaveValue(80);
  });

  /** Leaves a bracket on the plate, then opens the page on another model. */
  const openAnother = async (read?: PrepareApi['read']) => {
    const plates = shelf();
    const first = await open(plates, 'local:parts/bracket.stl');
    await expect.element(status()).toMatchTextContent('1 part');
    await kept(plates, 1);
    await first.unmount();
    await open(plates, 'local:parts/clip.stl', read);
    await expect
      .element(page.getByRole('dialog', { name: 'Open clip.stl' }))
      .toMatchTextContent('still holds 1 part');
    // The plate is back before the answer.
    expect(names()).toEqual(['bracket.stl']);
    return plates;
  };

  it('asks before another model joins the kept plate, and adds it', async () => {
    const plates = await openAnother();
    await page.getByRole('button', { name: 'Add to the plate' }).click();
    await expect.element(status()).toMatchTextContent('2 parts');
    expect(names()).toEqual(['bracket.stl', 'clip.stl']);
    await kept(plates, 2);
  });

  it('starts a new plate with the model, which Undo takes back', async () => {
    await openAnother();
    await page.getByRole('button', { name: 'Start a new plate' }).click();
    await expect.poll(names).toEqual(['clip.stl']);
    await userEvent.keyboard('{Control>}z{/Control}');
    await userEvent.keyboard('{Control>}z{/Control}');
    await expect.poll(names).toEqual(['bracket.stl']);
  });

  it.each([
    ['is gone', () => Promise.reject(new Error('not found'))],
    [
      'cannot be read',
      () => Promise.resolve(new File(['no mesh'], 'clip.stl')),
    ],
  ])(
    'keeps the plate when the model of the new one %s',
    async (_how, read: PrepareApi['read']) => {
      const plates = await openAnother(read);
      await page.getByRole('button', { name: 'Start a new plate' }).click();
      await expect.element(page.getByTestId('file-faults')).toBeVisible();
      expect(names()).toEqual(['bracket.stl']);
      await kept(plates, 1);
    },
  );

  it('leaves the kept plate alone when the question is closed', async () => {
    await openAnother();
    await userEvent.keyboard('{Escape}');
    await expect.element(page.getByRole('dialog')).not.toBeInTheDocument();
    expect(names()).toEqual(['bracket.stl']);
  });

  it('keeps an emptied plate empty', async () => {
    const plates = shelf();
    const first = await open(plates, 'local:parts/bracket.stl');
    await expect.element(status()).toMatchTextContent('1 part');
    await kept(plates, 1);
    await selectFirst();
    await userEvent.keyboard('{Delete}');
    await expect.element(status()).toMatchTextContent('0 parts');
    await kept(plates, 0);
    await first.unmount();

    await open(plates);
    await expect.element(status()).toMatchTextContent('0 parts');
  });

  it('keeps an emptied plate empty when the page opens on the same model again', async () => {
    const plates = shelf();
    const first = await open(plates, 'local:parts/bracket.stl');
    await expect.element(status()).toMatchTextContent('1 part');
    await kept(plates, 1);
    await selectFirst();
    await userEvent.keyboard('{Delete}');
    await expect.element(status()).toMatchTextContent('0 parts');
    await kept(plates, 0);
    await first.unmount();

    let reads = 0;
    await open(plates, 'local:parts/bracket.stl', (ref) => {
      reads += 1;
      return Promise.resolve(modelFile(ref.split('/').at(-1)));
    });
    await expect.element(status()).toMatchTextContent('0 parts');
    await new Promise((resolve) => setTimeout(resolve, 600));
    expect(reads).toBe(0);
    await expect.element(status()).toMatchTextContent('0 parts');
  });

  it('says the plate is not kept after a model opens on a shelf it could not read', async () => {
    const broken: PlateShelf = {
      read: () => Promise.reject(new Error('the database is busy')),
      write: () => Promise.reject(new Error('the database is busy')),
    };
    await open(broken, 'local:parts/bracket.stl');
    await expect.element(status()).toMatchTextContent('1 part');
    await new Promise((resolve) => setTimeout(resolve, 600));
    expect(noticeNow()).toContain('This browser could not keep the plate');
  });

  it('reads the model again when its read failed after the person added a file', async () => {
    const plates = shelf();
    // The person adds a file while the kept plate is still read, and then
    // the model fails to arrive.
    let release: () => void = () => undefined;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    const slow: PlateShelf = {
      read: async () => {
        await held;
        return plates.read();
      },
      write: (plate, meshes) => plates.write(plate, meshes),
    };
    const first = await open(slow, 'local:parts/bracket.stl', () =>
      Promise.reject(new Error('Storage is offline')),
    );
    await pick(first.container, modelFile('clip.stl'));
    await expect.element(status()).toMatchTextContent('1 part');
    release();
    await kept(plates, 1);
    await selectFirst();
    await userEvent.keyboard('{Delete}');
    await expect.element(status()).toMatchTextContent('0 parts');
    await kept(plates, 0);
    await first.unmount();

    await open(plates, 'local:parts/bracket.stl');
    await expect.element(status()).toMatchTextContent('1 part');
    expect(names()).toEqual(['bracket.stl']);
  });

  it('reads the model again when the kept plate came after the person changed the plate', async () => {
    const plates = shelf();
    const first = await open(plates, 'local:parts/bracket.stl');
    await expect.element(status()).toMatchTextContent('1 part');
    await kept(plates, 1);
    await first.unmount();

    // The kept plate is read only once the person added and removed a file.
    let release: () => void = () => undefined;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    const slow: PlateShelf = {
      read: async () => {
        await held;
        return plates.read();
      },
      write: (plate, meshes) => plates.write(plate, meshes),
    };
    const second = await open(slow, 'local:parts/bracket.stl');
    await pick(second.container, modelFile('clip.stl'));
    await expect.element(status()).toMatchTextContent('1 part');
    await selectFirst();
    await userEvent.keyboard('{Delete}');
    await expect.element(status()).toMatchTextContent('0 parts');
    release();
    await kept(plates, 0);
    await new Promise((resolve) => setTimeout(resolve, 600));
    await second.unmount();

    await open(plates, 'local:parts/bracket.stl');
    await expect.element(status()).toMatchTextContent('1 part');
    expect(names()).toEqual(['bracket.stl']);
  });

  it('says the plate is not kept when a write fails after another notice', async () => {
    const plates = shelf();
    let failing = false;
    const flaky: PlateShelf = {
      read: () => plates.read(),
      write: (plate, meshes) =>
        failing
          ? Promise.reject(new Error('the disk is full'))
          : plates.write(plate, meshes),
    };
    await open(flaky, 'local:parts/bracket.stl');
    await expect.element(status()).toMatchTextContent('1 part');
    await kept(plates, 1);
    failing = true;
    await selectFirst();
    await page.getByRole('button', { name: 'Arrange' }).click();
    await page.getByRole('menuitem', { name: 'Add a copy' }).click();
    await expect.element(status()).toMatchTextContent('2 parts');
    await expect
      .poll(noticeNow)
      .toContain('This browser could not keep the plate');
  });

  it('says the plate is not kept when a write fails after the plate was saved', async () => {
    const plates = shelf();
    let failing = false;
    const flaky: PlateShelf = {
      read: () => plates.read(),
      write: (plate, meshes) =>
        failing
          ? Promise.reject(new Error('the disk is full'))
          : plates.write(plate, meshes),
    };
    await open(flaky, 'local:parts/bracket.stl');
    await expect.element(status()).toMatchTextContent('1 part');
    await kept(plates, 1);
    await page
      .getByRole('button', { name: 'More ways to finish the plate' })
      .click();
    await page.getByRole('menuitem', { name: 'Save positioned STL' }).click();
    await expect.poll(noticeNow).toContain('Saved the plate to');
    failing = true;
    await selectFirst();
    await page.getByRole('button', { name: 'Arrange' }).click();
    await page.getByRole('menuitem', { name: 'Add a copy' }).click();
    await expect.element(status()).toMatchTextContent('2 parts');
    await expect
      .poll(noticeNow)
      .toContain('This browser could not keep the plate');
  });

  it('shows the whole not-kept warning on a narrow screen beside a long saved path', async () => {
    const plates = shelf();
    let failing = false;
    const flaky: PlateShelf = {
      read: () => plates.read(),
      write: (plate, meshes) =>
        failing
          ? Promise.reject(new Error('the disk is full'))
          : plates.write(plate, meshes),
    };
    // The storage answers a path with no place to break it.
    await open(flaky, 'local:parts/bracket.stl', undefined, {
      save: () => Promise.resolve(`${'a'.repeat(110)}.stl`),
    });
    await expect.element(status()).toMatchTextContent('1 part');
    await kept(plates, 1);
    await page.viewport(360, 800);
    await page
      .getByRole('button', { name: 'More ways to finish the plate' })
      .click();
    await page.getByRole('menuitem', { name: 'Save positioned STL' }).click();
    await expect.poll(noticeNow).toContain('Saved the plate to');
    failing = true;
    // Over a narrow plate the list opens when it is asked for.
    await page.getByTestId('objects-toggle').click();
    await selectFirst();
    await page.getByTestId('objects-toggle').click();
    await page.getByRole('button', { name: 'Arrange' }).click();
    await page.getByRole('menuitem', { name: 'Add a copy' }).click();
    await expect
      .poll(noticeNow)
      .toContain('This browser could not keep the plate');
    for (const notice of document.querySelectorAll(
      '[data-part="plate-notice"]',
    )) {
      const area = notice.closest('.notes')?.getBoundingClientRect();
      const box = notice.getBoundingClientRect();
      if (!area) throw new Error('The notice is outside the notes');
      expect(box.left).toBeGreaterThanOrEqual(area.left - 0.5);
      expect(box.right).toBeLessThanOrEqual(area.right + 0.5);
    }
  });

  it('writes nothing over the kept plate when the shelf could not be read', async () => {
    const plates = shelf();
    const first = await open(plates, 'local:parts/bracket.stl');
    await expect.element(status()).toMatchTextContent('1 part');
    await kept(plates, 1);
    await first.unmount();

    // The next visit fails to read the shelf once.
    let failed = false;
    const flaky: PlateShelf = {
      read: () => {
        if (failed) return plates.read();
        failed = true;
        return Promise.reject(new Error('the database is busy'));
      },
      write: (plate, meshes) => plates.write(plate, meshes),
    };
    const second = await open(flaky);
    await expect.element(status()).toMatchTextContent('0 parts');
    await expect
      .poll(noticeNow)
      .toContain('This browser could not keep the plate');
    await new Promise((resolve) => setTimeout(resolve, 600));
    await kept(plates, 1);
    await second.unmount();
  });

  it('reads the model again when the page closed while it was still read', async () => {
    const plates = shelf();
    // The model never arrives on the first visit.
    const first = await open(
      plates,
      'local:parts/bracket.stl',
      () => new Promise<File>(() => undefined),
    );
    await new Promise((resolve) => setTimeout(resolve, 600));
    await first.unmount();

    await open(plates, 'local:parts/bracket.stl');
    await expect.element(status()).toMatchTextContent('1 part');
  });
});
