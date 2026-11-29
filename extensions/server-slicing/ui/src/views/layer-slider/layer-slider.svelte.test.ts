// The layer slider: its keys, its wheel, its pointer and what it says to a
// screen reader.
import { userEvent, page } from 'vitest/browser';
import { describe, expect, it, vi } from 'vitest';
import { render } from 'vitest-browser-svelte';

import { t } from '../../test/fakes';
import LayerSlider from './layer-slider.svelte';

const setup = async (bottom = 0, top = 99, count = 100) => {
  const changes: [number, number][] = [];
  const state = { bottom, top };
  const screen = await render(LayerSlider, {
    props: {
      count,
      bottom,
      top,
      zOf: (layer: number) => 0.2 + layer * 0.2,
      t,
      onChange: (next: number, high: number) => {
        changes.push([next, high]);
        state.bottom = next;
        state.top = high;
        void screen.rerender({ bottom: next, top: high });
      },
    },
  });
  // The slider fills the height of its box, as it does at the edge of the view.
  screen.container.style.blockSize = '400px';
  return { changes, state };
};

const topHandle = () => page.getByRole('slider', { name: 'Top layer' });
const bottomHandle = () => page.getByRole('slider', { name: 'Bottom layer' });

describe('the layer slider', () => {
  it('names each handle and says its layer and height', async () => {
    await setup(0, 59);
    await expect.element(topHandle()).toHaveAttribute('aria-valuenow', '60');
    await expect
      .element(topHandle())
      .toHaveAttribute('aria-valuetext', 'Layer 60 of 100, 12.00 mm');
    await expect
      .element(topHandle())
      .toHaveAttribute('aria-orientation', 'vertical');
    await expect.element(bottomHandle()).toHaveAttribute('aria-valuenow', '1');
  });

  it('moves one layer with an arrow, ten with Shift, and to the ends with Home and End', async () => {
    const { state } = await setup(0, 50);
    topHandle().element().focus();
    await userEvent.keyboard('{ArrowUp}');
    expect(state.top).toBe(51);
    await userEvent.keyboard('{ArrowDown}{ArrowDown}');
    expect(state.top).toBe(49);
    await userEvent.keyboard('{Shift>}{ArrowUp}{/Shift}');
    expect(state.top).toBe(59);
    await userEvent.keyboard('{PageDown}');
    expect(state.top).toBe(49);
    await userEvent.keyboard('{End}');
    expect(state.top).toBe(99);

    bottomHandle().element().focus();
    await userEvent.keyboard('{Shift>}{ArrowUp}{/Shift}');
    expect(state.bottom).toBe(10);
    await userEvent.keyboard('{End}');
    // The bottom handle stops at the top one.
    expect(state.bottom).toBe(99);
    await userEvent.keyboard('{Home}');
    expect(state.bottom).toBe(0);
    topHandle().element().focus();
    await userEvent.keyboard('{Home}');
    expect(state.top).toBe(0);
  });

  it('keeps the handles apart and does not report a move that changes nothing', async () => {
    const { changes } = await setup(20, 20);
    topHandle().element().focus();
    await userEvent.keyboard('{ArrowDown}');
    bottomHandle().element().focus();
    await userEvent.keyboard('{ArrowUp}');
    expect(changes).toEqual([]);
  });

  it('steps the top layer with the wheel, and the focused handle', async () => {
    const { state } = await setup(0, 50);
    const slider = page.getByTestId('layer-slider').element();
    const turn = (deltaY: number, shiftKey = false): boolean =>
      slider.dispatchEvent(
        new WheelEvent('wheel', {
          deltaY,
          shiftKey,
          bubbles: true,
          cancelable: true,
        }),
      );
    // A turn the slider takes does not scroll the page.
    expect(turn(-100)).toBe(false);
    expect(state.top).toBe(51);
    turn(100, true);
    expect(state.top).toBe(41);
    bottomHandle().element().focus();
    turn(-100);
    expect(state.bottom).toBe(1);
  });

  it('moves the nearer handle to where the track is pressed', async () => {
    await page.viewport(800, 600);
    const { state } = await setup(0, 99);
    const track = page.getByTestId('layer-slider').element().firstElementChild;
    expect(track).toBeInstanceOf(HTMLElement);
    if (!(track instanceof HTMLElement)) return;
    const box = track.getBoundingClientRect();
    const press = (type: string, y: number): void => {
      track.dispatchEvent(
        new PointerEvent(type, {
          bubbles: true,
          button: 0,
          pointerId: 1,
          clientX: box.left + box.width / 2,
          clientY: y,
        }),
      );
    };
    vi.spyOn(track, 'setPointerCapture').mockImplementation(() => undefined);
    // A press near the bottom moves the bottom handle.
    press('pointerdown', box.bottom - box.height * 0.1);
    press('pointerup', box.bottom - box.height * 0.1);
    expect(state.bottom).toBe(10);
    expect(state.top).toBe(99);
    // A drag from near the top moves the top handle with the pointer.
    press('pointerdown', box.top + box.height * 0.1);
    press('pointermove', box.top + box.height * 0.5);
    press('pointerup', box.top + box.height * 0.5);
    expect(state.top).toBe(50);
    await expect.element(topHandle()).toHaveFocus();
  });

  it('takes no keys when the print has one layer', async () => {
    const { changes } = await setup(0, 0, 1);
    await expect.element(topHandle()).toHaveAttribute('tabindex', '-1');
    await expect.element(topHandle()).toHaveAttribute('aria-disabled', 'true');
    expect(changes).toEqual([]);
  });

  it('leaves no listener behind when it is removed', async () => {
    const added = vi.spyOn(EventTarget.prototype, 'addEventListener');
    const removed = vi.spyOn(EventTarget.prototype, 'removeEventListener');
    for (let round = 0; round < 5; round += 1) {
      const screen = await render(LayerSlider, {
        props: {
          count: 10,
          bottom: 0,
          top: 9,
          zOf: () => 0,
          t,
          onChange: () => undefined,
        },
      });
      await screen.unmount();
    }
    const count = (spy: typeof added, type: string): number =>
      spy.mock.calls.filter(([name]) => name === type).length;
    for (const type of ['wheel', 'pointerdown', 'pointermove', 'pointerup'])
      expect(count(removed, type)).toBe(count(added, type));
    vi.restoreAllMocks();
  });
});
