import type { PdfCompareResult } from "../compare-pdf";
import { pageTextChunks, type ExtractedTextPage } from "../text";
import {
  itemRangesFor,
  pageSearchText,
  type ItemRange,
  type SearchItem,
  type SearchMatch,
} from "../viewer-search";
import {
  normalizeComparableLine,
  normalizeComparableText,
  type ComparableLine,
} from "./lines";
import type { WordToken } from "./words";

/**
 * Compare PDF's changes, placed on the pages themselves: each changed line
 * of a result mapped to character ranges inside the text items the page's
 * selectable layer draws, so the page view marks them where they are.
 *
 * Pure. The page's items are `ViewerText.items` (pdf.js's `getTextContent`,
 * as the viewer reads them); the reading lines are the lines the comparison
 * read from the same page (`readingLinesByPage`). Both come from the same
 * items, so as a MULTISET the page's stream lines and its reading lines are
 * equal; only their ORDER can differ, where the extractor put the page in
 * reading order. A line is placed only when it can be found without a
 * guess, and flagged otherwise (`placePage`).
 */

export type ChangeKind = "removed" | "added";
export type MarkKind = ChangeKind | "line";

/** One changed line of a result, on the side it belongs to. */
export interface Change {
  /** Index of its hunk in `result.hunks`. */
  hunk: number;
  line: ComparableLine;
  kind: ChangeKind;
  /**
   * Word marks: undefined when the line has no counterpart (the whole line
   * is the change), null when a word-mark bound skipped its pair (no word is
   * known to be unchanged), else the pair's tokens.
   */
  tokens: WordToken[] | null | undefined;
}

export interface SideChanges {
  /** Changes by 1-based page. */
  byPage: Map<number, Change[]>;
  /** Per hunk, the 1-based page a move to it shows on this side. */
  target: number[];
}

/**
 * Every changed line of every hunk, by side and page, and each hunk's first
 * page on each side (its anchor page when that side has no changed line).
 * Independent of how much of the list is drawn.
 */
export function changesByPage(
  result: Pick<PdfCompareResult, "hunks" | "lines">,
): { left: SideChanges; right: SideChanges } {
  const left: SideChanges = { byPage: new Map(), target: [] };
  const right: SideChanges = { byPage: new Map(), target: [] };
  const add = (side: SideChanges, change: Change) => {
    const list = side.byPage.get(change.line.page);
    if (list) list.push(change);
    else side.byPage.set(change.line.page, [change]);
  };
  result.hunks.forEach((hunk, n) => {
    left.target.push(hunk.leftPages[0]);
    right.target.push(hunk.rightPages[0]);
    const byLeft = new Map(hunk.pairs.map((p) => [p.left, p.tokens]));
    const byRight = new Map(hunk.pairs.map((p) => [p.right, p.tokens]));
    for (const op of hunk.ops) {
      if (op.k === "removed") {
        const line = result.lines.left[op.a];
        if (line)
          add(left, {
            hunk: n,
            line,
            kind: "removed",
            tokens: byLeft.has(op.a) ? byLeft.get(op.a) : undefined,
          });
      } else if (op.k === "added") {
        const line = result.lines.right[op.b];
        if (line)
          add(right, {
            hunk: n,
            line,
            kind: "added",
            tokens: byRight.has(op.b) ? byRight.get(op.b) : undefined,
          });
      }
    }
  });
  return { left, right };
}

/**
 * Each page's lines as the comparison read them, furniture included (the
 * rank a line carries counts every line of its page), by 1-based page.
 * A page with no text has no entry.
 */
export function readingLinesByPage(
  pages: readonly Pick<ExtractedTextPage, "text" | "pageNumber">[],
): Map<number, string[]> {
  const out = new Map<number, string[]>();
  for (const chunk of pageTextChunks(pages as ExtractedTextPage[]))
    out.set(chunk.pageNumber, normalizeComparableText(chunk.text));
  return out;
}

