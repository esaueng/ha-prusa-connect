import { BoxGeometry, Matrix4 } from 'three';
import { PrusaConnect } from '@prusa/connect';
import { flushSync } from 'svelte';
import { bind } from 'server-slicing-client';
import { describe, expect, it, vi } from 'vitest';

import type { Job } from '../api';
import {
  placedJob,
  slicedJob,
  testPrepare,
} from '../views/prepare-panel/prepare-fixtures';
import { type PrepareApi, prepareOn } from '../views/prepare-panel/prepare-api';
import { readMeshFile } from '../views/prepare-panel/mesh-import';
import { PlateFlow, type PlateInput, signatureOf } from './plate-flow.svelte';
import { writeProject } from './project-3mf';
import { type SendSnapshot } from './sendable';
import { noOwnPresets, OwnPresetServer } from '../test/presets';

const geometry = new BoxGeometry(10, 20, 30);

const SELECTION = {
  printer: 'vendor:Prusa CORE One HF0.4 nozzle',
  print: 'vendor:0.20mm SPEED @COREONE',
  filament: 'vendor:Prusament PLA @COREONE',
};

const inputOf = (
  x = 50,
  overrides: PlateInput['overrides'] = {},
): PlateInput => {
  const meshes = [
    {
      id: 'part-1',
      geometry,
      matrix: new Matrix4().makeTranslation(x, 50, 15),
    },
  ];
  return {
    meshKey: `plate-at-${String(x)}`,
    name: 'bracket.stl',
    meshes,
    project: () =>
      writeProject(
        meshes.map((mesh) => ({
          name: 'bracket.stl',
          transform: mesh.matrix,
          settings: {},
          volumes: [
            {
              name: 'bracket.stl',
              type: 'ModelPart',
              geometry: mesh.geometry,
              settings: {},
            },
          ],
        })),
      ),
    storage: 'local',
    presets: SELECTION,
    overrides,
  };
};

const running: Job = { ...placedJob, state: 'running', progress: 40 };

const henryPrinter = { id: 'henry', name: 'Henry' };

/** The plate and the printer as they were when Print was pressed. */
const unchangedFor = (input: PlateInput) => (): SendSnapshot => ({
  plate: signatureOf(input),
  printer: 'henry',
  state: 'IDLE',
  action: 'print',
  sendable: true,
});

/** Answers `first` when Print is pressed and `then` every time after. */
const changingTo = (first: SendSnapshot, then: SendSnapshot) => {
  let reads = 0;
  return (): SendSnapshot => (reads++ === 0 ? first : then);
};

/** An API that answers like the fixtures and records each call. */
const recording = (more: Partial<PrepareApi> = {}) => ({
  destinations: vi.fn(more.destinations ?? testPrepare.destinations),
  sources: vi.fn(more.sources ?? testPrepare.sources),
  browse: vi.fn(more.browse ?? testPrepare.browse),
  read: vi.fn(more.read ?? testPrepare.read),
  save: vi.fn(more.save ?? testPrepare.save),
  submit: vi.fn(more.submit ?? testPrepare.submit),
  presets: vi.fn(more.presets ?? testPrepare.presets),
  compatible: vi.fn(more.compatible ?? testPrepare.compatible),
  values: vi.fn(more.values ?? testPrepare.values),
  ownPresets: more.ownPresets ?? new OwnPresetServer(),
  job: vi.fn(more.job ?? testPrepare.job),
  cancel: vi.fn(more.cancel ?? testPrepare.cancel),
  download: vi.fn(more.download ?? testPrepare.download),
  print: vi.fn(more.print ?? testPrepare.print),
  checkQueue: vi.fn(more.checkQueue ?? testPrepare.checkQueue),
  enqueue: vi.fn(more.enqueue ?? testPrepare.enqueue),
});

