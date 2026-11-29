// Reads text G-code into a Toolpath, a piece at a time, so a file of hundreds
// of megabytes is never held as one string. It follows PrusaSlicer's comments
// (`;LAYER_CHANGE`, `;Z:`, `;HEIGHT:`, `;WIDTH:`, `;TYPE:`) and the moves
// themselves: G0 to G3, G20 and G21, G28, G90 and G91, M82 and M83, G92
// with the shift it gives each axis, G10 and G11, the fan, the temperature,
// the feed rate and the tool. The parser allocates nothing per line beyond
// the line itself, because it runs once for every move.
import {
  FEATURES,
  kindOf,
  type PrintSummary,
  TRAVEL,
  TYPE_NAMES,
  type Toolpath,
} from './toolpath';

type Typed =
  | Float32Array<ArrayBuffer>
  | Float64Array<ArrayBuffer>
  | Uint8Array<ArrayBuffer>
  | Uint16Array<ArrayBuffer>
  | Uint32Array<ArrayBuffer>;

/** A typed array that grows as it is written, then is cut to its length. */
class Column<T extends Typed> {
  #data: T;
  length = 0;
  readonly #make: (size: number) => T;

  constructor(make: (size: number) => T, size = 1024) {
    this.#make = make;
    this.#data = make(size);
  }

  push(value: number): void {
    if (this.length === this.#data.length) this.#grow();
    this.#data[this.length] = value;
    this.length += 1;
  }

  #grow(): void {
    const bigger = this.#make(this.#data.length * 2);
    bigger.set(this.#data);
    this.#data = bigger;
  }

  /** Writes over the last value. */
  replaceLast(value: number): void {
    if (this.length > 0) this.#data[this.length - 1] = value;
  }

  done(): T {
    // A copy of the used part, so its buffer is exactly what was written and
    // can be transferred whole.
    return this.#data.slice(0, this.length) as T;
  }
}

const f32 = (size: number): Float32Array<ArrayBuffer> => new Float32Array(size);
const u8 = (size: number): Uint8Array<ArrayBuffer> => new Uint8Array(size);
const u16 = (size: number): Uint16Array<ArrayBuffer> => new Uint16Array(size);
const u32 = (size: number): Uint32Array<ArrayBuffer> => new Uint32Array(size);

/** The pieces one degree of arc is cut into, at most, and their limit. */
const ARC_STEP = Math.PI / 18;
const ARC_PIECE_MM = 2;
const MAX_ARC_PIECES = 128;
/**
 * The extrusion an unmarked move is drawn as, such as the start G-code's
 * purge line: a layer this high, and a width that holds the filament pushed.
 * The filament is taken as 1.75 mm, the only size Prusa printers take.
 */
const UNMARKED_HEIGHT_MM = 0.2;
const FILAMENT_AREA_MM2 = Math.PI * 0.875 ** 2;
const MIN_WIDTH_MM = 0.1;
const MAX_WIDTH_MM = 2;
/** How far two heights may differ and still be one layer, in millimetres. */
const SAME_Z = 1e-4;

/** The comments whose values a summary reads, PrusaSlicer's own keys. */
const SUMMARY_KEYS = new Set([
  'estimated printing time (normal mode)',
  'total filament used [g]',
  'filament used [g]',
  'filament used [mm]',
  'total filament cost',
  'filament cost',
  'filament_cost',
  'filament_diameter',
  'filament_colour',
  'extruder_colour',
]);

const CUSTOM = kindOf('custom');
const MM_PER_INCH = 25.4;
/** The bits of the axis letters in a line's letters. */
const X = 23;
const Y = 24;
const Z = 25;
/** One slot per kind: travel plus every feature. */
const KINDS = FEATURES.length + 1;
const OUTER_WALL = kindOf('externalPerimeter');

/** A duration as PrusaSlicer writes it, `1d 2h 3m 4s`, in seconds. */
export const durationOf = (text: string): number | undefined => {
  const units: Record<string, number> = { d: 86400, h: 3600, m: 60, s: 1 };
  let total = 0;
  let found = false;
  for (const match of text.matchAll(/(\d+(?:\.\d+)?)\s*([dhms])/gu)) {
    total += Number(match[1]) * (units[match[2] ?? ''] ?? 0);
    found = true;
  }
  return found ? total : undefined;
};

/** The sum of a list PrusaSlicer writes as `1.5, 2.5`, one value per tool. */
const sumOf = (text: string): number | undefined => {
  let total = 0;
  let found = false;
  for (const part of text.split(',')) {
    const value = Number(part.trim());
    if (part.trim() !== '' && Number.isFinite(value)) {
      total += value;
      found = true;
    }
  }
  return found ? total : undefined;
};

export class GcodeParser {
  readonly #points = new Column(f32, 3 * 4096);
  readonly #kinds = new Column(u8);
  readonly #tools = new Column(u8);
  readonly #widths = new Column(f32);
  readonly #heights = new Column(f32);
  readonly #speeds = new Column(f32);
  readonly #fans = new Column(u8);
  readonly #temperatures = new Column(u16);
  readonly #perMM = new Column(f32);
  readonly #travels = new Column(u32);
  readonly #retractions = new Column(u32);
  readonly #unretractions = new Column(u32);
  readonly #seams = new Column(u32);
  /** The layers the `;LAYER_CHANGE` comments mark. */
  readonly #marked = { starts: new Column(u32), z: new Column(f32) };
  /** The layers a rise in height marks, for G-code with no such comments. */
  readonly #rising = { starts: new Column(u32), z: new Column(f32) };
  readonly #kindSeconds = new Float64Array(KINDS);
  readonly #values = new Map<string, string>();