/** One line of a page's text in stream order, normalised as the comparison normalises. */
export interface StreamLine {
  norm: string;
  /** Where the raw line starts in `pageSearchText(items).text`. */
  rawFrom: number;
  /**
   * For each character of `norm`, its offset in the raw line (a collapsed
   * run of spaces maps to its first character); the last entry is the
   * offset just after the last kept character.
   */
  map: Int32Array;
}

const WHITE = /\s/;

/**
 * A raw line normalised by the rule of `normalizeComparableLine` (runs of
 * spaces and tabs to one space, then trimmed), keeping where each kept
 * character came from.
 */
function mapLine(raw: string): { norm: string; map: Int32Array } {
  const chars: string[] = [];
  const from: number[] = [];
  let inRun = false;
  for (let i = 0; i < raw.length; i++) {
    const c = raw[i]!;
    if (c === " " || c === "\t") {
      if (!inRun) {
        chars.push(" ");
        from.push(i);
      }
      inRun = true;
    } else {
      chars.push(c);
      from.push(i);
      inRun = false;
    }
  }
  let lo = 0;
  let hi = chars.length;
  while (lo < hi && WHITE.test(chars[lo]!)) lo += 1;
  while (hi > lo && WHITE.test(chars[hi - 1]!)) hi -= 1;
  const norm = chars.slice(lo, hi).join("");
  const map = new Int32Array(norm.length + 1);
  for (let k = lo; k < hi; k++) map[k - lo] = from[k]!;
  map[norm.length] = hi > lo ? from[hi - 1]! + 1 : 0;
  return { norm, map };
}

/** A page's non-blank lines in stream order, as {@link StreamLine}s. */
export function streamLines(items: readonly SearchItem[]): StreamLine[] {
  const { text } = pageSearchText(items);
  const out: StreamLine[] = [];
  const breaks = /\r\n?|\n/g;
  let start = 0;
  for (;;) {
    const m = breaks.exec(text);
    const end = m ? m.index : text.length;
    const raw = text.slice(start, end);
    const mapped = mapLine(raw);
    // The comparison's own rule decides the text; a map that disagrees
    // with it is dropped, and a line on it is flagged, never misplaced.
    const norm = normalizeComparableLine(raw);
    const map = mapped.norm === norm ? mapped.map : new Int32Array(0);
    if (norm !== "") out.push({ norm, rawFrom: start, map });
    if (!m) break;
    start = m.index + m[0].length;
  }
  return out;
}

/** One run of a placed line: its text, its kind, and where it sits. */
export interface PlacedSegment {
  text: string;
  kind: MarkKind;
  ranges: ItemRange[];
}

export interface PlacedLine {
  change: Change;
  segments: PlacedSegment[];
}

export interface PagePlacement {
  /** One match per hunk with a placed line on this page, in hunk order. */
  matches: SearchMatch[];
  /** The hunk of each match. */
  hunkOfMatch: number[];
  lines: PlacedLine[];
  /** Changed lines on this page that could not be placed. */
  flagged: Change[];
}

/** The runs of a changed line, as text and kind, in order. */
function segmentsOf(change: Change): { text: string; kind: MarkKind }[] {
  const { tokens, kind, line } = change;
  // Unpaired, or a pair a word bound skipped: the whole line is the change,
  // as S1's list shows it whole as removed or added.
  // CHANGED 2026-11-15 (review r1, history kept): a skipped pair (null)
  // was drawn as "line", the dashed outline of an unchanged part, so a
  // removed line on a long page was neither crossed out nor flagged.
  if (!tokens) return [{ text: line.text, kind }];
  const out: { text: string; kind: MarkKind }[] = [];
  for (const t of tokens) {
    if (t.k === "same") {
      const text = kind === "added" ? (t.right ?? t.text) : t.text;
      out.push({ text, kind: "line" });
    } else if (t.k === kind) {
      out.push({ text: t.text, kind });
    }
  }
  return out;
}

