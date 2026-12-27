/**
 * A `/ToUnicode` table: read with the form Ghostscript would write for each
 * value beside it (`./gs-letters`), and written small.
 *
 * The table can be a stranger's, so it is read in one pass, and the codes
 * its ranges name are counted against a budget: a line of a few bytes may
 * name 65,536 of them.
 */
import { ghostscriptLetters, type ValueIn } from "./gs-letters";

/** Letters as the lower-case hex of UTF-16BE: `09a609cd`. */
export type Letters = string;

export interface TableEntry {
  /** Null for a value that is not whole UTF-16 units, or is empty. */
  letters: Letters | null;
  /** What Ghostscript writes for it. More than one when it is given twice. */
  damaged: Letters[];
}

export interface ToUnicodeTable {
  entries: Map<number, TableEntry>;
  /** Bytes in a code: 1 or 2. */
  codeBytes: 1 | 2;
  /**
   * Some of it is not read here: the table it is built on (`usecmap`), a
   * value that is a glyph's name, one far too long for a glyph's letters, or
   * what came after the place where the stream was cut off.
   */
  partial: boolean;
}

/** What one file's tables may name in all. A font has at most 65,536 codes. */
export interface CodeBudget {
  left: number;
}
export class TableTooLargeError extends Error {}

type Token =
  | { kind: "hex"; bytes: number[] }
  | { kind: "word"; text: string }
  | { kind: "open" }
  | { kind: "close" };

const SPACE = new Set([0, 9, 10, 12, 13, 32]);
const LT = 0x3c;
const GT = 0x3e;
const OPEN = 0x5b;
const CLOSE = 0x5d;
const PERCENT = 0x25;
const SLASH = 0x2f;
const PAREN = 0x28;
const PAREN_END = 0x29;
const BACKSLASH = 0x5c;
const DELIMITERS = new Set([LT, GT, OPEN, CLOSE, PERCENT, SLASH, PAREN]);

function hexDigit(c: number): number {
  if (c >= 0x30 && c <= 0x39) return c - 0x30;
  const low = c | 0x20;
  return low >= 0x61 && low <= 0x66 ? low - 0x57 : -1;
}

function* tokens(data: Uint8Array): Generator<Token> {
  let i = 0;
  while (i < data.length) {
    const c = data[i]!;
    if (SPACE.has(c)) i += 1;
    else if (c === PERCENT) {
      while (i < data.length && data[i] !== 10 && data[i] !== 13) i += 1;
    } else if (c === PAREN) {
      // A string: none is a value here, but one may hold a bracket.
      let depth = 0;
      for (; i < data.length; i += 1) {
        if (data[i] === BACKSLASH) i += 1;
        else if (data[i] === PAREN) depth += 1;
        else if (data[i] === PAREN_END && --depth === 0) break;
      }
      i += 1;
    } else if (c === OPEN || c === CLOSE) {
      i += 1;
      yield c === OPEN ? { kind: "open" } : { kind: "close" };
    } else if (c === LT && data[i + 1] !== LT) {
      const digits: number[] = [];
      for (i += 1; i < data.length && data[i] !== GT; i += 1) {
        const digit = hexDigit(data[i]!);
        if (digit >= 0) digits.push(digit);
      }
      i += 1;
      if (digits.length % 2) digits.push(0);
      const bytes: number[] = [];
      for (let d = 0; d < digits.length; d += 2)
        bytes.push(digits[d]! * 16 + digits[d + 1]!);
      yield { kind: "hex", bytes };
    } else if (c === LT || c === GT) {
      i += 1;
    } else {
      const from = i;
      i += 1;
      while (
        i < data.length &&
        !SPACE.has(data[i]!) &&
        !DELIMITERS.has(data[i]!)
      )
        i += 1;
      yield {
        kind: "word",
        text: String.fromCharCode(
          ...data.subarray(from, Math.min(i, from + 40)),
        ),
      };
    }
  }
}

const number = (bytes: readonly number[]) =>
  bytes.reduce((n, byte) => n * 256 + byte, 0);
const toHex = (bytes: readonly number[]) =>
  bytes.map((b) => b.toString(16).padStart(2, "0")).join("");

/** The letters `offset` places into a range: its last unit counts on. */
function lettersAt(bytes: readonly number[], offset: number): Letters | null {
  if (bytes.length === 1) return lettersAt([0, bytes[0]!], offset);
  if (bytes.length === 0 || bytes.length % 2) return null;
  const last = (bytes.at(-2)! * 256 + bytes.at(-1)! + offset) & 0xffff;
  return toHex(bytes.slice(0, -2)) + last.toString(16).padStart(4, "0");
}

/** A glyph stands for some letters; a value of kilobytes is no such thing. */
const MAX_VALUE_BYTES = 256;
/** Definitions of one code that are remembered. */
const MAX_DAMAGED = 4;