  #rest = '';
  // Where the nozzle is on the machine, in millimetres. A G92 shifts the
  // coordinates the G-code writes; the shift of each axis is kept apart, so
  // the path is always drawn where the nozzle really went.
  #x = 0;
  #y = 0;
  #z = 0;
  #shiftX = 0;
  #shiftY = 0;
  #shiftZ = 0;
  #e = 0;
  /** Millimetres per unit the G-code writes in: 1, or 25.4 after G20. */
  #unit = 1;
  #relative = false;
  #relativeE = false;
  #feed = 0;
  #kind = CUSTOM;
  #width = 0;
  #height = 0;
  #fan = 0;
  #tool = 0;
  #toolCount = 1;
  #temperature = [0];
  #segments = 0;
  #sawLayerChange = false;
  /** The marked layer is waiting for its `;Z:`. */
  #wantZ = false;
  #lastKind = TRAVEL;
  /** The height of the last layer a rise in height started. */
  #risingTop = 0;
  // Values read off the line being parsed. They are fields so the number
  // reader can hand back where it stopped without allocating a pair.
  #at = 0;
  #has = 0;
  /** The letters on the line, with or without a number, as G28 X writes them. */
  #named = 0;
  #params = new Float64Array(26);

  constructor() {
    this.#points.push(0);
    this.#points.push(0);
    this.#points.push(0);
    this.#marked.starts.push(0);
    this.#marked.z.push(0);
  }

  /** Reads the next piece of text. A line may end in the next piece. */
  write(text: string): void {
    let start = 0;
    let chunk = text;
    if (this.#rest !== '') {
      chunk = this.#rest + text;
      this.#rest = '';
    }
    for (;;) {
      const end = chunk.indexOf('\n', start);
      if (end === -1) break;
      this.#line(chunk, start, end);
      start = end + 1;
    }
    if (start < chunk.length) this.#rest = chunk.slice(start);
  }

  /**
   * Takes a `key=value` or `key = value` line of metadata from outside the
   * G-code text, such as a binary file's metadata block.
   */
  meta(key: string, value: string): void {
    const name = key.trim();
    if (SUMMARY_KEYS.has(name)) this.#values.set(name, value.trim());
  }

