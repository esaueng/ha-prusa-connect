import { describe, expect, it, vi } from 'vitest';
import { page } from 'vitest/browser';
import { render } from 'vitest-browser-svelte';

import { t } from '../../test/fakes';
import { storedModels, testPrepare } from '../prepare-panel/prepare-fixtures';
import StoragePicker from './storage-picker.svelte';

const open = async (more: Partial<typeof testPrepare> = {}) => {
  const onAdd = vi.fn<(refs: string[]) => void>();
  const onClose = vi.fn();
  const api = {
    sources: vi.fn(more.sources ?? testPrepare.sources),
    browse: vi.fn(more.browse ?? testPrepare.browse),
  };
  await render(StoragePicker, { props: { api, t, onAdd, onClose } });
  return { api, onAdd, onClose };
};

const names = (): string[] =>
  page
    .getByTestId('stored-model')
    .elements()
    .map((one) => one.querySelector('.font-medium')?.textContent ?? '');

describe('adding models from Storage', () => {
  it('lists the folders first and then the models, and adds those chosen', async () => {
    const { onAdd } = await open();
    await expect.element(page.getByTestId('stored-folder')).toBeVisible();
    expect(names()).toEqual(['clip.stl', 'housing.step']);
    const add = page.getByRole('button', { name: 'Add', exact: true });
    await expect.element(add).toBeDisabled();

    await page.getByRole('checkbox', { name: /housing\.step/u }).click();
    await page.getByRole('checkbox', { name: /clip\.stl/u }).click();
    await page.getByRole('button', { name: 'Add 2 models' }).click();
    expect(onAdd).toHaveBeenCalledWith([
      'local:housing.step',
      'local:clip.stl',
    ]);
  });

  it('opens a folder, leads back out of it and chooses nothing across them', async () => {
    const { api, onAdd } = await open();
    await page.getByRole('checkbox', { name: /clip\.stl/u }).click();
    await page.getByRole('button', { name: 'Brackets' }).click();
    await expect.poll(names).toEqual(['hinge.stl']);
    expect(api.browse).toHaveBeenLastCalledWith(
      'local',
      'Brackets',
      expect.any(AbortSignal),
    );
    await page.getByRole('checkbox', { name: /hinge\.stl/u }).click();
    await page.getByRole('button', { name: 'Add 1 model' }).click();
    expect(onAdd).toHaveBeenCalledWith(['local:Brackets/hinge.stl']);

    await page.getByRole('button', { name: 'Local files' }).click();
    await expect.poll(names).toEqual(['clip.stl', 'housing.step']);
  });

  it('adds one model at a double click', async () => {
    const { onAdd } = await open();
    await page.getByText('clip.stl').dblClick();
    expect(onAdd).toHaveBeenCalledTimes(1);
    expect(onAdd).toHaveBeenCalledWith(['local:clip.stl']);
  });

  it('finds a model of the folder by a part of its name', async () => {
    await open();
    await expect.poll(names).toHaveLength(2);
    await page.getByRole('searchbox').fill('HOUS');
    await expect.poll(names).toEqual(['housing.step']);
    await page.getByRole('searchbox').fill('gear');
    await expect.element(page.getByText('No model matches')).toBeVisible();
  });

  it('says so for a folder with no model', async () => {
    await open({ browse: () => Promise.resolve([]) });
    await expect.element(page.getByText('No models here')).toBeVisible();
  });

  it('shows why a folder could not be read', async () => {
    await open({ browse: () => Promise.reject(new Error('disk is away')) });
    await expect
      .element(page.getByText('The folder could not be read.'))
      .toBeVisible();
    await expect.element(page.getByRole('alert')).toBeVisible();
  });

  it('chooses between storages when there is more than one', async () => {
    const { api } = await open({
      sources: () =>
        Promise.resolve([
          { name: 'local', label: 'Local files' },
          { name: 'nas', label: 'Workshop NAS' },
        ]),
      browse: (storage) =>
        Promise.resolve(storage === 'nas' ? [] : storedModels('')),
    });
    await expect.poll(names).toHaveLength(2);
    await page.getByRole('combobox', { name: 'Storage' }).click();
    await page.getByRole('option', { name: 'Workshop NAS' }).click();
    await expect.element(page.getByText('No models here')).toBeVisible();
    expect(api.browse).toHaveBeenLastCalledWith(
      'nas',
      '',
      expect.any(AbortSignal),
    );
  });
});
