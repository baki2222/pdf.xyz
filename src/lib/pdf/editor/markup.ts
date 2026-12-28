import { isWinAnsiEncodable } from "../winansi";
import type { Rect } from "./model";
import type { TextRun } from "./runs";

/**
 * Text markup: the four ISO 32000-1 §12.5.6.10 kinds a reviewer marks words
 * with — highlight, underline, strike-out and squiggly underline — and the
 * geometry the editor's overlay, the flattened export and the comment
 * writer (`comments.ts`) all draw them from, so the three cannot disagree.
 *
 * A text markup is a `highlight` object with a `markup` (absent on objects
 * made before 2026-11-08: a highlight). Its marked area is `quads` — one box
 * per line of the text selected, read from pdf.js's text runs
 * ({@link selectTextQuads}) and drawn as stored by the overlay, the
 * flattened export and the comment — or, for a box dragged where there is
 * no text (a scan), the box: flattened as drawn; saved as a comment, a
 * highlight keeps the whole box split at the text lines under it
 * (`highlightQuads`, since 2026-11-29) and a line markup snaps to those
 * lines (`snapHighlightQuads`).
 *
 * A feature-scoped module of its own (the bundle budget, 2026-11-07).
 * Importers today: the editor's lazy chunk (`editor-state`, `toolbar`,
 * `properties`, `object-svg`, `wysiwyg-editor`), its export
 * (`editor-export.ts`, `comments.ts`), the editor model (`model.ts`, and
 * through it Create Forms' runner, Create Forms' and Edit PDF's content and
 * the guides catalogue), and Annotate and Edit PDF's content directly.
 */

export const TEXT_MARKUPS = [
  "highlight",
  "underline",
  "strikeout",
  "squiggly",
] as const;
export type TextMarkup = (typeof TEXT_MARKUPS)[number];

/** What the toolbar buttons, the Style menu and the page copy call each. */
export const TEXT_MARKUP_LABEL: Record<TextMarkup, string> = {
  highlight: "Highlight",
  underline: "Underline",
  strikeout: "Strikethrough",
  squiggly: "Squiggly",
};

/** The annotation subtype each is saved as (ISO 32000-1 Table 169). */
export const TEXT_MARKUP_SUBTYPE: Record<TextMarkup, string> = {
  highlight: "Highlight",
  underline: "Underline",
  strikeout: "StrikeOut",
  squiggly: "Squiggly",
};

export function markupOf(obj: { markup?: TextMarkup }): TextMarkup {
  return obj.markup ?? "highlight";
}

/*
 * Where a line sits in a quad. A run's box spans its font's descent (0.22
 * of the size) to its ascent (0.92) — `runs.ts` places it so — which puts
 * the baseline 0.92 / 1.14 of the way down. An underline sits just under
 * the baseline; a strike-out at the middle of the lower-case letters.
 */
const SPAN = 1.14;
const UNDERLINE_AT = (0.92 + 0.07) / SPAN;
const STRIKE_AT = (0.92 - 0.3) / SPAN;
const SQUIGGLE_AT = (0.92 + 0.1) / SPAN;

/** The stroke's width for a quad of this height, points. */
export function markupThickness(quadHeight: number): number {
  return Math.max(0.75, quadHeight * 0.06);
}

/**
 * The polyline a line markup draws across one quad, in the quad's own
 * frame (viewer points, horizontal text), and its width. Null for a
 * highlight, which fills the quad.
 */
export function markupStroke(
  quad: Rect,
  markup: TextMarkup,
): { points: { x: number; y: number }[]; width: number } | null {
  if (markup === "highlight") return null;
  const width = markupThickness(quad.height);
  const x0 = quad.x;
  const x1 = quad.x + quad.width;
  if (markup !== "squiggly") {
    const y =
      quad.y +
      quad.height * (markup === "underline" ? UNDERLINE_AT : STRIKE_AT);
    return {
      points: [
        { x: x0, y },
        { x: x1, y },
      ],
      width,
    };
  }
  const mid = quad.y + quad.height * SQUIGGLE_AT;
  const amp = Math.max(0.75, quad.height * 0.05);
  const step = Math.max(1.5, quad.height * 0.14);
  const points: { x: number; y: number }[] = [];
  let up = true;
  for (let x = x0; x < x1; x += step) {
    points.push({ x, y: mid + (up ? -amp : amp) });
    up = !up;
  }
  points.push({ x: x1, y: mid + (up ? -amp : amp) });
  return { points, width };
}

/* ------------------------------ selecting text ----------------------------- */

const ANGLE_TOLERANCE = 1;
/** How far outside a run's box a press still lands on it, points. */
const SLOP = 2;