describe('slicing and printing the plate', () => {
  it('saves the plate, waits for the job and prints its G-code', async () => {
    const answers = [running, slicedJob];
    const api = recording({
      job: vi.fn(() => Promise.resolve(answers.shift() ?? slicedJob)),
    });
    const flow = new PlateFlow(api, new AbortController().signal, 1);
    const input = inputOf(50, { fill_density: '30%' });

    await expect(
      flow.print(input, henryPrinter, unchangedFor(input)),
    ).resolves.toBe(true);

    const [storage, name, body] = api.save.mock.calls[0] ?? [];
    expect(storage).toBe('local');
    expect(name).toMatch(/^Sliced\/bracket-[0-9a-f]{12}\.3mf$/u);
    expect(api.submit).toHaveBeenCalledWith(
      {
        storage: 'local',
        path: name,
        models: [],
        presets: SELECTION,
        overrides: { fill_density: '30%' },
      },
      expect.any(AbortSignal),
    );
    expect(api.job).toHaveBeenCalledTimes(2);
    expect(api.print).toHaveBeenCalledWith(
      {
        deviceId: 'henry',
        storage: 'local',
        source: slicedJob.result?.path,
        name: '3f9a01c2-bracket-placed-core-one-petg.gcode',
      },
      expect.any(AbortSignal),
      expect.any(Function),
    );
    expect(flow.notice).toEqual({
      key: 'slicer.plate.notice.printing',
      params: { printer: 'Henry' },
    });
    expect(flow.step).toBe('idle');
    expect(flow.slicedFor(signatureOf(input))).toEqual(slicedJob);

    // The saved project holds the box where the plate put it.
    if (!(body instanceof Blob)) throw new Error('no project was saved');
    const read = await readMeshFile(
      new File([body], typeof name === 'string' ? name : 'plate.3mf'),
    );
    const [part] = read.parts;
    if (!part) throw new Error('the project holds no part');
    const written = part.geometry.clone();
    if (part.transform) written.applyMatrix4(part.transform);
    written.computeBoundingBox();
    expect(written.boundingBox?.min.toArray()).toEqual([45, 40, 0]);
    written.dispose();
  });

  it('reuses the G-code of a plate that has not changed', async () => {
    const api = recording();
    const flow = new PlateFlow(api, new AbortController().signal, 1);

    await flow.slice(inputOf());
    await flow.download(inputOf());
    await flow.print(inputOf(), henryPrinter, unchangedFor(inputOf()));
    expect(api.save).toHaveBeenCalledTimes(1);
    expect(api.submit).toHaveBeenCalledTimes(1);

    // New settings slice again from the STL already saved.
    await flow.slice(inputOf(50, { perimeters: '4' }));
    expect(api.save).toHaveBeenCalledTimes(1);
    expect(api.submit).toHaveBeenCalledTimes(2);

    // A part that moved is a new STL.
    await flow.slice(inputOf(60));
    expect(api.save).toHaveBeenCalledTimes(2);
    expect(flow.slicedFor(signatureOf(inputOf()))).toBeUndefined();
  });

  it('keeps the fault of a job that failed and prints nothing', async () => {
    const failed: Job = {
      ...placedJob,
      state: 'failed',
      error: {
        code: 'server-slicing/SLICER_FAILED',
        message: 'PrusaSlicer stopped',
      },
    };
    const api = recording({ job: vi.fn(() => Promise.resolve(failed)) });
    const flow = new PlateFlow(api, new AbortController().signal, 1);

    await expect(
      flow.print(inputOf(), henryPrinter, unchangedFor(inputOf())),
    ).resolves.toBe(false);
    expect(api.print).not.toHaveBeenCalled();
    expect(flow.fault?.code).toBe('server-slicing/SLICER_FAILED');
    expect(flow.step).toBe('idle');
  });

  it('stops waiting for a job canceled on its own page', async () => {
    const canceled: Job = { ...placedJob, state: 'canceled' };
    const api = recording({ job: () => Promise.resolve(canceled) });
    const flow = new PlateFlow(api, new AbortController().signal, 1);

    await expect(flow.slice(inputOf())).resolves.toBeUndefined();
    expect(api.job).toHaveBeenCalledTimes(1);
    // A cancel is something a person did, so it is a notice and no fault.
    expect(flow.fault).toBeUndefined();
    expect(flow.notice?.key).toBe('slicer.plate.notice.canceled');
    expect(flow.step).toBe('idle');
  });

  it('sends nothing when the plate, its bed, the printer, its state or the fit changed during the slice', async () => {
    const pressed: SendSnapshot = {
      plate: signatureOf(inputOf()),
      printer: 'henry',
      state: 'IDLE',
      action: 'print',
      sendable: true,
    };
    for (const now of [
      { ...pressed, plate: signatureOf(inputOf(60)) },
      { ...pressed, plate: signatureOf(inputOf(50, { perimeters: '4' })) },
      { ...pressed, plate: `${pressed.plate} on a 100 × 100 bed` },
      { ...pressed, action: 'queue' as const },
      { ...pressed, printer: 'xl' },
      { ...pressed, sendable: false },
    ]) {
      const api = recording();
      const flow = new PlateFlow(api, new AbortController().signal, 1);
      await expect(
        flow.print(inputOf(), henryPrinter, changingTo(pressed, now)),
      ).resolves.toBe(false);
      // The change is seen before the plate is even uploaded.
      expect(api.save).not.toHaveBeenCalled();
      expect(api.submit).not.toHaveBeenCalled();
      expect(api.print).not.toHaveBeenCalled();
      expect(flow.notice?.key).toBe('slicer.plate.notice.changed');
      expect(flow.step).toBe('idle');
    }
  });

  it('sends nothing once the workspace closes while the slice is pending', async () => {
    let finish: (job: Job) => void = () => undefined;
    const controller = new AbortController();
    const api = recording({
      job: () =>
        new Promise<Job>((resolve) => {
          finish = resolve;
        }),
    });
    const flow = new PlateFlow(api, controller.signal, 1);
    // Nothing about the plate changes, so only the closing can stop the print.
    const state = {
      ...unchangedFor(inputOf())(),
      signature: signatureOf(inputOf()),
    };
    const printed = flow.print(inputOf(), henryPrinter, () => state);
    await vi.waitFor(() => {
      expect(api.job).toHaveBeenCalled();
    });

    controller.abort();
    finish(slicedJob);
    await expect(printed).resolves.toBe(false);
    expect(api.print).not.toHaveBeenCalled();
    expect(flow.fault).toBeUndefined();
  });

  it('keeps the printer’s refusal as the fault', async () => {
    const api = recording({
      print: vi.fn(() =>
        Promise.reject(
          Object.assign(new Error('busy'), { code: 'core.printer/BUSY' }),
        ),
      ),
    });
    const flow = new PlateFlow(api, new AbortController().signal, 1);
    await flow.print(inputOf(), henryPrinter, unchangedFor(inputOf()));
    expect(flow.fault?.code).toBe('core.printer/BUSY');
    expect(flow.notice).toBeUndefined();
  });

  it('runs one step at a time', async () => {
    let finish: (job: Job) => void = () => undefined;
    const api = recording({
      submit: vi.fn(
        () =>
          new Promise<Job>((resolve) => {
            finish = resolve;
          }),
      ),
    });
    const flow = new PlateFlow(api, new AbortController().signal, 1);
    const first = flow.slice(inputOf());
    await vi.waitFor(() => {
      expect(flow.step).toBe('slicing');
    });
    await expect(flow.slice(inputOf(70))).resolves.toBeUndefined();
    finish(slicedJob);
    await first;
    expect(api.submit).toHaveBeenCalledTimes(1);
  });

  it('stops waiting for a job once the workspace closes', async () => {
    const controller = new AbortController();
    const api = recording({
      job: () => Promise.resolve(running),
    });
    const flow = new PlateFlow(api, controller.signal, 5);
    const sliced = flow.slice(inputOf());
    await vi.waitFor(() => {
      expect(api.job).toHaveBeenCalled();
    });
    controller.abort();
    await expect(sliced).resolves.toBeUndefined();
    expect(flow.fault).toBeUndefined();
  });
});

