/**
 * A PDF value lexer that keeps what a signature check needs and a rendering
 * parser throws away: where each token sits in the file, and whether a
 * dictionary named the same key twice (readers disagree about which one
 * counts, so a duplicate `/Contents` or `/ByteRange` proves nothing).
 *
 * It is strict on purpose. Anything it does not recognise throws
 * {@link PdfSyntaxError}, and every caller turns that into "could not be
 * checked", never into a verdict.
 */

export class PdfSyntaxError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "PdfSyntaxError";
  }
}

export interface PdfDict {
  readonly t: "dict";
  readonly map: Map<string, PdfValue>;
  /** Keys written more than once, or in a way readers take differently. */
  readonly repeated: ReadonlySet<string>;
}
/** Most dictionaries repeat nothing, and they share this. */
export const NONE: ReadonlySet<string> = new Set();

export interface PdfString {
  readonly t: "str";
  /** Decoded bytes; in an encrypted file still encrypted, see {@link RawPdf.plain}. */
  readonly bytes: Uint8Array;
  /** The object it stands in: its key is made from that. */
  readonly owner?: PdfOwner;
  readonly hex: boolean;
  /** Offsets of the token, its delimiters included. */
  readonly from: number;
  readonly to: number;
}

export interface PdfOwner {
  readonly num: number;
  readonly gen: number;
}

export interface PdfStream {
  readonly t: "stream";
  readonly dict: PdfDict;
  /** Offset of the first byte after `stream` and its line end. */
  readonly start: number;
}

export interface PdfRefValue {
  readonly t: "ref";
  readonly num: number;
  readonly gen: number;
}

export type PdfValue =
  | { readonly t: "null" }
  | { readonly t: "bool"; readonly v: boolean }
  | { readonly t: "num"; readonly v: number; readonly int: boolean }
  | { readonly t: "name"; readonly v: string }
  | { readonly t: "arr"; readonly items: PdfValue[] }
  | PdfString
  | PdfDict
  | PdfStream
  | PdfRefValue;

const WHITE = new Set([0, 9, 10, 12, 13, 32]);
const DELIMITER = new Set(Array.from("()<>[]{}/%", (c) => c.charCodeAt(0)));
const MAX_DEPTH = 100;
export const isWhite = (c: number | undefined): boolean =>
  c !== undefined && WHITE.has(c);
const isDigit = (c: number | undefined): boolean =>
  c !== undefined && c >= 0x30 && c <= 0x39;
const isRegular = (c: number | undefined): boolean =>
  c !== undefined && !WHITE.has(c) && !DELIMITER.has(c);

const hexDigit = (c: number | undefined): number => {
  if (c === undefined) return -1;
  if (c >= 0x30 && c <= 0x39) return c - 0x30;
  if (c >= 0x41 && c <= 0x46) return c - 0x37;
  if (c >= 0x61 && c <= 0x66) return c - 0x57;
  return -1;
};

/** Bytes added one by one; an array of numbers is slow at many megabytes. */
class ByteList {
  private bytes = new Uint8Array(64);
  private length = 0;
  push(byte: number): void {
    if (this.length === this.bytes.length) {
      const wider = new Uint8Array(this.length * 2);
      wider.set(this.bytes);
      this.bytes = wider;
    }
    this.bytes[this.length] = byte;
    this.length += 1;
  }
  done(): Uint8Array {
    return this.bytes.slice(0, this.length);
  }
}

/** Values that may still be made for one file; a dictionary counts for more. */
export interface Tally {
  left: number;
  /** Made so far, those that were dropped again included. */
  made: number;
}
const DICT_COST = 5;
/** Values in one object, which is read in one go while the page waits. */
const MAX_IN_ONE = 1_000_000;

export class Lexer {
  private made = 0;
  /** The object that is read, for its strings. */
  owner?: PdfOwner;
  constructor(
    readonly bytes: Uint8Array,
    public at = 0,
    readonly end = bytes.length,
    private readonly tally?: Tally,
  ) {}

  /** Counted before a value is made, so that none is made past the limit. */
  private count(cost: number): void {
    this.made += cost;
    if (this.tally) {
      this.tally.left -= cost;
      this.tally.made += cost;
    }
    if (this.made > MAX_IN_ONE || (this.tally && this.tally.left < 0))
      this.fail("too many values");
  }

  fail(what: string): never {
    throw new PdfSyntaxError(`${what} at ${this.at}`);
  }