function horizontal(run: TextRun): boolean {
  const a = ((run.angle % 360) + 360) % 360;
  return Math.min(a, 360 - a) <= ANGLE_TOLERANCE;
}

function contains(r: Rect, p: { x: number; y: number }, slop: number) {
  return (
    p.x >= r.x - slop &&
    p.x <= r.x + r.width + slop &&
    p.y >= r.y - slop &&
    p.y <= r.y + r.height + slop
  );
}

/** The run under `p`, among horizontal runs, or null. */
export function runUnder(
  runs: readonly TextRun[],
  p: { x: number; y: number },
): TextRun | null {
  return runs.find((r) => horizontal(r) && contains(r.rect, p, SLOP)) ?? null;
}

/**
 * The run a drag from `a` to `b` begins on when `a` is beside a line and not
 * on it: the first of that line the hand comes to. Null when no text is level
 * with `a`, and when the drag ends before it reaches any.
 */
function runBeside(
  runs: readonly TextRun[],
  a: { x: number; y: number },
  b: { x: number; y: number },
): TextRun | null {
  const [x0, x1] = [Math.min(a.x, b.x), Math.max(a.x, b.x)];
  const [y0, y1] = [Math.min(a.y, b.y) - SLOP, Math.max(a.y, b.y) + SLOP];
  const reached = runs.some(
    ({ rect: r }) =>
      x0 < r.x + r.width && x1 > r.x && y0 < r.y + r.height && y1 > r.y,
  );
  if (!reached) return null;
  const level = runs.filter(
    ({ rect: r }) => a.y >= r.y - SLOP && a.y <= r.y + r.height + SLOP,
  );
  const ahead = level.filter(({ rect: r }) =>
    b.x < a.x ? r.x < a.x : r.x + r.width > a.x,
  );
  const list = ahead.length > 0 ? ahead : level;
  return list[nearestRun(list, a)] ?? null;
}

/** The run nearest `p`: the same line first, then the nearest line. */
function nearestRun(list: readonly TextRun[], p: { x: number; y: number }) {
  let best = 0;
  let bestScore = Infinity;
  list.forEach((r, i) => {
    const dy = Math.max(0, r.rect.y - p.y, p.y - (r.rect.y + r.rect.height));
    const dx = Math.max(0, r.rect.x - p.x, p.x - (r.rect.x + r.rect.width));
    const score = dy * 1000 + dx;
    if (score < bestScore) {
      bestScore = score;
      best = i;
    }
  });
  return best;
}

/** Width of `text` at `size` points in one font (`text.ts`'s `Measure`). */
export type GlyphMetric = (text: string, size: number) => number;

const SPACE = /\s/;
const MARK = /\p{M}/u;
/** Letters as wide as they are high. */
const WIDE =
  /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}\u3000-\u303f\uff00-\uff60]/u;

/**
 * `str` with a letter the standard faces have in place of each one they do
 * not, one entry for each UTF-16 unit of `str` (some are empty). Their
 * `widthOfTextAtSize` THROWS on a letter outside WinAnsi, and until 2026-12-28
 * a press on Russian, Polish or Chinese text marked nothing because of it. The
 * same letter without its accent where there is one, no width for a mark on a
 * letter, an em for a letter of East Asia, and an average of its case for any
 * other.
 */
function standIns(str: string): string[] {
  const out: string[] = [];
  for (const ch of str) {
    let as = ch;
    if (!isWinAnsiEncodable(ch.codePointAt(0)!)) {
      const plain = [...ch.normalize("NFD")][0]!;
      if (MARK.test(ch)) as = "";
      else if (SPACE.test(ch)) as = " ";
      else if (isWinAnsiEncodable(plain.codePointAt(0)!)) as = plain;
      else if (WIDE.test(ch)) as = "\u2014";
      else as = ch !== ch.toLowerCase() ? "N" : "n";
    }
    out.push(as);
    if (ch.length > 1) out.push("");
  }
  return out;
}

/**
 * How far along a run each character boundary is, points from where the run
 * begins (`n + 1` offsets, the last the run's width).
 *
 * pdf.js gives a run's whole advance, not each glyph's. The letters' share
 * of it comes from real font metrics: of the `metrics` offered (the
 * standard faces' AFM widths — sans, serif, mono and their weights), the
 * one whose width for the whole string at the run's size comes nearest the
 * run's real width, scaled so the ends agree. An "i" is then a quarter of a
 * "W", as on the page; a monospaced run picks the mono metric and gets equal
 * steps. With no metric (not loaded yet), letters are taken as equal widths.
 */