  /** Ends the file and answers what it holds. */
  end(): Toolpath {
    if (this.#rest !== '') {
      const last = this.#rest;
      this.#rest = '';
      this.#line(last, 0, last.length);
    }
    const layers = this.#sawLayerChange ? this.#marked : this.#rising;
    if (!this.#sawLayerChange && layers.starts.length === 0) {
      layers.starts.push(0);
      layers.z.push(this.#z);
    }
    const layerStarts = layers.starts;
    layerStarts.push(this.#segments);
    return {
      points: this.#points.done(),
      kinds: this.#kinds.done(),
      tools: this.#tools.done(),
      widths: this.#widths.done(),
      heights: this.#heights.done(),
      speeds: this.#speeds.done(),
      fans: this.#fans.done(),
      temperatures: this.#temperatures.done(),
      filamentPerMM: this.#perMM.done(),
      layerStarts: layerStarts.done(),
      layerZ: layers.z.done(),
      travels: this.#travels.done(),
      retractions: this.#retractions.done(),
      unretractions: this.#unretractions.done(),
      seams: this.#seams.done(),
      kindSeconds: this.#kindSeconds.slice(),
      toolCount: this.#toolCount,
      summary: this.#summary(),
    };
  }

  #summary(): PrintSummary {
    const value = (key: string): string | undefined => this.#values.get(key);
    const number = (key: string): number | undefined => {
      const text = value(key);
      return text === undefined ? undefined : sumOf(text);
    };
    const price = number('filament_cost');
    const colours = (value('filament_colour') ?? value('extruder_colour') ?? '')
      .split(/[;,]/u)
      .map((one) => one.trim().replace(/^"|"$/gu, ''))
      .filter((one) => /^#[0-9a-f]{6}$/iu.test(one));
    const estimate = value('estimated printing time (normal mode)');
    return {
      estimatedSeconds:
        estimate === undefined ? undefined : durationOf(estimate),
      filamentGrams:
        number('total filament used [g]') ?? number('filament used [g]'),
      filamentMM: number('filament used [mm]'),
      // A profile with no price writes a cost of 0, which is not a cost.
      cost:
        price !== undefined && price > 0
          ? (number('total filament cost') ?? number('filament cost'))
          : undefined,
      filamentDiameterMM: number('filament_diameter'),
      colours,
    };
  }

  #line(text: string, start: number, end: number): void {
    let at = start;
    while (at < end && text.charCodeAt(at) <= 32) at += 1;
    if (at >= end) return;
    const first = text.charCodeAt(at);
    if (first === 59 /* ; */) {
      this.#comment(text, at + 1, end);
      return;
    }
    if (first === 71 /* G */ || first === 103) {
      this.#g(text, at + 1, end);
    } else if (first === 77 /* M */ || first === 109) {
      this.#m(text, at + 1, end);
    } else if (first === 84 /* T */ || first === 116) {
      const tool = this.#number(text, at + 1, end);
      if (this.#at > at + 1 && tool >= 0 && tool < 256) this.#toolChange(tool);
    }
  }

  #comment(text: string, start: number, end: number): void {
    const line = text.slice(start, end).trimEnd();
    if (line.startsWith('TYPE:')) {
      this.#kind = TYPE_NAMES[line.slice(5).trim()] ?? CUSTOM;
    } else if (line.startsWith('WIDTH:')) {
      this.#width = Number(line.slice(6)) || this.#width;
    } else if (line.startsWith('HEIGHT:')) {
      this.#height = Number(line.slice(7)) || this.#height;
    } else if (line === 'LAYER_CHANGE') {
      this.#layerChange();
    } else if (line.startsWith('Z:')) {
      const z = Number(line.slice(2));
      if (this.#wantZ && Number.isFinite(z)) {
        this.#marked.z.replaceLast(z);
        this.#wantZ = false;
      }
    } else if (line.startsWith(' ')) {
      const equals = line.indexOf('=');
      if (equals > 0) this.meta(line.slice(1, equals), line.slice(equals + 1));
    }
  }

  #layerChange(): void {
    if (this.#sawLayerChange) {
      this.#marked.starts.push(this.#segments);
      this.#marked.z.push(this.#z);
    } else {
      // The moves before the first layer, the start G-code's purge line among
      // them, belong to the first layer, as they do on the printer.
      this.#sawLayerChange = true;
    }
    this.#wantZ = true;
  }

  /** Reads the parameters after a command letter into #params and #has. */
  #read(text: string, start: number, end: number): void {
    this.#has = 0;
    this.#named = 0;
    let at = start;
    while (at < end) {
      const code = text.charCodeAt(at);
      if (code === 59 /* ; */) break;
      const letter = code >= 97 && code <= 122 ? code - 97 : code - 65;
      if (letter >= 0 && letter < 26) {
        this.#named |= 1 << letter;
        const value = this.#number(text, at + 1, end);
        if (this.#at > at + 1) {
          this.#params[letter] = value;
          this.#has |= 1 << letter;
          at = this.#at;
          continue;
        }
      }
      at += 1;
    }
  }

  #param(letter: string): number | undefined {
    const index = letter.charCodeAt(0) - 65;
    return (this.#has & (1 << index)) === 0 ? undefined : this.#params[index];
  }