  private peek(ahead = 0): number | undefined {
    const i = this.at + ahead;
    return i < this.end ? this.bytes[i] : undefined;
  }

  /** White space only: a comment is left for the caller to judge. */
  white(): void {
    while (isWhite(this.peek())) this.at += 1;
  }

  /** White space and comments, as inside an object. */
  space(): void {
    for (;;) {
      this.white();
      if (this.peek() !== 0x25) return;
      while (
        this.at < this.end &&
        this.bytes[this.at] !== 10 &&
        this.bytes[this.at] !== 13
      )
        this.at += 1;
    }
  }

  /** The regular characters from here on, without moving. */
  word(max = 32): string {
    let out = "";
    while (out.length < max && isRegular(this.peek(out.length)))
      out += String.fromCharCode(this.peek(out.length)!);
    return out;
  }

  keyword(word: string): void {
    if (this.word(word.length + 1) !== word) this.fail(`expected ${word}`);
    this.at += word.length;
  }

  /** An unsigned integer that ends at a non-regular character. */
  integer(): number {
    const word = this.word(16);
    if (!/^\d{1,15}$/.test(word)) this.fail("expected an integer");
    this.at += word.length;
    return Number(word);
  }

  value(depth = 0): PdfValue {
    if (depth > MAX_DEPTH) this.fail("nested too deeply");
    this.count(1);
    this.space();
    const c = this.peek();
    if (c === undefined) this.fail("the file ends inside a value");
    if (c === 0x2f) return { t: "name", v: this.name() };
    if (c === 0x28) return this.literal();
    if (c === 0x3c)
      return this.peek(1) === 0x3c ? this.dict(depth) : this.hexString();
    if (c === 0x5b) {
      this.at += 1;
      const items: PdfValue[] = [];
      for (;;) {
        this.space();
        if (this.peek() === 0x5d) {
          this.at += 1;
          return { t: "arr", items };
        }
        items.push(this.value(depth + 1));
      }
    }
    if (isDigit(c) || c === 0x2b || c === 0x2d || c === 0x2e)
      return this.numberOrRef();
    const word = this.word();
    if (word === "true" || word === "false" || word === "null") {
      this.at += word.length;
      return word === "null"
        ? { t: "null" }
        : { t: "bool", v: word === "true" };
    }
    return this.fail("not a value");
  }

  private numberOrRef(): PdfValue {
    const word = this.word(40);
    // Some programs write "--5", "1E-05" or "0.0.5". No number but those of a
    // /ByteRange matters here, so such a one is a number without a value.
    if (!/^[-+.\deE]*\d[-+.\deE]*$/.test(word)) this.fail("bad number");
    this.at += word.length;
    const int = /^[+-]?\d+$/.test(word);
    if (/^\d{1,10}$/.test(word)) {
      const back = this.at;
      this.space();
      const gen = this.word(6);
      if (/^\d{1,5}$/.test(gen)) {
        this.at += gen.length;
        this.space();
        if (this.word(2) === "R") {
          this.at += 1;
          return { t: "ref", num: Number(word), gen: Number(gen) };
        }
      }
      this.at = back;
    }
    return { t: "num", v: Number(word), int };
  }

  /** Was the last name read written in a way readers take differently? */
  private oddName = false;
  /** Told where each name starts, for a caller that looks for some. */
  names?: (at: number) => void;
  private name(): string {
    this.names?.(this.at);
    this.oddName = false;
    this.at += 1;
    let out = "";
    while (isRegular(this.peek())) {
      let c = this.peek()!;
      if (c === 0x23) {
        const hi = hexDigit(this.peek(1));
        const lo = hexDigit(this.peek(2));
        if (hi >= 0 && lo >= 0) {
          c = hi * 16 + lo;
          this.at += 2;
          if (c === 0) this.oddName = true;
        } else this.oddName = true;
      }
      out += String.fromCharCode(c);
      this.at += 1;
    }
    return out;
  }

  private hexString(): PdfString {
    const from = this.at;
    this.at += 1;
    const out = new ByteList();
    let half = -1;
    for (;;) {
      const c = this.peek();
      if (c === undefined) this.fail("a hex string does not end");
      this.at += 1;
      if (c === 0x3e) break;
      if (isWhite(c)) continue;
      const d = hexDigit(c);
      if (d < 0) this.fail("not a hex digit");
      if (half < 0) half = d;
      else {
        out.push(half * 16 + d);
        half = -1;
      }
    }
    if (half >= 0) out.push(half * 16);
    return {
      t: "str",
      bytes: out.done(),
      hex: true,
      from,
      to: this.at,
      owner: this.owner,
    };
  }