describe('a print that goes stale before the slice is done', () => {
  const pressed = (): SendSnapshot => ({
    plate: signatureOf(inputOf()),
    printer: 'henry',
    state: 'IDLE',
    action: 'print',
    sendable: true,
  });

  /** A promise and the function that settles it, for a request held open. */
  const held = <T>() => {
    let settle: (value: T) => void = () => undefined;
    const promise = new Promise<T>((resolve) => {
      settle = resolve;
    });
    return { promise, settle };
  };

  it('creates no job when the printer changes while the plate is uploaded', async () => {
    const upload = held<string>();
    const api = recording({ save: () => upload.promise });
    let now = pressed();
    const flow = new PlateFlow(api, new AbortController().signal, 1);
    const printed = flow.print(inputOf(), henryPrinter, () => now);
    await vi.waitFor(() => {
      expect(api.save).toHaveBeenCalled();
    });

    now = { ...now, printer: 'xl' };
    upload.settle('bracket-plate.3mf');
    await expect(printed).resolves.toBe(false);
    expect(api.submit).not.toHaveBeenCalled();
    expect(flow.notice?.key).toBe('slicer.plate.notice.changed');
  });

  it('reads no job when the printer changes while the job is created', async () => {
    const created = held<Job>();
    const api = recording({ submit: () => created.promise });
    let now = pressed();
    const flow = new PlateFlow(api, new AbortController().signal, 1);
    const printed = flow.print(inputOf(), henryPrinter, () => now);
    await vi.waitFor(() => {
      expect(api.submit).toHaveBeenCalled();
    });

    now = { ...now, printer: 'xl' };
    created.settle(placedJob);
    await expect(printed).resolves.toBe(false);
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(api.job).not.toHaveBeenCalled();
    expect(api.print).not.toHaveBeenCalled();
  });

  /**
   * The SDK itself, on a fetch that fails the first request `failing` sends
   * and makes the plate stale while the SDK waits to retry it, so only a
   * stale signal stops the SDK's own retry.
   */
  const transportThatFails = (
    failing: (url: string, method: string) => boolean,
    stale: () => void,
  ) => {
    const sent: string[] = [];
    const fetch = vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
      const url = input instanceof Request ? input.url : input.toString();
      const method = init?.method ?? 'GET';
      sent.push(`${method} ${url}`);
      if (failing(url, method)) {
        // The plate goes stale while the SDK waits to send it again.
        setTimeout(stale, 10);
        return Promise.reject(new TypeError('the connection dropped'));
      }
      return Promise.resolve(
        new Response(JSON.stringify({ path: 'bracket-plate.3mf' }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        }),
      );
    });
    const client = new PrusaConnect({
      auth: { kind: 'session' },
      fetch,
      retryDelay: 50,
    });
    return { client, sent };
  };

  it('does not let the SDK send the upload again once the plate is stale', async () => {
    let now = $state(pressed());
    const { client, sent } = transportThatFails(
      (_url, method) => method === 'PUT',
      () => {
        now = { ...now, printer: 'xl' };
      },
    );
    const api: PrepareApi = {
      ...recording(),
      save: prepareOn(client, {
        submitJob: () => Promise.resolve(placedJob),
        readJob: () => Promise.resolve(slicedJob),
        cancelJob: () =>
          Promise.resolve({ ...slicedJob, state: 'canceled' as const }),
        checkPrintQueue: () => Promise.reject(new Error('no queue here')),
        enqueueJob: () => Promise.reject(new Error('no queue here')),
        listPresets: () => Promise.reject(new Error('no presets here')),
        listCompatiblePresets: () =>
          Promise.reject(new Error('no presets here')),
        readPresetValues: () => Promise.reject(new Error('no presets here')),
        ...noOwnPresets,
      }).save,
    };
    const flow = new PlateFlow(api, new AbortController().signal, 1);

    await expect(flow.print(inputOf(), henryPrinter, () => now)).resolves.toBe(
      false,
    );
    await new Promise((resolve) => setTimeout(resolve, 150));
    expect(sent.filter((line) => line.startsWith('PUT '))).toHaveLength(1);
    expect(flow.notice?.key).toBe('slicer.plate.notice.changed');
  });

  it('does not let the SDK read the printer’s storages again once the plate is stale', async () => {
    let now = $state(pressed());
    const { client, sent } = transportThatFails(
      (url) => url.includes('/devices/henry/storages'),
      () => {
        now = { ...now, sendable: false };
      },
    );
    const api: PrepareApi = {
      ...recording(),
      print: prepareOn(client, {
        submitJob: () => Promise.resolve(placedJob),
        readJob: () => Promise.resolve(slicedJob),
        cancelJob: () =>
          Promise.resolve({ ...slicedJob, state: 'canceled' as const }),
        checkPrintQueue: () => Promise.reject(new Error('no queue here')),
        enqueueJob: () => Promise.reject(new Error('no queue here')),
        listPresets: () => Promise.reject(new Error('no presets here')),
        listCompatiblePresets: () =>
          Promise.reject(new Error('no presets here')),
        readPresetValues: () => Promise.reject(new Error('no presets here')),
        ...noOwnPresets,
      }).print,
    };
    const flow = new PlateFlow(api, new AbortController().signal, 1);

    await expect(flow.print(inputOf(), henryPrinter, () => now)).resolves.toBe(
      false,
    );
    await new Promise((resolve) => setTimeout(resolve, 150));
    expect(sent.filter((line) => line.includes('/storages'))).toHaveLength(1);
    expect(sent.filter((line) => line.startsWith('POST '))).toHaveLength(0);
    expect(flow.notice?.key).toBe('slicer.plate.notice.changed');
  });
});

