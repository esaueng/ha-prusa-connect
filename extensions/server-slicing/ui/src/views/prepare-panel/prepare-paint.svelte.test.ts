// The Paint tool on the build plate, driven as a person drives it: a stroke
// of the brush on the model in the 3D view, Undo, a turn of the model, and
// the project the plate is sliced as.
import { page, userEvent } from 'vitest/browser';
import { describe, expect, it, vi } from 'vitest';
import { render } from 'vitest-browser-svelte';

import { BoxGeometry } from 'three';

import { Plate } from '../../plate/plate.svelte';
import { makeProject } from '../../plate/project-3mf';
import { writeZip } from '../../plate/zip-writer';
import { t } from '../../test/fakes';
import { OwnPresetServer } from '../../test/presets';
import { ThreeMFArchive } from './three-mf-archive';
import type { PrepareApi } from './prepare-api';
import {
  bed,
  charlie,
  henry,
  memory,
  testPrepare,
  xl,
} from './prepare-fixtures';
import PreparePanel from './prepare-panel.svelte';

const recording = () => ({
  ...testPrepare,
  ownPresets: new OwnPresetServer(),
  save: vi.fn(testPrepare.save),
  submit: vi.fn(testPrepare.submit),
});

const canvas = () =>
  page.getByLabelText('3D build plate view').element() as HTMLCanvasElement;

/**
 * A place on the canvas where the pointer is over the model: the view marks
 * the canvas with `data-hover` while it is. The places are tried on a grid,
 * from the middle out.
 */
const overModel = (): { x: number; y: number } => {
  const view = canvas();
  const box = view.getBoundingClientRect();
  const places: { x: number; y: number }[] = [];
  for (let row = 0.2; row <= 0.8; row += 0.02)
    for (let column = 0.2; column <= 0.8; column += 0.02)
      places.push({ x: box.width * column, y: box.height * row });
  places.sort(
    (a, b) =>
      Math.hypot(a.x - box.width / 2, a.y - box.height / 2) -
      Math.hypot(b.x - box.width / 2, b.y - box.height / 2),
  );
  for (const place of places) {
    view.dispatchEvent(
      new PointerEvent('pointermove', {
        clientX: box.left + place.x,
        clientY: box.top + place.y,
        bubbles: true,
        isPrimary: true,
      }),
    );
    if (view.dataset.hover === 'paint') return place;
  }
  throw new Error('the pointer found no model on the canvas');
};

const painted = () => page.getByTestId('object-painted');

const modelOf = async (blob: Blob): Promise<string> => {
  const archive = new ThreeMFArchive(new Uint8Array(await blob.arrayBuffer()));
  return new TextDecoder().decode(await archive.read('3D/3dmodel.model'));
};

/**
 * A project of one cube placed through a mirror, painted with a split of two
 * sides whose rest is painted two ways, which no subdivision of the mirrored
 * corners follows.
 */