const counts = (xs: readonly string[]) => {
  const m = new Map<string, number>();
  for (const x of xs) m.set(x, (m.get(x) ?? 0) + 1);
  return m;
};

function sameMultiset(a: readonly string[], b: readonly string[]): boolean {
  if (a.length !== b.length) return false;
  const ca = counts(a);
  const cb = counts(b);
  for (const [k, n] of ca) if (cb.get(k) !== n) return false;
  return true;
}

const FROM_THE_RIGHT =
  /[\p{Script=Hebrew}\p{Script=Arabic}\p{Script=Syriac}\p{Script=Thaana}\p{Script=Nko}]/u;

/** The letters and digits of a line, whatever order they are in. */
const lettersIn = (line: string) =>
  [...(line.normalize("NFKD").match(/[\p{L}\p{N}]/gu) ?? [])].sort().join("");

/** A number's groups of digits and its signs; and with its separators kept. */
const GROUPS = /\p{Nd}+|[^\p{Nd}\s]/gu;
const PARTS = /\p{Nd}+(?:[.,:/\u066b\u066c]\p{Nd}+)*|[^\p{Nd}\s]/gu;
/** The signs before a number, the number, and the signs after it. */
const OUTER_SIGNS = /^(\P{Nd}*)(.*?)(\P{Nd}*)$/su;
const groupsOf = (number: string) =>
  [...(number.match(GROUPS) ?? [])].sort().join(" ");

const ENDS_IN_NUMBER = /\p{Nd}[-.,:/\u066b\u066c]?$/u;
const STARTS_IN_NUMBER = /^[-.,:/\u066b\u066c]?\p{Nd}/u;
const WORD_PART = /[\p{L}\p{M}]/u;

/** Is what stands from `from` to `to` a part of a longer number or word? */
function isPart(line: string, from: number, to: number): boolean {
  const [first, last] = [line[from]!, line[to - 1]!];
  const [before, after] = [
    line.slice(Math.max(0, from - 2), from),
    line.slice(to, to + 2),
  ];
  if (WORD_PART.test(first) && WORD_PART.test(before.at(-1) ?? "")) return true;
  if (WORD_PART.test(last) && WORD_PART.test(after[0] ?? "")) return true;
  if (/\p{Nd}/u.test(first) && ENDS_IN_NUMBER.test(before)) return true;
  if (/\p{Nd}/u.test(last) && STARTS_IN_NUMBER.test(after)) return true;
  // "-5" in "12-5".
  return /[^\p{L}\p{M}\p{Nd}]/u.test(first) && /\p{Nd}$/u.test(before);
}

/**
 * Where `word` is in `line`, from and to, if it is there once by itself; or,
 * for a word and with `inside`, once at all.
 */
function onlyPlace(
  line: string,
  word: string,
  inside = !/\p{Nd}/u.test(word),
): [number, number] | null {
  let own = -1;
  let owns = 0;
  let count = 0;
  let at = -1;
  for (let i = line.indexOf(word); i >= 0; i = line.indexOf(word, i + 1)) {
    count += 1;
    at = i;
    if (isPart(line, i, i + word.length)) continue;
    owns += 1;
    own = i;
  }
  const from = owns === 1 ? own : inside && count === 1 ? at : -1;
  return from < 0 ? null : [from, from + word.length];
}

/** The one number of `line` that is `word` with its groups in another order. */
function onlyTurned(line: string, word: string): [number, number] | null {
  const groups = groupsOf(word);
  const found: [number, number][] = [];
  for (const { 0: part, index } of line.matchAll(/[^\s\p{L}\p{M}]+/gu))
    if (part.length === word.length && groupsOf(part) === groups)
      found.push([index, index + part.length]);
  return found.length === 1 ? found[0]! : null;
}