describe('adding the plate to a printer queue', () => {
  const printer = { id: 'charlie', name: 'Charlie' };
  const pressed: SendSnapshot = {
    plate: signatureOf(inputOf()),
    printer: printer.id,
    state: 'PRINTING',
    action: 'queue',
    sendable: true,
  };

  it('does not enqueue if the plate, settings, printer, or its bed changed during slicing', async () => {
    for (const changed of [
      { ...pressed, plate: signatureOf(inputOf(60)) },
      { ...pressed, plate: signatureOf(inputOf(50, { perimeters: '4' })) },
      { ...pressed, printer: 'xl' },
      { ...pressed, plate: `${pressed.plate}/new-bed` },
      { ...pressed, sendable: false },
    ]) {
      let finish: (job: Job) => void = () => undefined;
      const finished = new Promise<Job>((resolve) => {
        finish = resolve;
      });
      const api = recording({ submit: () => finished });
      const flow = new PlateFlow(api, new AbortController().signal, 1);
      let current = pressed;
      const queued = flow.enqueue(inputOf(), printer, () => current);
      await vi.waitFor(() => {
        expect(api.submit).toHaveBeenCalledOnce();
      });
      current = changed;
      finish(slicedJob);
      await queued;

      expect(api.enqueue).not.toHaveBeenCalled();
      expect(flow.notice?.key).toBe('slicer.plate.notice.changed');
      expect(flow.step).toBe('idle');
    }
  });

  it('does not enqueue when the workspace closes during slicing', async () => {
    const controller = new AbortController();
    let finish: (job: Job) => void = () => undefined;
    const finished = new Promise<Job>((resolve) => {
      finish = resolve;
    });
    const api = recording({ submit: () => finished });
    const flow = new PlateFlow(api, controller.signal, 1);
    const queued = flow.enqueue(inputOf(), printer, () => pressed);
    await vi.waitFor(() => {
      expect(api.submit).toHaveBeenCalledOnce();
    });
    controller.abort();
    finish(slicedJob);
    await queued;

    expect(api.enqueue).not.toHaveBeenCalled();
    expect(flow.notice).toBeUndefined();
    expect(flow.fault).toBeUndefined();
  });
});