export function readToUnicode(
  data: Uint8Array,
  budget: CodeBudget,
): ToUnicodeTable {
  const entries = new Map<number, TableEntry>();
  let codeBytes = 0;
  let partial = false;
  let ended = false;
  let section: "bfchar" | "bfrange" | "space" | null = null;
  let operands: number[][] = [];
  let list: number[][] | null = null;

  const define = (
    code: number,
    value: readonly number[],
    how: ValueIn,
    offset: number,
  ) => {
    if ((budget.left -= 1) < 0) throw new TableTooLargeError();
    if (value.length > MAX_VALUE_BYTES) partial = true;
    if (code > 0xffff || value.length > MAX_VALUE_BYTES) return;
    const damaged = ghostscriptLetters(value, how, offset);
    const before = entries.get(code)?.damaged ?? [];
    entries.set(code, {
      // Given twice, the last one counts, as readers take it.
      letters: lettersAt(value, offset),
      damaged:
        before.includes(damaged) || before.length >= MAX_DAMAGED
          ? before
          : [...before, damaged],
    });
  };

  for (const token of tokens(data)) {
    if (token.kind === "word") {
      const { text } = token;
      if (text === "beginbfchar") section = "bfchar";
      else if (text === "beginbfrange") section = "bfrange";
      else if (text === "begincodespacerange") section = "space";
      else if (text.startsWith("end")) section = null;
      else if (text === "usecmap") partial = true;
      if (text === "endcmap") ended = true;
      // A glyph's name in the place of a value: that code is not read.
      if (section && text[0] === "/" && (operands.length || list))
        partial = true;
      operands = [];
      list = null;
      continue;
    }
    if (section === null) continue;
    if (token.kind === "open") list = [];
    else if (token.kind === "close") {
      const [low] = operands;
      if (section === "bfrange" && low && operands.length === 2)
        (list ?? []).forEach((value, n) =>
          define(number(low) + n, value, "range", 0),
        );
      operands = [];
      list = null;
    } else if (list) list.push(token.bytes);
    else {
      operands.push(token.bytes);
      if (section === "space") {
        codeBytes = Math.max(codeBytes, token.bytes.length);
        operands = [];
      } else if (section === "bfchar" && operands.length === 2) {
        define(number(operands[0]!), operands[1]!, "char", 0);
        operands = [];
      } else if (section === "bfrange" && operands.length === 3) {
        const [low, high, value] = operands as [number[], number[], number[]];
        const from = number(low);
        const to = Math.min(number(high), 0xffff);
        for (let code = from; code <= to; code += 1)
          define(code, value, "range", code - from);
        operands = [];
      }
    }
  }
  return {
    entries,
    codeBytes: codeBytes === 1 ? 1 : 2,
    partial: partial || !ended,
  };
}

/** The most lines one block of a table may have (Adobe TN 5014). */
const BLOCK = 100;

/** A table that gives `letters` and nothing else. */
export function writeToUnicode(
  letters: ReadonlyMap<number, Letters>,
  codeBytes: 1 | 2,
): string {
  const code = (n: number) =>
    `<${n.toString(16).padStart(codeBytes * 2, "0")}>`;
  const chars: string[] = [];
  const ranges: string[] = [];
  const sorted = [...letters].sort(([a], [b]) => a - b);
  for (let i = 0; i < sorted.length;) {
    const [from, value] = sorted[i]!;
    let n = 1;
    // One letter each, counting up, inside one last byte of code and value.
    while (
      value.length === 4 &&
      i + n < sorted.length &&
      sorted[i + n]![0] === from + n &&
      (from & 0xff) + n <= 0xff &&
      (parseInt(value, 16) & 0xff) + n <= 0xff &&
      sorted[i + n]![1] ===
        (parseInt(value, 16) + n).toString(16).padStart(4, "0")
    )
      n += 1;
    if (n === 1) chars.push(`${code(from)}<${value}>`);
    else ranges.push(`${code(from)}${code(from + n - 1)}<${value}>`);
    i += n;
  }
  const blocks = (lines: string[], name: string) => {
    let out = "";
    for (let i = 0; i < lines.length; i += BLOCK) {
      const block = lines.slice(i, i + BLOCK);
      out += `${block.length} begin${name}\n${block.join("\n")}\nend${name}\n`;
    }
    return out;
  };
  return `/CIDInit /ProcSet findresource begin
12 dict begin
begincmap
/CIDSystemInfo<</Registry(Adobe)/Ordering(UCS)/Supplement 0>>def
/CMapName/Adobe-Identity-UCS def
/CMapType 2 def
1 begincodespacerange
${code(0)}${code(256 ** codeBytes - 1)}
endcodespacerange
${blocks(chars, "bfchar")}${blocks(ranges, "bfrange")}endcmap
CMapName currentdict /CMap defineresource pop
end end
`;
}
