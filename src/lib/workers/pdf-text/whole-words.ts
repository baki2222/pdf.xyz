/**
 * Words in Indian scripts, whole (2026-12-27).
 *
 * `pdftotext` cuts many of them in two: `./drawn-stretches` says why, and
 * which letters of a page stand together. Here the pieces poppler gave are
 * put together by that, before anything reads its answer. The letters are
 * always poppler's own; pdf.js only says where they stand (`./drawn-glyphs`).
 *
 * Two pieces are joined only where the cut is beside a letter of an Indian
 * script and both start inside one stretch. Everything else in the answer is
 * the bytes poppler wrote, and a page that is not read (too many glyphs, no
 * time left, a file pdf.js will not open) is the whole answer unchanged.
 */
import {
  AttemptAbortedError,
  isAttemptAbort,
  throwIfAttemptAborted,
} from "../attempt-abort";
import { inTurns } from "../breathe";
import type { GlyphReader, PageOfWords } from "./drawn-glyphs";
import { firstFrom, type Stretch, stretchSteps } from "./drawn-stretches";
import { decodeXmlEntities } from "./parse";
import { RIGHT_TO_LEFT } from "./reading-letters";

/** The most time a document's glyphs may take, inside the reader's own. */
export const WHOLE_WORDS_MS = 30_000;

/** A letter of a script from Devanagari to Sinhala. */
const INDIC = "\\u0900-\\u0dff";
const STARTS_INDIC = new RegExp(`^[${INDIC}]`, "u");
const ENDS_INDIC = new RegExp(`[${INDIC}]$`, "u");

/** Is a cut between these two one to ask about? */
const isAsked = (before: string, after: string) =>
  (ENDS_INDIC.test(before) || STARTS_INDIC.test(after)) &&
  !RIGHT_TO_LEFT.test(before) &&
  !RIGHT_TO_LEFT.test(after);

/** A word of poppler's answer, its numbers as they are written there. */
interface Word {
  /** Where its element is in the page's part of the answer. */
  at: number;
  end: number;
  /** As written, so with `&amp;` for "&". */
  text: string;
  box: readonly [string, string, string, string];
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}

/** Where a word starts: in which stretch, and at which of its glyphs. */
interface Home {
  stretch: number;
  glyph: number;
}

/** One word of the finished page: one piece, or several in drawn order. */
interface Whole {
  parts: { word: Word; home: Home | null }[];
  text: string;
}

/** What `-layout` text needs to know of a page to be joined the same way. */
export interface PageJoins {
  /** The joined words, with their neighbours on the printed row. */
  joined: Joined[];
  /** Words side by side that hold the letters of one, and are not one. */
  apart: Beside[];
}
export interface Beside {
  key: string;
  before: string | undefined;
  after: string | undefined;
}
interface Joined extends Beside {
  text: string;
  parts: number;
}

const PAGE = /<page\b[^<>]*>/gi;
const TOKEN = /<line\b[^<>]*>|<word\b([^<>]*)>([^<]*)<\/word>/gi;
const NUMBER = (name: string) => new RegExp(`\\b${name}="([\\d.-]+)"`, "i");
const SIDES = ["xMin", "yMin", "xMax", "yMax"].map(NUMBER);
const [WIDTH, HEIGHT] = ["width", "height"].map(NUMBER);

/** The answer cut at its pages: what is before the first, then each. */
function pageParts(xhtml: string): string[] {
  const parts: string[] = [];
  let from = 0;
  for (const { index } of xhtml.matchAll(PAGE)) {
    parts.push(xhtml.slice(from, index));
    from = index;
  }
  parts.push(xhtml.slice(from));
  return parts;
}

/** The lines of a page's part, each its words in the order they are given. */
function linesOf(part: string): Word[][] {
  const lines: Word[][] = [];
  for (const m of part.matchAll(TOKEN)) {
    const [whole, attrs, text] = m;
    if (text === undefined) {
      lines.push([]);
      continue;
    }
    const box = SIDES.map((side) => side.exec(attrs!)?.[1]);
    if (box.some((side) => side === undefined) || text.trim() === "") continue;
    const [x0, y0, x1, y1] = box.map(Number) as [
      number,
      number,
      number,
      number,
    ];
    if (lines.length === 0) lines.push([]);
    lines.at(-1)!.push({
      at: m.index,
      end: m.index + whole.length,
      text,
      box: box as unknown as Word["box"],
      x0,
      y0,
      x1,
      y1,
    });
  }
  return lines;
}

/** Could poppler have cut a word of an Indian script on this page? */
const mayBeCut = (part: string) =>
  [...part.matchAll(TOKEN)].some(
    ([, , text], i, all) => i > 0 && isAsked(all[i - 1]![2] ?? "", text ?? ""),
  );