describe('once the final request is sent', () => {
  const usb = {
    reported: true,
    items: [
      {
        name: 'usb',
        mountpoint: '/usb',
        read_only: false,
        type: 'USB',
        free_space: 1,
      },
    ],
  };
  const json = (body: unknown, status = 200): Response =>
    new Response(JSON.stringify(body), {
      status,
      headers: { 'Content-Type': 'application/json' },
    });

  /** The SDK over a fetch the test answers, with this module's routes bound. */
  const sdk = (
    answer: (
      url: string,
      method: string,
      signal?: AbortSignal | null,
    ) => Promise<Response>,
  ) => {
    const sent: string[] = [];
    const client = new PrusaConnect({
      auth: { kind: 'session' },
      fetch: (input: RequestInfo | URL, init?: RequestInit) => {
        const url = input instanceof Request ? input.url : input.toString();
        const method = init?.method ?? 'GET';
        sent.push(`${method} ${url}`);
        return answer(url, method, init?.signal);
      },
      retryDelay: 10,
    });
    return { client, sent, api: prepareOn(client, bind(client)) };
  };

  it('reports a queue entry the server added, though the printer finished meanwhile', async () => {
    let now = $state<SendSnapshot>({
      plate: signatureOf(inputOf()),
      printer: 'charlie',
      state: 'PRINTING',
      action: 'queue',
      sendable: true,
    });
    const { api: service, sent } = sdk((url, method, signal) => {
      if (method === 'GET' && url.includes('/print-queue/'))
        return Promise.resolve(new Response(null, { status: 204 }));
      // The printer finishes while the server answers the entry it added.
      now = { ...now, state: 'FINISHED', action: 'print' };
      return new Promise((resolve, reject) => {
        signal?.addEventListener('abort', () => {
          reject(
            signal.reason instanceof Error
              ? signal.reason
              : new Error('aborted'),
          );
        });
        setTimeout(() => {
          resolve(json({ waiting: 2 }, 201));
        }, 30);
      });
    });
    const api: PrepareApi = { ...recording(), enqueue: service.enqueue };
    const flow = new PlateFlow(api, new AbortController().signal, 1);

    await flow.enqueue(
      inputOf(),
      { id: 'charlie', name: 'Charlie' },
      () => now,
    );
    expect(sent.filter((line) => line.startsWith('POST '))).toHaveLength(1);
    expect(flow.fault).toBeUndefined();
    expect(flow.notice?.key).toBe('slicer.plate.notice.queued');
  });

  it('reports a real failure of the print request as itself', async () => {
    let now = $state<SendSnapshot>({
      plate: signatureOf(inputOf()),
      printer: 'henry',
      state: 'IDLE',
      action: 'print',
      sendable: true,
    });
    const { api: service } = sdk((url, method) => {
      if (url.includes('/storages')) return Promise.resolve(json(usb));
      // The printer starts printing as the request goes out, and then the
      // connection drops before its answer.
      now = { ...now, state: 'PRINTING', action: 'queue' };
      return new Promise((_resolve, reject) => {
        setTimeout(() => {
          reject(new TypeError(`${method} lost: connection reset`));
        }, 20);
      });
    });
    const api: PrepareApi = { ...recording(), print: service.print };
    const flow = new PlateFlow(api, new AbortController().signal, 1);

    await expect(flow.print(inputOf(), henryPrinter, () => now)).resolves.toBe(
      false,
    );
    expect(flow.notice).toBeUndefined();
    expect(flow.fault?.title).toMatch(/connection reset/u);
  });

  it('takes a print back while its job runs, though the job is done before the cancel is answered', async () => {
    const work = new AbortController();
    let answer: (job: Job) => void = () => undefined;
    const api = recording({
      submit: () => Promise.resolve(running),
      job: () =>
        new Promise<Job>((resolve) => {
          answer = resolve;
        }),
      // The server never says what became of the cancel.
      cancel: () => new Promise<Job>(() => undefined),
    });
    const flow = new PlateFlow(api, work.signal, 1);
    const input = inputOf();
    const printing = flow.print(input, henryPrinter, unchangedFor(input));
    await expect.poll(() => flow.slicing?.state).toBe('running');
    expect(flow.sending).toBe(true);

    expect(
      flow.withdraw(() => {
        work.abort();
      }),
    ).toBe(true);
    answer({ ...slicedJob, id: running.id });
    await expect(printing).resolves.toBe(false);
    expect(api.print).not.toHaveBeenCalled();
    expect(api.cancel).toHaveBeenCalledTimes(1);
    expect(api.cancel).toHaveBeenCalledWith(running.id, expect.anything());
  });

  it.each([
    ['is done first', () => new Promise<Job>(() => undefined)],
    ['cannot be stopped', () => Promise.reject(new Error('no connection'))],
  ])(
    'prints nothing once its slice was canceled, when the job %s',
    async (_how, cancel) => {
      let answer: (job: Job) => void = () => undefined;
      const api = recording({
        submit: () => Promise.resolve(running),
        job: () =>
          new Promise<Job>((resolve) => {
            answer = resolve;
          }),
        cancel,
      });
      const flow = new PlateFlow(api, new AbortController().signal, 1);
      const input = inputOf();
      const printing = flow.print(input, henryPrinter, unchangedFor(input));
      await expect.poll(() => flow.slicing?.state).toBe('running');
      void flow.cancel();
      answer({ ...slicedJob, id: running.id });
      await expect(printing).resolves.toBe(false);
      expect(api.print).not.toHaveBeenCalled();
      expect(flow.notice?.key).toBe('slicer.plate.notice.canceled');
      // The slice itself is good, so the next Print needs no other one.
      await expect(
        flow.print(input, henryPrinter, unchangedFor(input)),
      ).resolves.toBe(true);
      expect(api.submit).toHaveBeenCalledTimes(1);
    },
  );

  it('takes no print back once its last request is out', async () => {
    let started: () => void = () => undefined;
    const api = recording({
      print: async (_request, _signal, guard) => {
        guard('final');
        await new Promise<void>((resolve) => {
          started = resolve;
        });
      },
    });
    const flow = new PlateFlow(api, new AbortController().signal, 1);
    const input = inputOf();
    const printing = flow.print(input, henryPrinter, unchangedFor(input));
    await expect.poll(() => api.print.mock.calls.length).toBe(1);

    const stop = vi.fn();
    expect(flow.withdraw(stop)).toBe(false);
    expect(stop).not.toHaveBeenCalled();
    started();
    await expect(printing).resolves.toBe(true);
    // Nor is there anything to take back once nothing is being sent.
    expect(flow.withdraw(stop)).toBe(false);
  });

  it('stops reading the closed page once it closes', async () => {
    let now = $state<SendSnapshot>({
      plate: signatureOf(inputOf()),
      printer: 'henry',
      state: 'IDLE',
      action: 'print',
      sendable: true,
    });
    const controller = new AbortController();
    const api = recording({ submit: () => new Promise<Job>(() => undefined) });
    let reads = 0;
    const flow = new PlateFlow(api, controller.signal, 1);
    void flow.print(inputOf(), henryPrinter, () => {
      reads += 1;
      return now;
    });
    await vi.waitFor(() => {
      expect(api.submit).toHaveBeenCalled();
    });

    controller.abort();
    const before = reads;
    now = { ...now, state: 'BUSY' };
    flushSync();
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(reads).toBe(before);
  });
});