export function runOffsets(
  run: TextRun,
  metrics: readonly GlyphMetric[] = [],
): number[] {
  const n = run.str.length;
  const w = run.rect.width;
  const equal = () => Array.from({ length: n + 1 }, (_, i) => (w * i) / n);
  if (n === 0) return [0];
  const as = standIns(run.str);
  const upTo = (i: number) => as.slice(0, i).join("");
  let best: GlyphMetric | null = null;
  let bestErr = Infinity;
  for (const m of metrics) {
    const total = m(upTo(n), run.size);
    if (!(total > 0)) continue;
    const err = Math.abs(Math.log(total / w));
    if (err < bestErr) {
      bestErr = err;
      best = m;
    }
  }
  if (!best || !(w > 0)) return equal();
  const total = best(upTo(n), run.size);
  const out = [0];
  for (let i = 1; i < n; i++) out.push((w * best(upTo(i), run.size)) / total);
  out.push(w);
  return out;
}

const FROM_RIGHT =
  /[\p{Script=Hebrew}\p{Script=Arabic}\p{Script=Syriac}\p{Script=Thaana}\p{Script=Nko}]/u;
const LETTER = /\p{L}/u;
const LETTER_OR_DIGIT = /[\p{L}\p{N}]/u;
/** Scripts that put no space between two words. */
const UNSPACED =
  /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Thai}\p{Script=Lao}\p{Script=Khmer}\p{Script=Myanmar}]/u;

/**
 * The characters of a run from the left of the page to the right, and which of
 * them are read from the right. pdf.js gives words in the order they are read,
 * so the first word of a Hebrew or Arabic line is at its right end; the numbers
 * and Latin words in it still go to the right.
 */
function fromTheLeft(str: string): { order: number[]; turned: boolean[] } {
  const n = str.length;
  const order = Array.from({ length: n }, (_, i) => i);
  const right = order.map((i) => FROM_RIGHT.test(str[i]!));
  if (!right.includes(true)) return { order, turned: right };
  const letters = order.filter((i) => LETTER.test(str[i]!)).length;
  const base =
    order.filter((i) => right[i] && LETTER.test(str[i]!)).length * 2 > letters;
  // A sign goes with the letters on both sides of it when they agree, and with
  // the line when they do not.
  const way = order.map((i) =>
    LETTER_OR_DIGIT.test(str[i]!) ? right[i]! : null,
  );
  const turned = way.map((w, i) => {
    if (w !== null) return w;
    let [a, b] = [i, i];
    while (a >= 0 && way[a] === null) a -= 1;
    while (b < n && way[b] === null) b += 1;
    return a >= 0 && b < n && way[a] === way[b] ? way[a]! : base;
  });
  if (base) order.reverse();
  // Each stretch that goes the other way is turned in its place.
  for (let i = 0; i < n;) {
    let j = i + 1;
    while (j < n && turned[order[j]!] === turned[order[i]!]) j += 1;
    if (turned[order[i]!] !== base)
      order.splice(i, j - i, ...order.slice(i, j).reverse());
    i = j;
  }
  return { order, turned };
}

/** A run with the place of each of its characters on the page. */
interface LaidRun {
  run: TextRun;
  order: number[];
  turned: boolean[];
  left: number[];
  right: number[];
  /** Where each word begins, in a script that has no spaces; else null. */
  cuts: number[] | null;
}

function layRun(run: TextRun, metrics: readonly GlyphMetric[]): LaidRun {
  const offsets = runOffsets(run, metrics);
  const { order, turned } = fromTheLeft(run.str);
  const left: number[] = [];
  const right: number[] = [];
  let x = run.rect.x;
  for (const i of order) {
    left[i] = x;
    x += offsets[i + 1]! - offsets[i]!;
    right[i] = x;
  }
  const cuts =
    UNSPACED.test(run.str) && typeof Intl.Segmenter === "function"
      ? Array.from(
          new Intl.Segmenter(undefined, { granularity: "word" }).segment(
            run.str,
          ),
          (s) => s.index,
        )
      : null;
  return { run, order, turned, left, right, cuts };
}

/** The word at `x` in a run: its first character and the one after its last. */
function wordAt(
  { run: { str }, order, turned, left, right, cuts }: LaidRun,
  x: number,
): { at: number; from: number; to: number } {
  const seen = order.filter((i) => right[i]! > left[i]!);
  const under = seen.find((i) => x < right[i]!) ?? seen.at(-1) ?? 0;
  if (cuts) {
    const from = cuts.filter((c) => c <= under).at(-1) ?? 0;
    return { at: under, from, to: cuts.find((c) => c > under) ?? str.length };
  }
  // The nearer edge of that character: where it begins, or where it ends.
  const atLeft = x - left[under]! <= right[under]! - x;
  const at = atLeft === turned[under] ? under + 1 : under;
  let [from, to] = [at, at];
  while (from > 0 && !SPACE.test(str[from - 1]!)) from -= 1;
  while (to < str.length && !SPACE.test(str[to]!)) to += 1;
  return { at, from, to };
}