/**
 * Where a changed word is in the line as it was drawn, or null. A number may
 * be there with its groups in another order, as "2027-01-15" is drawn
 * 15-01-2027 in Arabic; or in parts, as the percent sign of "10%" may come
 * before the words between them.
 */
function drawnPlaces(line: string, word: string): [number, number][] | null {
  const place = onlyPlace(line, word);
  if (place) return [place];
  if (!/\p{Nd}/u.test(word)) return null;
  const turned = onlyTurned(line, word);
  if (turned) return [turned];
  // Its signs apart from it: the plus of a phone number, a minus.
  const [, before, digits, after] = OUTER_SIGNS.exec(word)!;
  const own =
    digits === word
      ? null
      : (onlyPlace(line, digits!) ?? onlyTurned(line, digits!));
  // Two cells of a row can touch, and a number then runs on into the next.
  const touching = own ? null : onlyPlace(line, word, true);
  if (touching) return [touching];
  const out: [number, number][] = own ? [own] : [];
  for (const [part] of (own ? before! + after! : word).matchAll(PARTS)) {
    const at = onlyPlace(line, part, true);
    if (at) out.push(at);
    // A sign that is there twice stays unmarked beside its number.
    else if (/\p{Nd}/u.test(part)) return null;
  }
  return out;
}

/**
 * Lines of a page that is read from the right (2026-12-27). The comparison
 * reads them in the order they were typed (`../right-to-left`), and the
 * viewer's items are in the order they were drawn, so the two are not one
 * text. A line is found by its letters, when no other line on either side has
 * the same ones. Its changed words are marked where each is in the drawn line
 * once ({@link drawnPlaces}), and the whole line is when one of them is not.
 */
function placedFromTheRight(
  items: readonly SearchItem[],
  stream: readonly StreamLine[],
  readingLines: readonly string[],
) {
  const { starts } = pageSearchText(items);
  const drawn = stream.map((line) => lettersIn(line.norm));
  const once = counts(drawn);
  const read = counts(readingLines.map(lettersIn));
  return (change: Change): PlacedSegment[] | null => {
    const letters = lettersIn(change.line.text);
    if (!letters || once.get(letters) !== 1 || read.get(letters) !== 1)
      return null;
    const line = stream[drawn.indexOf(letters)]!;
    if (line.map.length !== line.norm.length + 1) return null;
    const segment = (
      text: string,
      kind: MarkKind,
      from: number,
      to: number,
    ) => ({
      text,
      kind,
      ranges: itemRangesFor(
        items,
        starts,
        line.rawFrom + line.map[from]!,
        line.rawFrom + line.map[to - 1]! + 1,
      ).map((x) => ({ ...x, kind })),
    });
    const whole = [segment(change.line.text, change.kind, 0, line.norm.length)];
    if (!change.tokens) return whole;
    const spots: { text: string; from: number; to: number }[] = [];
    for (const { text, kind } of segmentsOf(change)) {
      const word = text.trim();
      if (kind === "line" || !word) continue;
      const places = drawnPlaces(line.norm, word);
      if (!places) return whole;
      for (const [from, to] of places)
        spots.push({ text: line.norm.slice(from, to), from, to });
    }
    spots.sort((a, b) => a.from - b.from);
    if (!spots.length || spots.some((s, i) => i && s.from < spots[i - 1]!.to))
      return whole;
    const out: PlacedSegment[] = [];
    let at = 0;
    for (const { text, from, to } of spots) {
      if (from > at)
        out.push(segment(line.norm.slice(at, from), "line", at, from));
      out.push(segment(text, change.kind, from, to));
      at = to;
    }
    if (at < line.norm.length)
      out.push(segment(line.norm.slice(at), "line", at, line.norm.length));
    return out;
  };
}