  private literal(): PdfString {
    const from = this.at;
    this.at += 1;
    const out = new ByteList();
    let depth = 1;
    for (;;) {
      let c = this.peek();
      if (c === undefined) this.fail("a string does not end");
      this.at += 1;
      if (c === 0x28) depth += 1;
      else if (c === 0x29) {
        depth -= 1;
        if (depth === 0) break;
      } else if (c === 13) {
        if (this.peek() === 10) this.at += 1;
        c = 10;
      } else if (c === 0x5c) {
        const e = this.peek();
        if (e === undefined) this.fail("a string does not end");
        this.at += 1;
        if (e >= 0x30 && e <= 0x37) {
          let v = e - 0x30;
          for (let i = 0; i < 2; i += 1) {
            const o = this.peek();
            if (o === undefined || o < 0x30 || o > 0x37) break;
            v = v * 8 + o - 0x30;
            this.at += 1;
          }
          out.push(v & 0xff);
          continue;
        }
        if (e === 13) {
          if (this.peek() === 10) this.at += 1;
          continue;
        }
        if (e === 10) continue;
        const known = { n: 10, r: 13, t: 9, b: 8, f: 12 }[
          String.fromCharCode(e)
        ];
        out.push(known ?? e);
        continue;
      }
      out.push(c);
    }
    return {
      t: "str",
      bytes: out.done(),
      hex: false,
      from,
      to: this.at,
      owner: this.owner,
    };
  }

  private dict(depth: number): PdfDict {
    this.count(DICT_COST - 1);
    this.at += 2;
    const map = new Map<string, PdfValue>();
    let repeated: Set<string> | null = null;
    for (;;) {
      this.space();
      const c = this.peek();
      if (c === 0x3e && this.peek(1) === 0x3e) {
        this.at += 2;
        return { t: "dict", map, repeated: repeated ?? NONE };
      }
      if (c !== 0x2f) this.fail("expected a key");
      const key = this.name();
      if (map.has(key) || this.oddName) (repeated ??= new Set()).add(key);
      map.set(key, this.value(depth + 1));
    }
  }
}

/** `N G obj` and the value after it; a stream is its dictionary and start. */
export interface IndirectObject {
  readonly num: number;
  readonly gen: number;
  /** Offset of the object number. */
  readonly at: number;
  readonly value: PdfValue;
  /** Offset just past the value (or past `stream` and its line end). */
  readonly after: number;
}

export function readIndirect(
  bytes: Uint8Array,
  offset: number,
  end = bytes.length,
  want?: {
    /** The object asked for; without it, any. */
    readonly num?: number;
    readonly gen?: number;
    /** Told how many bytes the value took, also when it does not read. */
    readonly spend: (bytes: number) => void;
    readonly tally: Tally;
  },
): IndirectObject {
  const lex = new Lexer(bytes, offset, end, want?.tally);
  lex.white();
  const at = lex.at;
  const num = lex.integer();
  lex.white();
  const gen = lex.integer();
  lex.white();
  lex.keyword("obj");
  // Before the value is read: a table can name one large object many times.
  if (want?.num !== undefined && (num !== want.num || gen !== want.gen))
    lex.fail("wrong object");
  lex.owner = { num, gen };
  let value: PdfValue;
  try {
    value = lex.value();
  } finally {
    want?.spend(lex.at - at);
  }
  const back = lex.at;
  lex.space();
  if (value.t === "dict" && lex.word(7) === "stream") {
    lex.at += 6;
    if (bytes[lex.at] === 13 && bytes[lex.at + 1] === 10) lex.at += 2;
    else if (bytes[lex.at] === 10) lex.at += 1;
    else lex.fail("bad line end after stream");
    return {
      num,
      gen,
      at,
      value: { t: "stream", dict: value, start: lex.at },
      after: lex.at,
    };
  }
  return { num, gen, at, value, after: back };
}

export const dictOf = (v: PdfValue | undefined): PdfDict | null =>
  v?.t === "dict" ? v : v?.t === "stream" ? v.dict : null;

export const nameOf = (v: PdfValue | undefined): string | null =>
  v?.t === "name" ? v.v : null;

export const intOf = (v: PdfValue | undefined): number | null =>
  v?.t === "num" && v.int ? v.v : null;