/** A job server a test moves on by hand: each read waits for the next answer. */
const steppedServer = () => {
  const waiting: ((job: Job) => void)[] = [];
  const reads: { since: number; wait: number }[] = [];
  return {
    reads,
    job: (
      _id: string,
      signal: AbortSignal,
      follow?: { since: number; wait: number },
    ) =>
      new Promise<Job>((resolve, reject) => {
        if (follow) reads.push(follow);
        waiting.push(resolve);
        signal.addEventListener('abort', () => {
          reject(new Error('aborted'));
        });
      }),
    /** Answers the read waiting now, once there is one. */
    answer: async (job: Job) => {
      await vi.waitFor(() => {
        expect(waiting.length).toBeGreaterThan(0);
      });
      waiting.shift()?.(job);
    },
  };
};

describe('following a job while it slices', () => {
  const at = (revision: number, more: Partial<Job>): Job => ({
    ...placedJob,
    state: 'running',
    revision,
    ...more,
  });

  it('reads each change of the job as it comes and shows its stage and percent', async () => {
    const server = steppedServer();
    const api = recording({
      submit: () => Promise.resolve({ ...placedJob, revision: 1 }),
      job: server.job,
    });
    const flow = new PlateFlow(api, new AbortController().signal, 1);
    const sliced = flow.slice(inputOf());

    await server.answer(at(2, { stage: 'preparing', progress: 0 }));
    await vi.waitFor(() => {
      expect(flow.slicing?.stage).toBe('preparing');
    });
    // Before PrusaSlicer runs there is no percent to show.
    expect(flow.slicing?.percent).toBe(0);

    await server.answer(
      at(5, { stage: 'slicing', progress: 45, step: 'Making infill' }),
    );
    await vi.waitFor(() => {
      expect(flow.slicing).toEqual({
        state: 'running',
        stage: 'slicing',
        percent: 45,
        step: 'Making infill',
      });
    });
    expect(flow.slicingFor).toBe(signatureOf(inputOf()));

    await server.answer({ ...slicedJob, revision: 9 });
    await expect(sliced).resolves.toEqual({ ...slicedJob, revision: 9 });

    // Each read names the revision the page held and waits on the server.
    expect(server.reads).toEqual([
      { since: 1, wait: 5 },
      { since: 2, wait: 5 },
      { since: 5, wait: 5 },
    ]);
    expect(flow.slicing).toBeUndefined();
    expect(flow.slicingFor).toBeUndefined();
  });

  it('reads a percent the slicer does not give as no percent', async () => {
    const server = steppedServer();
    const api = recording({ job: server.job });
    const flow = new PlateFlow(api, new AbortController().signal, 1);
    void flow.slice(inputOf());

    await server.answer(at(3, { stage: 'slicing', progress: -1 }));
    await vi.waitFor(() => {
      expect(flow.slicing?.stage).toBe('slicing');
    });
    expect(flow.slicing?.percent).toBeUndefined();
    await flow.cancel();
  });

  it('waits a moment before it reads again when the server answered nothing new', async () => {
    vi.useFakeTimers();
    try {
      const server = steppedServer();
      const api = recording({
        submit: () => Promise.resolve({ ...placedJob, revision: 4 }),
        job: server.job,
      });
      const flow = new PlateFlow(api, new AbortController().signal, 1000);
      const sliced = flow.slice(inputOf());

      await server.answer(at(4, { state: 'queued' }));
      await vi.advanceTimersByTimeAsync(999);
      expect(server.reads).toHaveLength(1);
      await vi.advanceTimersByTimeAsync(1);
      expect(server.reads).toHaveLength(2);

      await server.answer({ ...slicedJob, revision: 6 });
      await sliced;
    } finally {
      vi.useRealTimers();
    }
  });

  it('cancels the job on the server and ends with a notice once it reads canceled', async () => {
    const server = steppedServer();
    const api = recording({
      job: server.job,
      cancel: vi.fn(() =>
        Promise.resolve(
          at(6, { stage: 'stopping', step: 'stopping the slicer' }),
        ),
      ),
    });
    const flow = new PlateFlow(api, new AbortController().signal, 1);
    const sliced = flow.slice(inputOf());

    await server.answer(at(5, { stage: 'slicing', progress: 30 }));
    await vi.waitFor(() => {
      expect(flow.slicing?.percent).toBe(30);
    });

    await flow.cancel();
    expect(api.cancel).toHaveBeenCalledWith(
      'placed-job',
      expect.any(AbortSignal),
    );
    expect(flow.slicing?.stage).toBe('stopping');

    await server.answer({ ...placedJob, state: 'canceled', revision: 7 });
    await expect(sliced).resolves.toBeUndefined();
    expect(flow.notice?.key).toBe('slicer.plate.notice.canceled');
    expect(flow.fault).toBeUndefined();
    expect(flow.step).toBe('idle');
    expect(flow.slicedFor(signatureOf(inputOf()))).toBeUndefined();
  });

  it('takes a job that ended as the cancel went out as ended, with no fault', async () => {
    const server = steppedServer();
    const finished = Object.assign(new Error('the job has finished already'), {
      code: 'server-slicing/JOB_FINISHED',
    });
    const api = recording({
      job: server.job,
      cancel: () => Promise.reject(finished),
    });
    const flow = new PlateFlow(api, new AbortController().signal, 1);
    const sliced = flow.slice(inputOf());

    await server.answer(at(5, { stage: 'writing', progress: 100 }));
    await vi.waitFor(() => {
      expect(flow.slicing?.stage).toBe('writing');
    });
    await flow.cancel();
    expect(flow.fault).toBeUndefined();

    await server.answer(slicedJob);
    await expect(sliced).resolves.toEqual(slicedJob);
  });

  it('cancels on the server a job it stops following because the plate changed', async () => {
    const server = steppedServer();
    const api = recording({ job: server.job });
    const flow = new PlateFlow(api, new AbortController().signal, 1);
    const pressed = unchangedFor(inputOf())();
    let changed = false;
    const printed = flow.print(inputOf(), henryPrinter, () =>
      changed ? { ...pressed, plate: signatureOf(inputOf(60)) } : pressed,
    );

    await server.answer(at(3, { stage: 'slicing', progress: 10 }));
    changed = true;
    await server.answer(at(4, { stage: 'slicing', progress: 20 }));

    await expect(printed).resolves.toBe(false);
    expect(api.cancel).toHaveBeenCalledWith(
      'placed-job',
      expect.any(AbortSignal),
    );
    expect(api.print).not.toHaveBeenCalled();
    expect(flow.notice?.key).toBe('slicer.plate.notice.changed');
  });

  it('cancels on the server the job of a page that closed', async () => {
    const controller = new AbortController();
    const server = steppedServer();
    const api = recording({ job: server.job });
    const flow = new PlateFlow(api, controller.signal, 1);
    const sliced = flow.slice(inputOf());

    await server.answer(at(3, { stage: 'slicing', progress: 10 }));
    controller.abort();
    await expect(sliced).resolves.toBeUndefined();
    expect(api.cancel).toHaveBeenCalledTimes(1);
    // The request is not under the signal of the page, which is aborted.
    expect(api.cancel.mock.calls[0]?.[1].aborted).toBe(false);
  });

  /** Submits a job the server answers only when the test says so. */
  const submitting = () => {
    let queued: (job: Job) => void = () => undefined;
    const api = recording({
      submit: () =>
        new Promise<Job>((resolve) => {
          queued = resolve;
        }),
    });
    return {
      api,
      queued: () => {
        queued({ ...placedJob, revision: 1 });
      },
    };
  };

  it('cancels a job the server queued as the page closed', async () => {
    const controller = new AbortController();
    const { api, queued } = submitting();
    const flow = new PlateFlow(api, controller.signal, 1);
    const sliced = flow.slice(inputOf());
    await expect.poll(() => api.submit.mock.calls.length).toBe(1);

    controller.abort();
    // The action ends at once, and the request goes on to learn the job.
    await expect(sliced).resolves.toBeUndefined();
    expect(api.submit.mock.calls[0]?.[1].aborted).toBe(false);
    expect(api.cancel).not.toHaveBeenCalled();
    queued();
    await expect.poll(() => api.cancel.mock.calls.length).toBe(1);
    expect(api.cancel.mock.calls[0]?.[0]).toBe(placedJob.id);
    expect(api.job).not.toHaveBeenCalled();
  });

  it('gives the cancel of a job it learned of late a time of its own', async () => {
    const controller = new AbortController();
    const { api, queued } = submitting();
    const flow = new PlateFlow(api, controller.signal, 1);
    const sliced = flow.slice(inputOf());
    await expect.poll(() => api.submit.mock.calls.length).toBe(1);

    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      controller.abort();
      await expect(sliced).resolves.toBeUndefined();
      await vi.advanceTimersByTimeAsync(9_900);
      queued();
      await vi.advanceTimersByTimeAsync(5_000);
      expect(api.submit.mock.calls[0]?.[1].aborted).toBe(true);
      expect(api.cancel).toHaveBeenCalledTimes(1);
      expect(api.cancel.mock.calls[0]?.[1].aborted).toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });

  it('cancels a job the server queued as the plate changed', async () => {
    const { api, queued } = submitting();
    let changed = false;
    const input = inputOf();
    const flow = new PlateFlow(api, new AbortController().signal, 1);
    const printed = flow.print(input, henryPrinter, () => ({
      ...unchangedFor(input)(),
      ...(changed ? { printer: 'xl' } : {}),
    }));
    await expect.poll(() => api.submit.mock.calls.length).toBe(1);

    changed = true;
    queued();
    await expect(printed).resolves.toBe(false);
    expect(api.cancel).toHaveBeenCalledTimes(1);
    expect(api.job).not.toHaveBeenCalled();
    expect(api.print).not.toHaveBeenCalled();
  });

  it('lets a cancel reach the server when the page closes right after it', async () => {
    const controller = new AbortController();
    const server = steppedServer();
    const api = recording({
      job: server.job,
      // As the client does, the request ends with its signal.
      cancel: (_id, signal) =>
        new Promise<Job>((_resolve, reject) => {
          signal.addEventListener('abort', () => {
            reject(new Error('aborted'));
          });
        }),
    });
    const flow = new PlateFlow(api, controller.signal, 1);
    const sliced = flow.slice(inputOf());

    await server.answer(at(3, { stage: 'slicing', progress: 10 }));
    void flow.cancel();
    controller.abort();
    await expect(sliced).resolves.toBeUndefined();
    expect(api.cancel).toHaveBeenCalledTimes(1);
    expect(api.cancel.mock.calls[0]?.[1].aborted).toBe(false);
  });

  it('sends no cancel for a person who has signed out', async () => {
    const session = new AbortController();
    const server = steppedServer();
    const api = {
      ...recording({ job: server.job }),
      signedIn: session.signal,
    };
    const flow = new PlateFlow(api, session.signal, 1);
    const sliced = flow.slice(inputOf());

    await server.answer(at(3, { stage: 'slicing', progress: 10 }));
    session.abort();
    await expect(sliced).resolves.toBeUndefined();
    expect(api.cancel).not.toHaveBeenCalled();
  });
});