/**
 * Place a page's changed lines on its items.
 *
 * 1. A capped page (more items than the viewer reads) places nothing: every
 *    change on it is flagged.
 * 2. Health: the page's stream lines and `readingLines` must be one
 *    multiset, else the items are not the text the comparison read, and
 *    every change is flagged. A page read from the right is another matter:
 *    {@link placedFromTheRight}.
 * 3. A changed line is the `occurrence`-th reading line with its VERBATIM
 *    text (never its case-folded key).
 * 4. Reading line to stream line: only a line whose text occurs ONCE on
 *    the page. A duplicated line is flagged, not guessed, on every page.
 *    CHANGED 2026-11-15 (review r1, history kept): a page whose two orders
 *    agreed as TEXT was taken to be in order, and a duplicate placed by
 *    position. Text cannot see a reorder that swaps identical lines: a
 *    footer "Confidential" drawn first and a header "Confidential" drawn
 *    last read in the same text sequence as the stream, so a removed footer
 *    was struck through on the unchanged header. Which copy is which is
 *    the extractor's geometry, which the viewer's items do not carry.
 * 5. The line's runs (word marks) must spell its text exactly, else it is
 *    flagged; each run becomes item ranges of its kind.
 */
export function placePage(
  items: readonly SearchItem[],
  readingLines: readonly string[],
  changes: readonly Change[],
  capped: boolean,
): PagePlacement {
  const out: PagePlacement = {
    matches: [],
    hunkOfMatch: [],
    lines: [],
    flagged: [],
  };
  if (changes.length === 0) return out;
  if (capped) {
    out.flagged.push(...changes);
    return out;
  }
  const stream = streamLines(items);
  const norms = stream.map((s) => s.norm);
  const byHunk = new Map<number, ItemRange[]>();
  const keep = (change: Change, segments: PlacedSegment[]) => {
    out.lines.push({ change, segments });
    const list = byHunk.get(change.hunk) ?? [];
    for (const g of segments) list.push(...g.ranges);
    byHunk.set(change.hunk, list);
  };
  const finish = () => {
    for (const hunk of [...byHunk.keys()].sort((a, b) => a - b)) {
      out.matches.push(byHunk.get(hunk)!);
      out.hunkOfMatch.push(hunk);
    }
    return out;
  };
  if (!sameMultiset(norms, readingLines)) {
    if (!readingLines.some((line) => FROM_THE_RIGHT.test(line))) {
      out.flagged.push(...changes);
      return out;
    }
    const find = placedFromTheRight(items, stream, readingLines);
    for (const change of changes) {
      const segments = find(change);
      if (segments) keep(change, segments);
      else out.flagged.push(change);
    }
    return finish();
  }
  const { starts } = pageSearchText(items);
  const once = counts(readingLines);
  const streamOf = (r: number): number => {
    const text = readingLines[r]!;
    return once.get(text) === 1 ? norms.indexOf(text) : -1;
  };

  for (const change of changes) {
    const { text, occurrence } = change.line;
    let r = -1;
    let seen = 0;
    for (let i = 0; i < readingLines.length; i++) {
      if (readingLines[i] !== text) continue;
      if (seen === occurrence) {
        r = i;
        break;
      }
      seen += 1;
    }
    const s = r === -1 ? -1 : streamOf(r);
    const line = s === -1 ? undefined : stream[s];
    const segments = segmentsOf(change);
    if (
      !line ||
      line.norm !== text ||
      line.map.length !== text.length + 1 ||
      segments.map((g) => g.text).join("") !== text
    ) {
      out.flagged.push(change);
      continue;
    }
    const placed: PlacedSegment[] = [];
    let at = 0;
    for (const g of segments) {
      const from = at;
      const to = at + g.text.length;
      at = to;
      if (to === from) continue;
      const ranges = itemRangesFor(
        items,
        starts,
        line.rawFrom + line.map[from]!,
        line.rawFrom + line.map[to - 1]! + 1,
      ).map((x) => ({ ...x, kind: g.kind }));
      placed.push({ text: g.text, kind: g.kind, ranges });
    }
    keep(change, placed);
  }
  return finish();
}