/** What `from` to `to` of a run covers: one box, or more where a line turns. */
function covered(
  { run, order, left, right }: LaidRun,
  from: number,
  to: number,
): Rect[] {
  const out: Rect[] = [];
  let open = false;
  for (const i of order) {
    const inside = i >= from && i < to;
    if (inside && !open) out.push({ ...run.rect, x: left[i]!, width: 0 });
    if (inside) out.at(-1)!.width = right[i]! - out.at(-1)!.x;
    open = inside;
  }
  return out.filter((r) => r.width > 0);
}

/**
 * The text a press-and-drag from `a` to `b` selects, as one quad per line
 * (viewer points) — or null when `a` is neither on text nor level with some
 * that the drag reaches, and the drag is a box.
 *
 * Like a viewer's text selection: from the word under `a` to the word under
 * (or nearest) `b`, in the runs' reading order (pdf.js's), whole words at
 * both ends, each line clipped to what is selected on it. A press without a
 * drag selects the one word under it. Horizontal text only: turned text is
 * marked with a box. Where letters fall inside a run comes from
 * `metrics` ({@link runOffsets}).
 */
export function selectTextQuads(
  runs: readonly TextRun[],
  a: { x: number; y: number },
  b: { x: number; y: number },
  metrics: readonly GlyphMetric[] = [],
): Rect[] | null {
  const list = runs.filter(horizontal);
  const startRun = runUnder(list, a) ?? runBeside(list, a, b);
  if (!startRun) return null;
  let i = list.indexOf(startRun);
  let j = nearestRun(list, b);
  const laid = new Map(
    [i, j].map((k) => [k, layRun(list[k]!, metrics)] as const),
  );
  let first = wordAt(laid.get(i)!, a.x);
  let last = wordAt(laid.get(j)!, b.x);
  if (j < i || (j === i && last.at < first.at)) {
    [i, j] = [j, i];
    [first, last] = [last, first];
  }
  const pieces: Rect[] = [];
  for (let k = i; k <= j; k++) {
    const run = list[k]!;
    const from = k === i ? first.from : 0;
    const to = k === j ? last.to : run.str.length;
    // Of a whole run no letter has to be placed.
    if (from === 0 && to === run.str.length) pieces.push({ ...run.rect });
    else pieces.push(...covered(laid.get(k)!, from, to));
  }
  if (pieces.length === 0) return null;
  // Pieces side by side on one line merge; a column gutter does not.
  const out: Rect[] = [];
  for (const p of pieces) {
    const last = out[out.length - 1];
    const sameLine =
      last &&
      Math.abs(last.y + last.height / 2 - (p.y + p.height / 2)) <
        Math.min(last.height, p.height) / 2;
    const gap = last ? p.x - (last.x + last.width) : Infinity;
    if (
      last &&
      sameLine &&
      gap >= -1 &&
      gap <= Math.min(last.height, p.height)
    ) {
      const x0 = Math.min(last.x, p.x);
      const y0 = Math.min(last.y, p.y);
      const x1 = Math.max(last.x + last.width, p.x + p.width);
      const y1 = Math.max(last.y + last.height, p.y + p.height);
      out[out.length - 1] = { x: x0, y: y0, width: x1 - x0, height: y1 - y0 };
    } else out.push(p);
  }
  return out;
}

/** A mark thinner than this either way, in points, is not seen on a page. */
const THINNEST = 3;

/** Is a markup of this size one that a person can see and press? */
export function isVisibleMark({ width, height }: Rect): boolean {
  return width >= THINNEST && height >= THINNEST;
}

/** The box around a set of quads. */
export function quadsBounds(quads: readonly Rect[]): Rect {
  const x0 = Math.min(...quads.map((q) => q.x));
  const y0 = Math.min(...quads.map((q) => q.y));
  const x1 = Math.max(...quads.map((q) => q.x + q.width));
  const y1 = Math.max(...quads.map((q) => q.y + q.height));
  return { x: x0, y: y0, width: x1 - x0, height: y1 - y0 };
}

/* ----------------------------- highlighter pen ----------------------------- */

/**
 * The highlighter pen (audit annotate-pdf#5, 2026-11-08): freehand ink with
 * `highlighter: true`, a wide stroke in the highlight's colour, painted with
 * the Multiply blend — overlay, flattened page and /Ink appearance alike —
 * so the words under it stay readable instead of being washed over.
 */
export const HIGHLIGHTER_LABEL = "Highlighter";
export const HIGHLIGHTER_WIDTH = 12;
export const HIGHLIGHTER_OPACITY = 0.5;