const mirroredProject = async (): Promise<File> => {
  const plate = new Plate(() => bed);
  plate.add(
    {
      parts: [{ geometry: new BoxGeometry(20, 20, 20).toNonIndexed() }],
      preservePlacement: false,
    },
    'cube.stl',
  );
  plate.paint(plate.parts[0]?.id ?? '', 'supports', new Map([[0, '4486']]));
  const archive = new ThreeMFArchive(
    new Uint8Array(await (await makeProject(plate.parts)).arrayBuffer()),
  );
  const entries = [];
  for (const name of [
    '[Content_Types].xml',
    '_rels/.rels',
    '3D/3dmodel.model',
    'Metadata/Slic3r_PE_model.config',
  ]) {
    let data = await archive.read(name);
    if (!data) continue;
    if (name === '3D/3dmodel.model')
      data = new TextEncoder().encode(
        new TextDecoder()
          .decode(data)
          .replace(/(<item [^>]*transform=")(\S+)/u, '$1-$2'),
      );
    entries.push({ name, data: [new Uint8Array(data)] });
  }
  return new File([await writeZip(entries)], 'mirrored.3mf');
};

const drop = (file: File): void => {
  const dataTransfer = new DataTransfer();
  dataTransfer.items.add(file);
  canvas().dispatchEvent(
    new DragEvent('drop', { bubbles: true, dataTransfer }),
  );
};

describe('the Paint tool', () => {
  it('paints the model with a stroke, takes it back with Undo, and keeps it through a turn', async () => {
    await page.viewport(1440, 900);
    const api = recording();
    await render(PreparePanel, {
      props: {
        api: api as PrepareApi,
        hasSlicer: true,
        devices: [henry, charlie, xl],
        remember: memory(),
        source: 'local:parts/bracket.stl',
        t,
      },
    });
    await expect
      .element(page.getByTestId('plate-status'))
      .toMatchTextContent('1 part');

    await page.getByRole('radio', { name: 'Paint' }).click();
    await expect.element(page.getByTestId('paint-panel')).toBeVisible();
    await expect.element(painted()).not.toBeInTheDocument();

    const start = overModel();
    await userEvent.dragAndDrop(
      page.getByLabelText('3D build plate view'),
      page.getByLabelText('3D build plate view'),
      {
        sourcePosition: start,
        targetPosition: { x: start.x + 6, y: start.y + 4 },
      },
    );
    await expect.element(painted()).toBeVisible();
    await expect
      .element(page.getByRole('button', { name: 'Clear the painting' }))
      .toBeEnabled();

    // Undo takes the stroke back, and the stroke made again stays through a
    // quarter turn of the model.
    await userEvent.keyboard('{Control>}z{/Control}');
    await expect.element(painted()).not.toBeInTheDocument();
    await userEvent.dragAndDrop(
      page.getByLabelText('3D build plate view'),
      page.getByLabelText('3D build plate view'),
      {
        sourcePosition: start,
        targetPosition: { x: start.x + 6, y: start.y + 4 },
      },
    );
    await expect.element(painted()).toBeVisible();
    await page.getByRole('radio', { name: 'Move' }).click();
    await userEvent.keyboard('r');
    await expect.element(painted()).toBeVisible();

    // The plate is sliced with the painting on the model's triangles.
    await page
      .getByRole('button', { name: 'More ways to finish the plate' })
      .click();
    await page.getByRole('menuitem', { name: 'Slice only' }).click();
    await expect.poll(() => api.save.mock.calls.length).toBe(1);
    const body = api.save.mock.calls[0]?.[2];
    if (!body) throw new Error('No project was saved');
    const model = await modelOf(body);
    expect(model).toMatch(
      /<triangle [^>]*slic3rpe:custom_supports="[0-9A-F]+"/u,
    );
    expect(model).not.toContain('slic3rpe:custom_seam');

    // The slice opens the Preview once its job is done, which can be after
    // the project was saved; the plate's keys wait for the plate again.
    await expect
      .element(page.getByRole('radio', { name: /Preview/u }))
      .toHaveAttribute('aria-checked', 'true');
    await page.getByRole('radio', { name: 'Prepare' }).click();

    // Clear takes the painting off, as one more step of Undo.
    await page.getByRole('radio', { name: 'Paint' }).click();
    await page.getByRole('button', { name: 'Clear the painting' }).click();
    await expect.element(painted()).not.toBeInTheDocument();
    await userEvent.keyboard('{Control>}z{/Control}');
    await expect.element(painted()).toBeVisible();
  });

  it('keeps nothing of a stroke that Undo ran in the middle of', async () => {
    await page.viewport(1440, 900);
    await render(PreparePanel, {
      props: {
        api: recording() as PrepareApi,
        hasSlicer: true,
        devices: [henry, charlie, xl],
        remember: memory(),
        source: 'local:parts/bracket.stl',
        t,
      },
    });
    await expect
      .element(page.getByTestId('plate-status'))
      .toMatchTextContent('1 part');
    await page.getByRole('radio', { name: 'Paint' }).click();
    const start = overModel();
    await userEvent.dragAndDrop(
      page.getByLabelText('3D build plate view'),
      page.getByLabelText('3D build plate view'),
      {
        sourcePosition: start,
        targetPosition: { x: start.x + 6, y: start.y + 4 },
      },
    );
    await expect.element(painted()).toBeVisible();

    // A second stroke is pressed and moved, Undo takes the first one back
    // while the button is still down, and the stroke is let go after it.
    const view = canvas();
    const box = view.getBoundingClientRect();
    const pointer = (type: string, dx: number) =>
      view.dispatchEvent(
        new PointerEvent(type, {
          clientX: box.left + start.x + dx,
          clientY: box.top + start.y,
          pointerId: 1,
          button: 0,
          buttons: 1,
          isPrimary: true,
          bubbles: true,
        }),
      );
    pointer('pointerdown', 0);
    pointer('pointermove', 3);
    await userEvent.keyboard('{Control>}z{/Control}');
    await expect.element(painted()).not.toBeInTheDocument();
    pointer('pointermove', 6);
    pointer('pointerup', 6);
    pointer('lostpointercapture', 6);
    await new Promise((done) => setTimeout(done, 200));
    await expect.element(painted()).not.toBeInTheDocument();
  });

  it('says so when a mirror removed the painting of an object it opened', async () => {
    await page.viewport(1440, 900);
    await render(PreparePanel, {
      props: {
        api: recording() as PrepareApi,
        hasSlicer: true,
        devices: [henry, charlie, xl],
        remember: memory(),
        t,
      },
    });
    drop(await mirroredProject());
    await expect
      .element(page.getByTestId('plate-status'))
      .toMatchTextContent('1 part');
    await expect
      .element(
        page.getByText(
          /^mirrored\.3mf: Mirroring removed the support or seam painting of 1 object/u,
        ),
      )
      .toBeVisible();
    await page.getByRole('radio', { name: 'Paint' }).click();
    await expect.element(painted()).not.toBeInTheDocument();
  });

  it('marks a slice out of date when the model is painted after it', async () => {
    await page.viewport(1440, 900);
    await render(PreparePanel, {
      props: {
        api: recording() as PrepareApi,
        hasSlicer: true,
        devices: [henry, charlie, xl],
        remember: memory(),
        source: 'local:parts/bracket.stl',
        t,
      },
    });
    await expect
      .element(page.getByTestId('plate-status'))
      .toMatchTextContent('1 part');
    await page
      .getByRole('button', { name: 'More ways to finish the plate' })
      .click();
    await page.getByRole('menuitem', { name: 'Slice only' }).click();
    const preview = page.getByRole('radio', { name: /Preview/u });
    await expect.element(preview).toBeEnabled();
    await page.getByRole('radio', { name: 'Prepare' }).click();
    await expect.element(preview).not.toHaveAccessibleDescription(/changed/u);

    await page.getByRole('radio', { name: 'Paint' }).click();
    await page.getByRole('radio', { name: 'Seam' }).click();
    const start = overModel();
    await userEvent.dragAndDrop(
      page.getByLabelText('3D build plate view'),
      page.getByLabelText('3D build plate view'),
      { sourcePosition: start, targetPosition: start },
    );
    await expect.element(painted()).toBeVisible();
    await expect.element(preview).toHaveAccessibleDescription(/changed/u);
  });
});
