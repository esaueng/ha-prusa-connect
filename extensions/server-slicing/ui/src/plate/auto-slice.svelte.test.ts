import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { Job } from '../api';
import {
  placedJob,
  slicedJob,
  testPrepare,
} from '../views/prepare-panel/prepare-fixtures';
import type { PrepareApi } from '../views/prepare-panel/prepare-api';
import { AUTO_SLICE_MS, AutoSlice } from './auto-slice.svelte';
import { PlateFlow, type PlateInput, signatureOf } from './plate-flow.svelte';

const SELECTION = {
  printer: 'vendor:Prusa CORE One HF0.4 nozzle',
  print: 'vendor:0.20mm SPEED @COREONE',
  filament: 'vendor:Prusament PLA @COREONE',
};

const plateAt = (x: number): PlateInput => ({
  meshKey: `plate-at-${String(x)}`,
  name: 'bracket.stl',
  meshes: [],
  project: () => Promise.resolve(new Blob(['3mf'])),
  storage: 'local',
  presets: SELECTION,
  overrides: {},
});

/** A server whose reads wait until the test answers them. */
const heldServer = () => {
  const waiting: ((job: Job) => void)[] = [];
  const api: PrepareApi = {
    ...testPrepare,
    submit: vi.fn(() => Promise.resolve({ ...placedJob, revision: 1 })),
    job: (_id, signal) =>
      new Promise<Job>((resolve, reject) => {
        waiting.push(resolve);
        signal.addEventListener('abort', () => {
          reject(new Error('aborted'));
        });
      }),
    cancel: vi.fn(() =>
      Promise.resolve({
        ...placedJob,
        state: 'running' as const,
        stage: 'stopping' as const,
      }),
    ),
  };
  return {
    api,
    pending: () => waiting.length,
    answer: (job: Job) => waiting.shift()?.(job),
  };
};

describe('slicing the plate on its own', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  const setUp = () => {
    const server = heldServer();
    const flow = new PlateFlow(server.api, new AbortController().signal, 1);
    let plate = plateAt(50);
    const slice = vi.fn(() => void flow.slice(plate, { quiet: true }));
    const auto = new AutoSlice(flow, slice);
    const show = (next: PlateInput, enabled = true, canSlice = true) => {
      plate = next;
      auto.update({ enabled, canSlice, signature: signatureOf(next) });
    };
    return { server, flow, slice, auto, show };
  };

  it('slices once the plate has stayed as it is for the delay', async () => {
    const { server, flow, slice, show } = setUp();
    show(plateAt(50));
    await vi.advanceTimersByTimeAsync(AUTO_SLICE_MS - 1);
    expect(slice).not.toHaveBeenCalled();
    show(plateAt(60));
    await vi.advanceTimersByTimeAsync(AUTO_SLICE_MS - 1);
    expect(slice).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(slice).toHaveBeenCalledTimes(1);
    expect(server.api.submit).toHaveBeenCalledTimes(1);
    // A slice the page started on its own says nothing when it is done.
    await vi.waitFor(() => {
      expect(server.pending()).toBe(1);
    });
    server.answer({ ...slicedJob, revision: 2 });
    await vi.waitFor(() => {
      expect(flow.busy).toBe(false);
    });
    expect(flow.notice).toBeUndefined();
    expect(flow.slicedFor(signatureOf(plateAt(60)))).toBeDefined();
  });

  it('does nothing while it is off, or while the plate cannot be sliced', async () => {
    const { slice, show } = setUp();
    show(plateAt(50), false);
    show(plateAt(60), true, false);
    await vi.advanceTimersByTimeAsync(AUTO_SLICE_MS * 4);
    expect(slice).not.toHaveBeenCalled();
  });

  it('cancels its slice when the plate changes, then slices the plate as it is', async () => {
    const { server, flow, slice, show } = setUp();
    show(plateAt(50));
    await vi.advanceTimersByTimeAsync(AUTO_SLICE_MS);
    await vi.waitFor(() => {
      expect(flow.slicingFor).toBe(signatureOf(plateAt(50)));
    });

    show(plateAt(70));
    expect(server.api.cancel).toHaveBeenCalledTimes(1);
    server.answer({ ...placedJob, state: 'canceled', revision: 3 });
    await vi.waitFor(() => {
      expect(flow.busy).toBe(false);
    });
    // The flow going idle is a change too, and the page hands it over.
    show(plateAt(70));
    await vi.advanceTimersByTimeAsync(AUTO_SLICE_MS);
    expect(slice).toHaveBeenCalledTimes(2);
  });

  it('leaves a slice for a print to the print', async () => {
    const { server, flow, show } = setUp();
    const pressed = {
      plate: signatureOf(plateAt(50)),
      printer: 'henry',
      state: 'IDLE' as const,
      action: 'print' as const,
      sendable: true,
    };
    void flow.print(plateAt(50), { id: 'henry', name: 'Henry' }, () => pressed);
    await vi.waitFor(() => {
      expect(server.pending()).toBe(1);
    });
    show(plateAt(80));
    expect(server.api.cancel).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(AUTO_SLICE_MS * 2);
    expect(server.api.submit).toHaveBeenCalledTimes(1);
  });

  it('does not slice again a plate whose slice failed or was canceled', async () => {
    const { server, flow, slice, show } = setUp();
    show(plateAt(50));
    await vi.advanceTimersByTimeAsync(AUTO_SLICE_MS);
    await vi.waitFor(() => {
      expect(server.pending()).toBe(1);
    });
    server.answer({ ...placedJob, state: 'failed', revision: 2 });
    await vi.waitFor(() => {
      expect(flow.busy).toBe(false);
    });
    show(plateAt(50));
    await vi.advanceTimersByTimeAsync(AUTO_SLICE_MS * 2);
    expect(slice).toHaveBeenCalledTimes(1);
    expect(flow.fault).toBeDefined();
  });

  it('stops its timer once the workspace closes', async () => {
    const { auto, slice, show } = setUp();
    show(plateAt(50));
    auto.dispose();
    await vi.advanceTimersByTimeAsync(AUTO_SLICE_MS * 2);
    expect(slice).not.toHaveBeenCalled();
  });
});