describe('the project a slice uploads', () => {
  it('is written again when the printer asks for other pictures, for the same parts', async () => {
    const api = recording();
    const flow = new PlateFlow(api, new AbortController().signal, 1);
    const coreOne = {
      ...inputOf(50),
      pictures: '[{"width":16,"height":16,"format":"qoi"}]',
    };
    await flow.slice(coreOne);
    // Another printer preset with the same plate: other presets, other
    // pictures.
    await flow.slice({
      ...coreOne,
      presets: { ...SELECTION, printer: 'vendor:Original Prusa MK4S' },
      pictures: '[{"width":440,"height":240,"format":"qoi"}]',
    });
    expect(api.save).toHaveBeenCalledTimes(2);
    // The same pictures again reuse the project.
    await flow.slice({ ...coreOne, overrides: { perimeters: '3' } });
    expect(api.save).toHaveBeenCalledTimes(3);
    await flow.slice({ ...coreOne, overrides: { perimeters: '4' } });
    expect(api.save).toHaveBeenCalledTimes(3);
  });
});

describe('a cancel that does not reach the server', () => {
  it('is sent again on the next press, and only one is in flight at a time', async () => {
    const server = steppedServer();
    let attempts = 0;
    let answer: (job: Job) => void = () => undefined;
    const cancel = vi.fn(() => {
      attempts += 1;
      if (attempts === 1)
        return Promise.reject(new TypeError('Failed to fetch'));
      return new Promise<Job>((resolve) => {
        answer = resolve;
      });
    });
    const api = recording({ job: server.job, cancel });
    const flow = new PlateFlow(api, new AbortController().signal, 1);
    void flow.slice(inputOf());
    await server.answer({
      ...placedJob,
      state: 'running',
      stage: 'slicing',
      progress: 20,
      revision: 3,
    });
    await vi.waitFor(() => {
      expect(flow.slicing?.percent).toBe(20);
    });

    await flow.cancel();
    expect(cancel).toHaveBeenCalledTimes(1);
    expect(flow.fault).toBeDefined();

    // The press again: the first never reached the server.
    const second = flow.cancel();
    // A third while the second is on its way sends nothing more.
    await flow.cancel();
    expect(cancel).toHaveBeenCalledTimes(2);
    answer({ ...placedJob, state: 'running', stage: 'stopping', revision: 4 });
    await second;
    expect(flow.slicing?.stage).toBe('stopping');
    expect(flow.fault).toBeUndefined();
    await flow.cancel();
    expect(cancel).toHaveBeenCalledTimes(2);

    await server.answer({ ...placedJob, state: 'canceled', revision: 5 });
    await vi.waitFor(() => {
      expect(flow.notice?.key).toBe('slicer.plate.notice.canceled');
    });
    expect(flow.fault).toBeUndefined();
  });
});
