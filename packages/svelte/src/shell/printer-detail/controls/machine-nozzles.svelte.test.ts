import { describe, expect, it, vi } from 'vitest';
import { page } from 'vitest/browser';
import { render } from 'vitest-browser-svelte';

import type { ToolReading } from '../../../domain';
import { expectNoViolations } from '../../../test/axe';
import { expectTablesFit } from '../../../test/table-fit';
import MachineNozzles from './machine-nozzles.svelte';

const head = (index: number): ToolReading => ({
  index,
  active: index === 0,
  temperature: 215,
  target: 215,
  features: { diameter: 0.4, highFlow: false, hardened: true },
});

const props = (onCommand = vi.fn()) => ({
  resolve: () => ({ kind: 'available' as const }),
  busy: false,
  onCommand,
  heads: [head(0), head(1)],
});

describe('MachineNozzles', () => {
  it('fits its pane in every window', async () => {
    const { container } = await render(MachineNozzles, { props: props() });

    await expectTablesFit(container);
  });

  // A list where the table has no room, with each control in one place.
  it.each([
    [360, 'list'],
    [600, 'table'],
  ] as const)(
    'sets a nozzle in a window of %i, from a %s',
    async (width, role) => {
      await page.viewport(width, 900);
      const onCommand = vi.fn();
      const { container } = await render(MachineNozzles, {
        props: props(onCommand),
      });
      const shown = page.getByRole(role);
      await expect.element(shown).toBeVisible();
      await expect
        .element(page.getByRole(role === 'list' ? 'table' : 'list'))
        .not.toBeInTheDocument();
      await expect.element(shown.getByText('Tool 2')).toBeVisible();
      await expect
        .element(page.getByRole('combobox', { name: 'Tool 2 nozzle diameter' }))
        .toBeVisible();

      const group = page.getByRole('group', {
        name: 'Tool 2 high flow nozzle',
      });
      const [off, on] = group.getByRole('radio').elements();
      // The two are side by side.
      expect(off!.getBoundingClientRect().top).toBe(
        on!.getBoundingClientRect().top,
      );
      await group.getByRole('radio', { name: 'On' }).click();
      expect(onCommand).toHaveBeenCalledWith(
        'core.command.set_tool_high_flow',
        { high_flow: 'true', tool: '1' },
      );
      await expectNoViolations(container);
    },
  );
});
