// What the Preview shows of one sliced plate: the toolpath read from its
// G-code, the layers and moves the sliders leave visible, the colour scheme
// and what is hidden. A class, because the 3D view, the sliders, the legend
// and the status line read the same state (svelte-5.md). One workspace owns
// one instance, so two workspaces never share a preview.
import { describeFault, type FaultText } from '@prusa/connect-ui/i18n';

import type { Job } from '../api';
import { ToolpathAbortedError } from './read-toolpath';
import {
  isRange,
  isScheme,
  type Range,
  rangeOf,
  type Scheme,
  valuesFor,
} from './schemes';
import {
  type Feature,
  FEATURES,
  kindOf,
  layerCount,
  TRAVEL,
  type Toolpath,
} from './toolpath';

export type PreviewLoad = 'idle' | 'loading' | 'ready' | 'failed' | 'canceled';

/** Reads a job's G-code, reporting the bytes read so far. */
export type PreviewReader = (
  job: Job,
  signal: AbortSignal,
  progress: (bytes: number) => void,
) => Promise<Toolpath>;

/** One row of the legend: a feature the print has, and its share of time. */
export interface FeatureRow {
  readonly feature: Feature;
  readonly kind: number;
  /** Seconds, scaled so the rows and travel add up to the slicer's estimate. */
  readonly seconds: number;
  /** The share of the print's time, from 0 to 1. */
  readonly share: number;
}

/** The figures the status line shows. A figure the file lacks is undefined. */
export interface PrintStats {
  readonly seconds: number | undefined;
  readonly grams: number | undefined;
  readonly metres: number | undefined;
  readonly cost: number | undefined;
  readonly layers: number;
}

/** Where the nozzle is at the end of the last visible move. */
export interface ToolPosition {
  readonly x: number;
  readonly y: number;
  readonly z: number;
  /** The kind of the move that ends there. */
  readonly kind: number;
  /** Its feed rate, in millimetres a second. */
  readonly speed: number;
}

const isCount = (value: unknown): value is number =>
  typeof value === 'number' && Number.isInteger(value) && value >= 0;

export class PreviewStore {
  #load = $state<PreviewLoad>('idle');
  #job = $state.raw<Job | undefined>(undefined);
  #read = $state(0);
  #fault = $state.raw<FaultText | undefined>(undefined);
  #path = $state.raw<Toolpath | undefined>(undefined);
  #bottom = $state(0);
  #top = $state(0);
  #moves = $state(0);
  #scheme = $state<Scheme>('feature');
  /** One bit per kind; a set bit hides that feature. */
  #hidden = $state(0);
  #travel = $state(false);
  #retractions = $state(false);
  #seams = $state(false);
  #model = $state(true);
  #controller: AbortController | undefined;
  readonly #reader: PreviewReader;