/** So near its start in the stretch a word is that one, in ems. */
const AT_START = 0.12;
/** A word's line is no higher in its box than this part of it. */
const LINE_FROM_TOP = 0.3;
/** So many glyphs on each side are looked at for a word's start. */
const MANY_STARTS = 64;
/**
 * So many looks a page may take. A page of prose takes a few dozen a word; a
 * word with a box as high as the page asks for every line of it. The words
 * after that keep poppler's pieces.
 */
const MANY_LOOKS = 5_000_000;
/** No word is in more pieces than this: poppler cuts a long one into ten. */
export const MOST_PARTS = 40;

interface Start extends Home {
  x: number;
}

/** Finds the {@link Home} of a word, by where it starts. */
function homes(stretches: readonly Stretch[]): (word: Word) => Home | null {
  const rows = new Map<number, Start[]>();
  let largest = 0;
  stretches.forEach((s, stretch) => {
    largest = Math.max(largest, s.size);
    const key = Math.round(s.y);
    let row = rows.get(key);
    if (!row) rows.set(key, (row = []));
    for (const [glyph, x] of s.starts.entries())
      row.push({ stretch, glyph, x });
  });
  for (const row of rows.values()) row.sort((a, b) => a.x - b.x);
  const lines = [...rows].sort(([a], [b]) => a - b);
  let looks = 0;

  return ({ x0, y0, x1, y1 }) => {
    let best: Home | null = null;
    let least = Infinity;
    const top = y0 + LINE_FROM_TOP * (y1 - y0);
    const look = ({ stretch, glyph, x }: Start): boolean => {
      looks += 1;
      const off = Math.abs(x - x0);
      if (off > least || off > AT_START * largest) return false;
      const s = stretches[stretch]!;
      const near = AT_START * s.size;
      if (off > near || s.to < x1 - near || s.y < top || s.y > y1 + 0.5)
        return true;
      // Two that start at one place are told apart by where they end.
      const d = off + 1e-3 * Math.min(1, Math.abs(s.ends[glyph]! - x1));
      const same = Math.abs(d - least) <= 1e-6;
      const first =
        same &&
        best !== null &&
        (stretch - best.stretch || glyph - best.glyph) < 0;
      if (same ? !first : d > least) return true;
      best = { stretch, glyph };
      least = d;
      return true;
    };
    const last = Math.ceil(y1 + 0.5);
    for (let n = firstFrom(lines, Math.floor(top), ([y]) => y); ; n++) {
      const [y, row] = lines[n] ?? [Infinity, []];
      if (y > last) break;
      if (++looks > MANY_LOOKS) return null;
      const from = firstFrom(row, x0, (s) => s.x);
      for (let k = from; k < Math.min(row.length, from + MANY_STARTS); k++)
        if (!look(row[k]!)) break;
      for (let k = from - 1; k >= Math.max(0, from - MANY_STARTS); k--)
        if (!look(row[k]!)) break;
    }
    return best;
  };
}

/** How many words back, and lines, the piece before may be. */
const WORDS_BACK = 3;
const LINES_BACK = 11;

/** `lines` with the pieces of each word in one. */
function joinLines(
  lines: readonly (readonly Word[])[],
  homeOf: (word: Word) => Home | null,
): Whole[][] {
  const out: Whole[][] = [];
  const startsIn = (whole: Whole, home: Home) =>
    whole.parts[0]!.home?.stretch === home.stretch;
  const put = (line: Whole[], word: Word, home: Home | null): boolean => {
    if (!home) return false;
    const whole = line
      .slice(-WORDS_BACK)
      .reverse()
      .find((w) => startsIn(w, home));
    if (!whole) return false;
    const { parts, text } = whole;
    if (parts.length === MOST_PARTS) return false;
    const asked =
      isAsked(text, word.text) ||
      (home.glyph < parts[0]!.home!.glyph && isAsked(word.text, text));
    if (!asked) return false;
    parts.push({ word, home });
    parts.sort((a, b) => a.home!.glyph - b.home!.glyph);
    whole.text = parts.map((p) => p.word.text).join("");
    return true;
  };
  for (const words of lines) {
    const line: Whole[] = [];
    for (const word of words) {
      const home = homeOf(word);
      // A line may begin with the rest of a word of one before it.
      const before =
        line.length === 0 && home && home.glyph > 0
          ? out
              .slice(-LINES_BACK)
              .reverse()
              .find((l) => l.slice(-WORDS_BACK).some((w) => startsIn(w, home)))
          : undefined;
      if ((before && put(before, word, home)) || put(line, word, home))
        continue;
      line.push({ parts: [{ word, home }], text: word.text });
    }
    out.push(line);
  }
  return out;
}