describe('one edit during a slice the page started on its own', () => {
  it('asks the server to cancel the job once, however often the job is read', async () => {
    vi.useFakeTimers();
    try {
      const waiting: ((job: Job) => void)[] = [];
      const cancel = vi.fn(() =>
        Promise.resolve<Job>({
          ...placedJob,
          state: 'running',
          stage: 'stopping',
          revision: 5,
        }),
      );
      const api: PrepareApi = {
        ...testPrepare,
        submit: () => Promise.resolve({ ...placedJob, revision: 1 }),
        job: (_id, signal) =>
          new Promise<Job>((resolve, reject) => {
            waiting.push(resolve);
            signal.addEventListener('abort', () => {
              reject(new Error('aborted'));
            });
          }),
        cancel,
      };
      const flow = new PlateFlow(api, new AbortController().signal, 1);
      let plate = plateAt(50);
      const auto = new AutoSlice(
        flow,
        () => void flow.slice(plate, { quiet: true }),
      );
      // The page hands the plate over each time anything it reads changes,
      // as its effect does: here after each answer of the server.
      const show = (next: PlateInput) => {
        plate = next;
        auto.update({
          enabled: true,
          canSlice: true,
          signature: signatureOf(next),
        });
      };
      show(plateAt(50));
      await vi.advanceTimersByTimeAsync(AUTO_SLICE_MS);
      await vi.waitFor(() => {
        expect(waiting.length).toBe(1);
      });
      show(plateAt(60));
      for (let revision = 6; revision < 9; revision += 1) {
        await vi.waitFor(() => {
          expect(waiting.length).toBe(1);
        });
        waiting.shift()?.({
          ...placedJob,
          state: 'running',
          stage: 'stopping',
          revision,
        });
        await vi.advanceTimersByTimeAsync(1);
        show(plateAt(60));
      }
      expect(cancel).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });
});