  readonly #values = $derived.by(() =>
    this.#path ? valuesFor(this.#path, this.#scheme) : new Float32Array(),
  );

  readonly #range = $derived.by((): Range => {
    if (!this.#path || !isRange(this.#scheme)) return { min: 0, max: 0 };
    return rangeOf(this.#path, this.#values);
  });

  /** One flag per kind: 1 when the print has a segment of it. */
  readonly #present = $derived.by((): Uint8Array => {
    const found = new Uint8Array(FEATURES.length + 1);
    for (const kind of this.#path?.kinds ?? []) found[kind] = 1;
    return found;
  });

  readonly #scale = $derived.by((): number => {
    const path = this.#path;
    if (!path) return 1;
    const counted = path.kindSeconds.reduce((sum, value) => sum + value, 0);
    const estimate =
      path.summary.estimatedSeconds ?? this.#job?.result?.estimated_seconds;
    return estimate && counted > 0 ? estimate / counted : 1;
  });

  readonly #legend = $derived.by((): readonly FeatureRow[] => {
    const path = this.#path;
    if (!path) return [];
    const total =
      path.kindSeconds.reduce((sum, value) => sum + value, 0) * this.#scale;
    return FEATURES.flatMap((feature) => {
      const kind = kindOf(feature);
      if (this.#present[kind] !== 1) return [];
      const seconds = (path.kindSeconds[kind] ?? 0) * this.#scale;
      return [
        { feature, kind, seconds, share: total > 0 ? seconds / total : 0 },
      ];
    });
  });

  constructor(reader: PreviewReader) {
    this.#reader = reader;
  }

  get load(): PreviewLoad {
    return this.#load;
  }

  /** The job whose G-code is shown or read. */
  get job(): Job | undefined {
    return this.#job;
  }

  get fault(): FaultText | undefined {
    return this.#fault;
  }

  /** The bytes read so far. */
  get read(): number {
    return this.#read;
  }

  /** The size of the G-code, when the job says it. */
  get size(): number | undefined {
    return this.#job?.result?.size;
  }

  /** The toolpath, read-only by design: it is the file's, replaced whole. */
  get path(): Toolpath | undefined {
    return this.#path;
  }

  get layers(): number {
    return this.#path ? layerCount(this.#path) : 0;
  }

  /** The lowest visible layer, from 0. */
  get bottom(): number {
    return this.#bottom;
  }

  set bottom(value: number) {
    if (!isCount(value) || value > this.#top) return;
    this.#bottom = value;
  }

  /** The highest visible layer, from 0, the one the sliders call current. */
  get top(): number {
    return this.#top;
  }

  set top(value: number) {
    if (!isCount(value) || value < this.#bottom || value >= this.layers) return;
    if (value === this.#top) return;
    this.#top = value;
    this.#moves = this.movesInTop;
  }

  /** The height of a layer, in millimetres. */
  zOf(layer: number): number {
    return this.#path?.layerZ[layer] ?? 0;
  }

  /** How many moves the top layer has. */
  get movesInTop(): number {
    const starts = this.#path?.layerStarts;
    if (!starts) return 0;
    return (starts[this.#top + 1] ?? 0) - (starts[this.#top] ?? 0);
  }

  /** How many moves of the top layer are shown, from its first. */
  get moves(): number {
    return this.#moves;
  }

  set moves(value: number) {
    if (!isCount(value) || value > this.movesInTop) return;
    this.#moves = value;
  }

  /** The first visible segment. */
  get first(): number {
    return this.#path?.layerStarts[this.#bottom] ?? 0;
  }

  /** The first segment of the top layer. */
  get topStart(): number {
    return this.#path?.layerStarts[this.#top] ?? 0;
  }

  /** The last visible segment, one before `first` when nothing is visible. */
  get last(): number {
    return this.topStart + this.#moves - 1;
  }

  get tool(): ToolPosition | undefined {
    const path = this.#path;
    if (!path || path.kinds.length === 0) return undefined;
    const last = Math.max(this.last, this.topStart - 1);
    const point = (last + 1) * 3;
    return {
      x: path.points[point] ?? 0,
      y: path.points[point + 1] ?? 0,
      z: path.points[point + 2] ?? 0,
      kind: last >= 0 ? (path.kinds[last] ?? TRAVEL) : TRAVEL,
      speed: last >= 0 ? (path.speeds[last] ?? 0) : 0,
    };
  }

  get scheme(): Scheme {
    return this.#scheme;
  }

  set scheme(value: Scheme) {
    if (isScheme(value)) this.#scheme = value;
  }

  /** Each segment's number in the scheme, replaced only when the scheme or file changes. */
  get values(): Float32Array {
    return this.#values;
  }

  get range(): Range {
    return this.#range;
  }

  /** The bits of the hidden kinds. */
  get hidden(): number {
    return this.#hidden;
  }

  shows(feature: Feature): boolean {
    return (this.#hidden & (1 << kindOf(feature))) === 0;
  }

  show(feature: Feature, visible: boolean): void {
    if (!FEATURES.includes(feature) || typeof visible !== 'boolean') return;
    const bit = 1 << kindOf(feature);
    this.#hidden = visible ? this.#hidden & ~bit : this.#hidden | bit;
  }

  get travel(): boolean {
    return this.#travel;
  }

  set travel(value: boolean) {
    if (typeof value === 'boolean') this.#travel = value;
  }

  get retractions(): boolean {
    return this.#retractions;
  }

  set retractions(value: boolean) {
    if (typeof value === 'boolean') this.#retractions = value;
  }

  get seams(): boolean {
    return this.#seams;
  }

  set seams(value: boolean) {
    if (typeof value === 'boolean') this.#seams = value;
  }

  /** The faint model behind the toolpath. */
  get model(): boolean {
    return this.#model;
  }

  set model(value: boolean) {
    if (typeof value === 'boolean') this.#model = value;
  }

  get legend(): readonly FeatureRow[] {
    return this.#legend;
  }

  /** Travel's time, scaled like the legend's rows. */
  get travelSeconds(): number {
    return (this.#path?.kindSeconds[TRAVEL] ?? 0) * this.#scale;
  }

  get stats(): PrintStats {
    const summary = this.#path?.summary;
    const result = this.#job?.result;
    const millimetres = summary?.filamentMM ?? result?.filament_mm;
    return {
      seconds: summary?.estimatedSeconds ?? result?.estimated_seconds,
      grams: summary?.filamentGrams ?? result?.filament_g,
      metres: millimetres === undefined ? undefined : millimetres / 1000,
      cost: summary?.cost,
      layers: this.layers,
    };
  }

  /**
   * Reads the G-code of `job`. A job already shown or being read is left
   * alone, and a read of another job is stopped first.
   */
  async open(job: Job): Promise<void> {
    if (
      this.#job?.id === job.id &&
      (this.#load === 'ready' || this.#load === 'loading')
    )
      return;
    this.#controller?.abort();
    const controller = new AbortController();
    this.#controller = controller;
    this.#job = job;
    this.#load = 'loading';
    this.#read = 0;
    this.#fault = undefined;
    this.#path = undefined;
    try {
      const path = await this.#reader(job, controller.signal, (bytes) => {
        if (!controller.signal.aborted) this.#read = bytes;
      });
      if (controller.signal.aborted) return;
      this.#path = path;
      this.#bottom = 0;
      this.#top = Math.max(0, layerCount(path) - 1);
      this.#moves = this.movesInTop;
      this.#load = 'ready';
    } catch (error) {
      if (this.#controller !== controller) return;
      if (error instanceof ToolpathAbortedError || controller.signal.aborted) {
        this.#load = 'canceled';
        return;
      }
      this.#fault = describeFault(error);
      this.#load = 'failed';
    }
  }

  /** Stops a read in progress. */
  cancel(): void {
    if (this.#load === 'loading') this.#controller?.abort();
  }

  /** Reads the same job again, after a failure or a cancel. */
  async retry(): Promise<void> {
    const job = this.#job;
    if (job && (this.#load === 'failed' || this.#load === 'canceled'))
      await this.open(job);
  }

  dispose(): void {
    this.#controller?.abort();
    this.#controller = undefined;
  }
}
