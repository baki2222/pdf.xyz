import { giveTurn } from "../pace";
import { PdfSyntaxError } from "./values";

/**
 * Where the words that give a PDF its structure stand in the bytes, found in
 * one pass over the whole file and by nothing else: no table is asked.
 *
 * Every list is bounded while it grows, and the pass lets the page answer in
 * between, so a file made of nothing but such words costs what others cost.
 */

/** The file asks for more work than any real one. */
export class LimitError extends PdfSyntaxError {
  constructor() {
    super("too much to read");
    this.name = "LimitError";
  }
}

export { giveTurn, Pace } from "../pace";

/** A real file has far fewer objects: this many need 25 MB of headers. */
const MAX_MARKS = 1_500_000;

/** Numbers in rising order, eight bytes each. */
export class Numbers {
  private list = new Float64Array(64);
  length = 0;
  push(value: number): void {
    if (this.length === MAX_MARKS) throw new LimitError();
    if (this.length === this.list.length) {
      const wider = new Float64Array(this.length * 2);
      wider.set(this.list);
      this.list = wider;
    }
    this.list[this.length] = value;
    this.length += 1;
  }
  at(index: number): number {
    return this.list[index]!;
  }
  /** How many of them are below `value`. */
  below(value: number): number {
    let low = 0;
    let high = this.length;
    while (low < high) {
      const mid = (low + high) >> 1;
      if (this.list[mid]! < value) low = mid + 1;
      else high = mid;
    }
    return low;
  }
  /** The first at or after `value`, or Infinity. */
  next(value: number): number {
    const i = this.below(value);
    return i < this.length ? this.list[i]! : Infinity;
  }
}

const table = (bytes: Iterable<number>) => {
  const out = new Uint8Array(256);
  for (const c of bytes) out[c] = 1;
  return out;
};
const codes = (text: string) => Array.from(text, (c) => c.charCodeAt(0));
const DIGITS = codes("0123456789");
const WHITE = table([0, 9, 10, 12, 13, 32]);
const DELIMITER = table(codes("()<>[]{}/%"));
const DIGIT = table(DIGITS);
/** Neither white space nor a delimiter: part of a word. */
const REGULAR = table(
  Array.from({ length: 256 }, (_, c) => c).filter(
    (c) => !WHITE[c] && !DELIMITER[c],
  ),
);

const is = (bytes: Uint8Array, at: number, word: string): boolean => {
  if (at < 0) return false;
  for (let i = 0; i < word.length; i += 1)
    if (bytes[at + i] !== word.charCodeAt(i)) return false;
  return true;
};
const hex = (c: number | undefined): number => {
  const v = c === undefined ? NaN : parseInt(String.fromCharCode(c), 16);
  return Number.isNaN(v) ? -1 : v;
};
/** Is the name whose first letter is at `at` this one, `#` spellings too? */
function nameIs(bytes: Uint8Array, at: number, word: string): boolean {
  let p = at;
  for (let i = 0; i < word.length; i += 1) {
    let c = bytes[p];
    p += 1;
    if (c === 0x23) {
      c = hex(bytes[p]) * 16 + hex(bytes[p + 1]);
      p += 2;
    }
    if (c !== word.charCodeAt(i)) return false;
  }
  const after = bytes[p];
  return after === undefined || !REGULAR[after];
}

/** The number written from `from` to `to`, digits only. */
const digits = (bytes: Uint8Array, from: number, to: number) => {
  let v = 0;
  for (let i = from; i < to; i += 1) v = v * 10 + bytes[i]! - 0x30;
  return v;
};

/** The longest object number and the longest generation that are read. */
const LONGEST = [10, 5] as const;

/** `N G obj` as every writer spells it, or null. */
function header(b: Uint8Array, obj: number) {
  let i = obj - 1;
  while (i >= 0 && WHITE[b[i]!]) i -= 1;
  const genTo = i + 1;
  while (i >= 0 && DIGIT[b[i]!]) i -= 1;
  const genFrom = i + 1;
  if (genTo === obj || genFrom === genTo) return null;
  while (i >= 0 && WHITE[b[i]!]) i -= 1;
  const numTo = i + 1;
  while (i >= 0 && DIGIT[b[i]!]) i -= 1;
  if (numTo === genFrom || i + 1 === numTo) return null;
  if (numTo - i - 1 > LONGEST[0] || genTo - genFrom > LONGEST[1]) return null;
  return {
    at: i + 1,
    num: digits(b, i + 1, numTo),
    gen: digits(b, genFrom, genTo),
  };
}

export interface Marks {
  readonly bytes: Uint8Array;
  /** Every `N G obj`, whatever stands around it: in a stream or a comment too. */
  readonly headers: {
    readonly at: Numbers;
    readonly num: Numbers;
    readonly gen: Numbers;
    /** Offset past `obj`. */
    readonly body: Numbers;
  };
  readonly endobj: Numbers;
  readonly endstream: Numbers;
  /** `xref`, the end of `startxref` included. */
  readonly xref: Numbers;
  readonly trailer: Numbers;
  /** The names of the objects that a file read by scanning starts from. */
  readonly kinds: Numbers;
  /** `/ByteRange`, however the name is spelled. */
  readonly range: Numbers;
}

const KINDS = ["ObjStm", "XRef", "Catalog"];
const HOT = table(codes("jmfr/"));
const STEP = 8 * 2 ** 20;

export async function findMarks(b: Uint8Array): Promise<Marks> {
  const list = () => new Numbers();
  const marks: Marks = {
    bytes: b,
    headers: { at: list(), num: list(), gen: list(), body: list() },
    endobj: list(),
    endstream: list(),
    xref: list(),
    trailer: list(),
    kinds: list(),
    range: list(),
  };
  const object = (at: number) => {
    if (is(b, at - 3, "end")) {
      marks.endobj.push(at - 3);
      return;
    }
    const after = b[at + 3];
    if (after !== undefined && REGULAR[after]) return;
    const found = header(b, at);
    if (!found) return;
    marks.headers.at.push(found.at);
    marks.headers.num.push(found.num);
    marks.headers.gen.push(found.gen);
    marks.headers.body.push(at + 3);
  };
  for (let from = 0; from < b.length; from += STEP) {
    const to = Math.min(b.length, from + STEP);
    for (let i = from; i < to; i += 1) {
      const c = b[i]!;
      if (HOT[c] === 0) continue;
      if (c === 0x6a) {
        if (is(b, i - 2, "ob")) object(i - 2);
      } else if (c === 0x6d) {
        if (is(b, i - 8, "endstrea")) marks.endstream.push(i - 8);
      } else if (c === 0x66) {
        if (is(b, i - 3, "xre")) marks.xref.push(i - 3);
      } else if (c === 0x72) {
        if (is(b, i - 6, "traile")) marks.trailer.push(i - 6);
      } else if (nameIs(b, i + 1, "ByteRange")) marks.range.push(i);
      else if (KINDS.some((kind) => nameIs(b, i + 1, kind)))
        marks.kinds.push(i);
    }
    if (to < b.length) await giveTurn();
  }
  return marks;
}
