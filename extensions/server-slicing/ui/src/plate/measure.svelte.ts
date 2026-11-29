// The picks of the Measure tool. A class, because the measure panel and the
// 3D view read one measure (svelte-5.md). A pick is taken on the bed for the
// plate as it stood, so the picks belong to one revision of the plate and a
// change of the plate leaves none. It changes nothing the slicer reads, so
// Undo does not record it.
import {
  type MeasureFeature,
  type Measurement,
  measurements,
} from './measurements';

export class Measure {
  #picks = $state.raw<readonly MeasureFeature[]>([]);
  #revision = $state(-1);

  /** The picks made on the plate at `revision`: none, one or two. */
  picksAt(revision: number): readonly MeasureFeature[] {
    return revision === this.#revision ? this.#picks : [];
  }

  /** The values between the two picks at `revision`, or none. */
  resultsAt(revision: number): readonly Measurement[] {
    const [first, second] = this.picksAt(revision);
    return first && second ? measurements(first, second) : [];
  }

  /**
   * Takes a pick on the plate at `revision`. A third pick, or one on a plate
   * that changed since, starts again from it.
   */
  pick(feature: MeasureFeature, revision: number): void {
    const held = this.picksAt(revision);
    this.#picks = held.length === 1 ? [...held, feature] : [feature];
    this.#revision = revision;
  }

  clear(): void {
    if (this.#picks.length > 0) this.#picks = [];
  }
}
