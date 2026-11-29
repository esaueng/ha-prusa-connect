// The MeatPack decoder, for the G-code blocks of a binary G-code file.
// MeatPack packs the fifteen characters G-code uses most into four bits each,
// two to a byte, the first character in the low half. The value 15 says the
// character is not one of them, and the whole character follows in a byte of
// its own. Two 0xFF bytes and a command byte switch packing on and off, and
// switch the space for an E when the writer leaves the spaces out.

const SIGNAL = 0xff;
const ENABLE = 0xfb;
const DISABLE = 0xfa;
const RESET = 0xf9;
const NO_SPACES = 0xf7;
const SPACES = 0xf6;
const ESCAPE = 0b1111;
const NEWLINE = 10;

const TABLE = '0123456789. \nGX';
const TABLE_NO_SPACES = '0123456789.E\nGX';

/** Decodes MeatPack bytes into text, keeping its state across blocks. */
export class MeatPack {
  #packing = false;
  #noSpaces = false;
  /** 0xFF bytes seen in a row, waiting for a command byte. */
  #signals = 0;
  /** Full characters still to come after a byte with an escaped half. */
  #pending = 0;
  /** A packed character that comes after an escaped one in the same byte. */
  #after: number | undefined;
  readonly #text = new TextDecoder();

  decode(input: Uint8Array): string {
    const out: number[] = [];
    for (const byte of input) {
      if (this.#signals === 1) {
        if (byte === SIGNAL) {
          this.#signals = 2;
          continue;
        }
        // One 0xFF alone is data: in a packed stream, two escaped halves.
        this.#signals = 0;
        this.#data(SIGNAL, out);
      } else if (this.#signals === 2) {
        this.#signals = 0;
        this.#command(byte);
        continue;
      }
      if (this.#pending > 0) {
        this.#full(byte, out);
      } else if (byte === SIGNAL) {
        this.#signals = 1;
      } else {
        this.#data(byte, out);
      }
    }
    // The bytes are UTF-8, and a character may end in the next block.
    return this.#text.decode(Uint8Array.from(out), { stream: true });
  }

  /** True when the bytes so far end between two characters. */
  get finished(): boolean {
    return this.#pending === 0 && this.#signals === 0;
  }

  /** A character an escaped half announced, then the packed one after it. */
  #full(byte: number, out: number[]): void {
    out.push(byte);
    this.#pending -= 1;
    if (this.#pending === 0 && this.#after !== undefined) {
      out.push(this.#after);
      this.#after = undefined;
    }
  }

  #command(byte: number): void {
    switch (byte) {
      case ENABLE:
        this.#packing = true;
        break;
      case DISABLE:
        this.#packing = false;
        break;
      case RESET:
        this.#packing = false;
        this.#noSpaces = false;
        break;
      case NO_SPACES:
        this.#noSpaces = true;
        break;
      case SPACES:
        this.#noSpaces = false;
        break;
    }
  }

  #data(byte: number, out: number[]): void {
    if (!this.#packing) {
      out.push(byte);
      return;
    }
    const table = this.#noSpaces ? TABLE_NO_SPACES : TABLE;
    const low = byte & 0x0f;
    const high = byte >> 4;
    const lowChar = table.charCodeAt(low);
    const highChar = table.charCodeAt(high);
    if (low === ESCAPE && high === ESCAPE) {
      this.#pending = 2;
    } else if (lowChar === NEWLINE) {
      // A line's end fills the byte: the half after it is padding.
      out.push(lowChar);
    } else if (low === ESCAPE) {
      this.#pending = 1;
      this.#after = highChar;
    } else if (high === ESCAPE) {
      out.push(lowChar);
      this.#pending = 1;
    } else {
      out.push(lowChar, highChar);
    }
  }
}