  /**
   * A decimal number at `start`. #at says where it stopped. G-code writes no
   * exponent, and the E after a number is the next word: binary G-code
   * leaves the spaces out, as in `G1E.7F1500`.
   */
  #number(text: string, start: number, end: number): number {
    let at = start;
    while (at < end && text.charCodeAt(at) === 32) at += 1;
    let sign = 1;
    let code = text.charCodeAt(at);
    if (code === 45 /* - */) {
      sign = -1;
      at += 1;
    } else if (code === 43 /* + */) {
      at += 1;
    }
    const digits = at;
    let value = 0;
    code = text.charCodeAt(at);
    while (at < end && code >= 48 && code <= 57) {
      value = value * 10 + (code - 48);
      at += 1;
      code = text.charCodeAt(at);
    }
    if (at < end && code === 46 /* . */) {
      at += 1;
      let scale = 0.1;
      code = text.charCodeAt(at);
      while (at < end && code >= 48 && code <= 57) {
        value += (code - 48) * scale;
        scale /= 10;
        at += 1;
        code = text.charCodeAt(at);
      }
    }
    if (
      at === digits ||
      (at === digits + 1 && text.charCodeAt(digits) === 46)
    ) {
      this.#at = start;
      return 0;
    }
    this.#at = at;
    return sign * value;
  }

  #g(text: string, start: number, end: number): void {
    const command = this.#number(text, start, end);
    if (this.#at === start) return;
    this.#read(text, this.#at, end);
    switch (command) {
      case 0:
      case 1:
        this.#move();
        break;
      case 2:
      case 3:
        this.#arc(command === 2);
        break;
      case 10:
        this.#retractions.push(this.#segments);
        break;
      case 11:
        this.#unretractions.push(this.#segments);
        break;
      case 20:
        this.#unit = MM_PER_INCH;
        break;
      case 21:
        this.#unit = 1;
        break;
      case 28:
        this.#home();
        break;
      case 90:
        this.#relative = false;
        this.#relativeE = false;
        break;
      case 91:
        this.#relative = true;
        this.#relativeE = true;
        break;
      case 92:
        this.#setPosition();
        break;
    }
  }

  #m(text: string, start: number, end: number): void {
    const command = this.#number(text, start, end);
    if (this.#at === start) return;
    this.#read(text, this.#at, end);
    switch (command) {
      case 82:
        this.#relativeE = false;
        break;
      case 83:
        this.#relativeE = true;
        break;
      case 104:
      case 109: {
        const target = this.#param('S') ?? this.#param('R');
        const tool = this.#param('T') ?? this.#tool;
        if (target !== undefined && tool >= 0 && tool < 256)
          this.#temperature[tool] = Math.max(0, Math.min(65535, target));
        break;
      }
      case 106:
        this.#fan = Math.max(0, Math.min(255, this.#param('S') ?? 255));
        break;
      case 107:
        this.#fan = 0;
        break;
    }
  }

  #toolChange(tool: number): void {
    this.#tool = tool;
    this.#toolCount = Math.max(this.#toolCount, tool + 1);
    this.#temperature[tool] ??= 0;
  }

  /** Homing puts each axis it names at 0 and drops that axis's G92 shift. */
  #home(): void {
    const named = (letter: number): boolean =>
      (this.#named & (1 << letter)) !== 0;
    const any = named(X) || named(Y) || named(Z);
    if (!any || named(X)) this.#x = this.#shiftX = 0;
    if (!any || named(Y)) this.#y = this.#shiftY = 0;
    if (!any || named(Z)) this.#z = this.#shiftZ = 0;
  }

  /** G92 names the current position anew and moves nothing. */
  #setPosition(): void {
    const x = this.#length('X');
    const y = this.#length('Y');
    const z = this.#length('Z');
    const e = this.#length('E');
    if (x !== undefined) this.#shiftX = this.#x - x;
    if (y !== undefined) this.#shiftY = this.#y - y;
    if (z !== undefined) this.#shiftZ = this.#z - z;
    if (e !== undefined) this.#e = e;
  }

  /** A parameter in millimetres, whatever unit the G-code writes in. */
  #length(letter: string): number | undefined {
    const value = this.#param(letter);
    return value === undefined ? undefined : value * this.#unit;
  }

  #feedFrom(): void {
    const feed = this.#length('F');
    if (feed !== undefined && feed > 0) this.#feed = feed;
  }

  /** How far the filament moves, from the E parameter, in millimetres. */
  #filament(): number {
    const e = this.#length('E');
    if (e === undefined) return 0;
    if (this.#relativeE) return e;
    const delta = e - this.#e;
    this.#e = e;
    return delta;
  }

  /** Where an axis goes on the machine: `from`, moved or set by the G-code. */
  #target(letter: string, from: number, shift: number): number {
    const value = this.#length(letter);
    if (value === undefined) return from;
    return this.#relative ? from + value : value + shift;
  }

  #move(): void {
    this.#feedFrom();
    const x = this.#target('X', this.#x, this.#shiftX);
    const y = this.#target('Y', this.#y, this.#shiftY);
    const z = this.#target('Z', this.#z, this.#shiftZ);
    const filament = this.#filament();
    const moved = x !== this.#x || y !== this.#y || z !== this.#z;
    if (!moved) {
      if (filament < 0) this.#retractions.push(this.#segments);
      else if (filament > 0) this.#unretractions.push(this.#segments);
      if (filament !== 0) this.#addSeconds(TRAVEL, Math.abs(filament));
      return;
    }
    if (filament < 0) this.#retractions.push(this.#segments);
    this.#segment(x, y, z, filament);
  }

  #arc(clockwise: boolean): void {
    this.#feedFrom();
    const x0 = this.#x;
    const y0 = this.#y;
    const z0 = this.#z;
    const x1 = this.#target('X', x0, this.#shiftX);
    const y1 = this.#target('Y', y0, this.#shiftY);
    const z1 = this.#target('Z', z0, this.#shiftZ);
    const filament = this.#filament();
    let i = this.#length('I') ?? 0;
    let j = this.#length('J') ?? 0;
    const r = this.#length('R');
    if (r !== undefined && (x1 !== x0 || y1 !== y0)) {
      // The centre from a radius, the way Marlin finds it: a negative radius
      // takes the longer of the two arcs.
      const e = clockwise !== r < 0 ? -1 : 1;
      const dx = x1 - x0;
      const dy = y1 - y0;
      const d = Math.hypot(dx, dy);
      const h = Math.sqrt(Math.max(0, r * r - (d / 2) ** 2));
      const cx = (x0 + x1) / 2 + (e * h * -dy) / d;
      const cy = (y0 + y1) / 2 + (e * h * dx) / d;
      i = cx - x0;
      j = cy - y0;
    }
    const cx = x0 + i;
    const cy = y0 + j;
    const radius = Math.hypot(i, j);
    if (radius === 0) {
      this.#segment(x1, y1, z1, filament);
      return;
    }
    const from = Math.atan2(y0 - cy, x0 - cx);
    let sweep = Math.atan2(y1 - cy, x1 - cx) - from;
    if (clockwise) {
      if (sweep >= -1e-9) sweep -= 2 * Math.PI;
    } else if (sweep <= 1e-9) {
      sweep += 2 * Math.PI;
    }
    const pieces = Math.min(
      MAX_ARC_PIECES,
      Math.max(
        1,
        Math.ceil(Math.abs(sweep) / ARC_STEP),
        Math.ceil((Math.abs(sweep) * radius) / ARC_PIECE_MM),
      ),
    );
    for (let piece = 1; piece <= pieces; piece += 1) {
      const share = piece / pieces;
      const angle = from + sweep * share;
      const last = piece === pieces;
      this.#segment(
        last ? x1 : cx + radius * Math.cos(angle),
        last ? y1 : cy + radius * Math.sin(angle),
        z0 + (z1 - z0) * share,
        filament / pieces,
      );
    }
  }

  #addSeconds(kind: number, length: number): void {
    if (this.#feed > 0)
      this.#kindSeconds[kind] =
        (this.#kindSeconds[kind] ?? 0) + (length * 60) / this.#feed;
  }

  #segment(x: number, y: number, z: number, filament: number): void {
    const extruding = filament > 0;
    const kind = extruding ? this.#kind : TRAVEL;
    const length = Math.hypot(x - this.#x, y - this.#y, z - this.#z);
    const index = this.#segments;
    if (extruding && kind === OUTER_WALL && this.#lastKind !== OUTER_WALL)
      this.#seams.push(index);
    if (
      extruding &&
      !this.#sawLayerChange &&
      (this.#rising.z.length === 0 || z > this.#risingTop + SAME_Z)
    ) {
      this.#rising.starts.push(index);
      this.#rising.z.push(z);
      this.#risingTop = z;
    }
    this.#points.push(x);
    this.#points.push(y);
    this.#points.push(z);
    this.#kinds.push(kind);
    this.#tools.push(this.#tool);
    let width = 0;
    let height = 0;
    if (extruding) {
      height = this.#height > 0 ? this.#height : UNMARKED_HEIGHT_MM;
      width =
        this.#width > 0
          ? this.#width
          : Math.min(
              MAX_WIDTH_MM,
              Math.max(
                MIN_WIDTH_MM,
                length > 0
                  ? (filament * FILAMENT_AREA_MM2) / length / height
                  : 0,
              ),
            );
    }
    this.#widths.push(width);
    this.#heights.push(height);
    this.#speeds.push(this.#feed / 60);
    this.#fans.push(this.#fan);
    this.#temperatures.push(this.#temperature[this.#tool] ?? 0);
    this.#perMM.push(extruding && length > 0 ? filament / length : 0);
    if (!extruding) this.#travels.push(index);
    this.#addSeconds(kind, length);
    this.#lastKind = kind;
    this.#segments += 1;
    this.#x = x;
    this.#y = y;
    this.#z = z;
  }
}