/** The part with the joined words in place of their pieces. */
function written(part: string, lines: readonly Whole[][]): string {
  const changes: { at: number; end: number; text: string }[] = [];
  for (const { parts, text } of lines.flat()) {
    if (parts.length === 1) continue;
    const words = parts.map((p) => p.word);
    const side = (i: 0 | 1 | 2 | 3) =>
      words.map((w) => w.box[i]).reduce((a, b) => (i < 2 === +a <= +b ? a : b));
    const first = words.reduce((a, b) => (a.at < b.at ? a : b));
    for (const word of words)
      changes.push({
        at: word.at,
        end: word.end,
        text:
          word === first
            ? `<word xMin="${side(0)}" yMin="${side(1)}" xMax="${side(2)}" yMax="${side(3)}">${text}</word>`
            : "",
      });
  }
  if (changes.length === 0) return part;
  let out = "";
  let from = 0;
  for (const { at, end, text } of changes.sort((a, b) => a.at - b.at)) {
    out += part.slice(from, at) + text;
    from = end;
  }
  return out + part.slice(from);
}

/** A word's letters in one order: `-layout` may print a sign elsewhere. */
export const keyOf = (text: string) => [...text].sort().join("");

/** What was joined on the page, seen as rows of print. */
function joinsOf(lines: readonly Whole[][]): PageJoins {
  const placed = lines.flat().map((whole) => {
    const words = whole.parts.map((p) => p.word);
    const y0 = Math.min(...words.map((w) => w.y0));
    const y1 = Math.max(...words.map((w) => w.y1));
    return {
      text: decodeXmlEntities(whole.text),
      parts: words.length,
      x: Math.min(...words.map((w) => w.x0)),
      middle: (y0 + y1) / 2,
      height: y1 - y0,
    };
  });
  const joined: Joined[] = [];
  const apart: Beside[] = [];
  const keys = new Set(
    placed.filter((w) => w.parts > 1).map((w) => keyOf(w.text)),
  );
  if (keys.size === 0) return { joined, apart };
  const most = Math.max(...placed.map((w) => w.parts));
  const longest = Math.max(...[...keys].map((k) => k.length));
  const rows: (typeof placed)[] = [];
  for (const word of placed.sort((a, b) => a.middle - b.middle)) {
    const first = rows.at(-1)?.[0];
    if (first && word.middle - first.middle <= first.height / 2)
      rows.at(-1)!.push(word);
    else rows.push([word]);
  }
  for (const row of rows) {
    row.sort((a, b) => a.x - b.x);
    row.forEach(({ text, parts }, i) => {
      const before = row[i - 1]?.text;
      if (parts > 1)
        joined.push({
          key: keyOf(text),
          text,
          parts,
          before,
          after: row[i + 1]?.text,
        });
      let run = text;
      for (let j = i + 1; j < row.length && j - i <= most; j++) {
        run += row[j]!.text;
        if (run.length > longest) break;
        const key = keyOf(run);
        if (keys.has(key)) apart.push({ key, before, after: row[j + 1]?.text });
      }
    });
  }
  return { joined, apart };
}

/** One page's part of the answer with whole words, and what was joined. */
export function joinPage(
  part: string,
  stretches: readonly Stretch[],
): { part: string; joins: PageJoins } {
  const lines = joinLines(linesOf(part), homes(stretches));
  return { part: written(part, lines), joins: joinsOf(lines) };
}

export interface WholeWords {
  xhtml: string;
  /** By page number, for the pages where a word was joined. */
  pages: ReadonlyMap<number, PageJoins>;
}

/**
 * `-bbox-layout`'s answer for `bytes` with the words of Indian scripts whole.
 * The same string when there is none, or nothing to join. Never throws but
 * for an attempt that has been stopped.
 */
export async function wholeWords(
  xhtml: string,
  bytes: Uint8Array,
  options: { deadline: number; signal?: AbortSignal; read: GlyphReader },
): Promise<WholeWords> {
  const { deadline, signal } = options;
  const parts = pageParts(xhtml);
  const asked = parts.flatMap((part, pageNumber): PageOfWords[] => {
    if (pageNumber === 0 || !mayBeCut(part)) return [];
    const [tag] = part.split(">", 1);
    return [
      {
        pageNumber,
        width: Number(WIDTH!.exec(tag!)?.[1]),
        height: Number(HEIGHT!.exec(tag!)?.[1]),
      },
    ];
  });
  const pages = new Map<number, PageJoins>();
  if (asked.length === 0) return { xhtml, pages };
  try {
    await options.read(bytes, asked, deadline, async (pageNumber, glyphs) => {
      throwIfAttemptAborted(signal);
      if (!glyphs) return;
      const stretches = await inTurns(stretchSteps(glyphs), signal);
      const { part, joins } = joinPage(parts[pageNumber]!, stretches);
      if (joins.joined.length === 0) return;
      parts[pageNumber] = part;
      pages.set(pageNumber, joins);
    });
  } catch (error) {
    if (signal?.aborted || isAttemptAbort(error))
      throw new AttemptAbortedError();
    // The pages it did not come to keep poppler's own words.
  }
  return pages.size === 0 ? { xhtml, pages } : { xhtml: parts.join(""), pages };
}
