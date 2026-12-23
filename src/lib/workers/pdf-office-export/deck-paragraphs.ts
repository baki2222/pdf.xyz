/**
 * Which consecutive lines of a page are ONE paragraph, and the box that lets
 * PowerPoint wrap it where the PDF did (audit wave 2 pdf-to-powerpoint#5).
 *
 * Until 2026-12-23 every line was a text box of its own, so a paragraph of
 * five lines arrived as five boxes and could not be edited as a paragraph.
 *
 * ── WHEN LINES ARE JOINED ───────────────────────────────────────────────────
 *
 * A wrong join is worse than none (two list items, or two cells of a table,
 * run together as one sentence), so every one of these must hold, and a line
 * that fails any of them keeps its own box:
 *
 *  - the lines follow each other in paint order, with nothing drawn between
 *    (their own underlines and highlights are under them by now:
 *    `drawingUnderWords` in `./page-scan`);
 *  - upright, visible, not monospaced, in a script that wraps at spaces
 *    (Latin, Greek, Cyrillic), with no symbol-font run;
 *  - same left edge, same size and typeface, a style in common (or only a
 *    link's colour between them), and the same distance from line to line;
 *  - every line but the last was WRAPPED, not ended: the next line's first
 *    word would not have fitted beside it in the column. This is what a list
 *    of short lines, an address or a poem fails. A line that ended although
 *    the next goes on in a small letter leaves the whole block unjoined;
 *  - at least half of the joins go on in a small letter, no joined line
 *    starts with a list mark or has one drawn beside it, and every line but
 *    the last has two words;
 *  - the block READS as running text, by two of three signs: it starts with
 *    a capital, it ends as a sentence does, a sentence ends inside a line.
 *    The column's width is only known from the lines themselves, so items of
 *    about the same length look wrapped, and nothing else tells them apart
 *    (review of 2026-12-23: a menu and the rows of a table were joined);
 *  - no line ends right after an en dash or a slash, or inside a web or mail
 *    address, where a space added by the join would change the text;
 *  - the width of the words in the DECK's typeface is known (the PDF's own
 *    face, or one of the standard faces, measured) and within
 *    {@link MAX_SPACING_EM} a letter of the PDF's.
 *
 * ── WHY IT WRAPS WHERE THE PDF DID ──────────────────────────────────────────
 *
 * PowerPoint fills a line until the next word does not fit. So the box is
 * made wide enough for the widest line and too narrow for any line plus the
 * word after it, with {@link wrapMargin} to spare on both sides; a line too
 * wide for that by up to 1% is tightened. Each run's letters are spaced to
 * the width they have in the PDF. The line distance is written exactly.
 */
import { StandardFontEmbedder, StandardFonts } from "pdf-lib";
import {
  SYMBOL_FAMILY,
  type ScannedItem,
  type ScannedRun,
  type ScannedTextLine,
} from "./page-scan";
import { sameWidths, typefaceFor } from "./typeface";

/** A run of a paragraph, with the letter spacing the deck gives it. */
export interface ParagraphRun extends ScannedRun {
  /** Points after each character, in the deck's typeface. */
  deckSpacing: number;
}

export interface Paragraph {
  kind: "paragraph";
  lines: readonly ScannedTextLine[];
  runs: ParagraphRun[];
  x: number;
  /** The first line's baseline, from the page's top. */
  baseline: number;
  /** From baseline to baseline. */
  leading: number;
  width: number;
}

/** Off the first line's left edge by more than this many ems: another block. */
const LEFT_EDGE_EM = 0.06;
/** Line distances of one paragraph differ by at most this many ems. */
const LEADING_EM = 0.04;
const MIN_LEADING_EM = 0.9;
const MAX_LEADING_EM = 2.2;
/** A column narrower than this is a label or a table cell. */
const MIN_COLUMN_EM = 10;
/** The least a space can be, in the faces a deck is written in. */
const SPACE_EM = 0.22;
/** Letter spacing a substituted face may need before the join is unsure. */
const MAX_SPACING_EM = 0.06;
/** Fewer letters than this say nothing of a face: one "f" can be off by more. */
const SHORT_RUN = 8;
/**
 * Letters set closer than this in a face kept by name are kerned, and
 * PowerPoint kerns some of those faces itself: the line would be tightened
 * twice. Measured 2026-12-23: Constantia, at 0.007 to 0.009, wrapped a word
 * late; ten other faces, at 0.0025 or less, wrapped where the PDF did. Over
 * the paragraph, not a line: a short last line ending in "y." is all kerning.
 */
const MAX_KERNING_EM = 0.005;
/** A line may be tightened by this much of its width to fit the box. */
const MAX_TIGHTEN = 0.01;
/** The box is at most this much wider than its widest line. */
const MAX_SLACK_EM = 1;

/** Points between a line's end and the box's edge, and past it. */
const wrapMargin = (width: number) => Math.max(0.75, width * 0.004);

const WRAPS_AT_SPACES =
  /^[\p{Script=Latin}\p{Script=Greek}\p{Script=Cyrillic}\p{M}\P{L}]*$/u;
const LIST_MARK =
  /^(?:[^\p{L}\p{N}\s"'“‘«„(¿¡$€£[]|\(?(?:\p{N}{1,3}|\p{L}|[ivxlc]{1,5})[.)](?:\s|$))/iu;
/** A hyphen or dash the next line's word follows with no space. */
const JOINS_TIGHT = /\S[-\u00ad\u2010\u2014]$/;
/**
 * An address cut across lines (a space, or none, could break it), or a line
 * ending "1990\u2013" or "and/": the next goes on with no space, and whether
 * an office program breaks a line there was not measured. Only for
 * {@link lastWord}: over a whole line, "@" and then "anything to the end" read
 * the rest of the line again at each "@", and lines of 100,000 of them held
 * the worker for a minute (review of 2026-12-23).
 */
const CUT = /\/\/|www\.|@|\S[\u2012\u2013/]$/i;
const lastWord = (text: string) => text.split(/\s/).at(-1)!;
/** The first letter is a small one. */
const GOES_ON = /^\P{L}*\p{Ll}/u;
const STARTS = /^[^\p{L}\p{N}]*\p{Lu}/u;
const SENTENCE_ENDS = /[.!?:\u2026]["'\u201d\u2019\u00bb)\]]*$/;
/** "... the trip. It ...": three small letters, so that "Mr. Smith" is none. */
const SENTENCE_INSIDE =
  /\p{Ll}{3}[.!?]["'\u201d\u2019\u00bb)\]]*\s+["'\u201c\u2018\u00ab(]*\p{Lu}/u;
/** Three or more lines that each end like this are items. */
const ITEM_ENDS = /[,;]$/;
const LEADERS = /[._]{4,}|(?:\. ){4,}/;

const textOf = (line: ScannedTextLine) => line.runs.map((r) => r.text).join("");
const biggest = (line: ScannedTextLine) =>
  line.runs.reduce((a, r) => (r.size > a.size ? r : a), line.runs[0]!);
const baselineOf = (line: ScannedTextLine) => line.y + line.baseline;
const styleOf = (r: ScannedRun) =>
  `${typefaceFor(r)}|${r.bold}|${r.italic}|${r.color}|${r.alpha.toFixed(2)}`;

/* ------------------------------------------------------------------ *
 *  Widths in the deck's typefaces
 * ------------------------------------------------------------------ */

/** The standard face with a class default's widths: regular, bold, italic, both. */
const STANDARD: Readonly<Record<string, readonly StandardFonts[]>> = {
  Arial: [
    StandardFonts.Helvetica,
    StandardFonts.HelveticaBold,
    StandardFonts.HelveticaOblique,
    StandardFonts.HelveticaBoldOblique,
  ],
  "Times New Roman": [
    StandardFonts.TimesRoman,
    StandardFonts.TimesRomanBold,
    StandardFonts.TimesRomanItalic,
    StandardFonts.TimesRomanBoldItalic,
  ],
};
const widths = new Map<StandardFonts, Map<string, number | null>>();

/** `text`'s width in ems in a standard face, or null when it lacks a letter. */
function standardWidth(font: StandardFonts, text: string): number | null {
  let known = widths.get(font);
  if (!known) widths.set(font, (known = new Map()));
  let total = 0;
  for (const char of text) {
    let w = known.get(char);
    if (w === undefined) {
      try {
        // One letter at a time: PowerPoint kerns no pair unless asked to.
        w = StandardFontEmbedder.for(
          font as unknown as Parameters<typeof StandardFontEmbedder.for>[0],
        ).widthOfTextAtSize(char, 1);
      } catch {
        w = null;
      }
      known.set(char, w);
    }
    if (w === null) return null;
    total += w;
  }
  return total;
}

/**
 * What to add after each letter so `run` is as wide as in the PDF, or null
 * when nothing here knows. `measured`: against the deck's own typeface.
 */
function deckSpacing(
  run: ScannedRun,
): { spacing: number; measured: boolean } | null {
  const face = STANDARD[typefaceFor(run)];
  const letters = [...run.text].length;
  const ems = face
    ? standardWidth(face[(run.bold ? 1 : 0) + (run.italic ? 2 : 0)]!, run.text)
    : null;
  if (ems !== null && run.extent !== undefined && letters > 0) {
    // Measured even for a PDF's own Arial: "Arial Narrow" is read as Arial.
    const spacing = (run.extent - ems * run.size) / letters;
    return letters < SHORT_RUN || Math.abs(spacing) <= MAX_SPACING_EM * run.size
      ? { spacing, measured: true }
      : null;
  }
  // A face kept by name, whose widths nothing here can measure.
  return sameWidths(run) && !run.otherCut
    ? { spacing: run.spacing, measured: false }
    : null;
}

/* ------------------------------------------------------------------ *
 *  Joining
 * ------------------------------------------------------------------ */

/** May `line` be part of a paragraph at all? `next` is painted after it. */
function canFlow(line: ScannedTextLine, next: ScannedItem | undefined) {
  if (line.rotation !== 0 || line.firstPiece === undefined) return false;
  if (
    line.runs.some(
      (r) =>
        r.invisible || r.fontClass === "mono" || SYMBOL_FAMILY.test(r.family),
    )
  )
    return false;
  const text = textOf(line);
  if (!WRAPS_AT_SPACES.test(text) || LEADERS.test(text)) return false;
  // More of the same printed line follows (after a symbol, say): the words
  // would flow over it.
  if (next?.kind === "text" && next.rotation === 0) {
    const em = biggest(line).size;
    const gap = next.x - (line.x + line.width);
    if (
      Math.abs(baselineOf(next) - baselineOf(line)) < 0.35 * em &&
      gap > -0.5 * em &&
      gap < 1.6 * em
    )
      return false;
  }
  return true;
}

/**
 * Is a link the only difference? One that fills a whole line leaves it no
 * colour in common with the line before or after. The next line must go on in
 * a small letter, or a linked title would join the text under it.
 */
function linkRunsOn(line: ScannedTextLine, next: ScannedTextLine): boolean {
  const a = line.runs.at(-1)!;
  const b = next.runs[0]!;
  return (
    (a.href !== undefined || b.href !== undefined) &&
    a.bold === b.bold &&
    a.italic === b.italic &&
    GOES_ON.test(textOf(next))
  );
}

/**
 * Is a run of `b` set as a run of `a` is? Each line's runs are read once: two
 * lines of 5,000 colour changes, a 1 KB file, held the worker for 12 seconds
 * when every run was compared with every other (review of 2026-12-23).
 */
function shareStyle(a: ScannedTextLine, b: ScannedTextLine): boolean {
  const styles = new Set(a.runs.map(styleOf));
  return b.runs.some((r) => styles.has(styleOf(r)));
}

/** Does `next` sit under `line` as the next line of the same block would? */
function sitsUnder(
  first: ScannedTextLine,
  line: ScannedTextLine,
  next: ScannedTextLine,
  leading: number | null,
): boolean {
  const a = biggest(line);
  const b = biggest(next);
  const em = a.size;
  const step = baselineOf(next) - baselineOf(line);
  return (
    Math.abs(a.size - b.size) <= 0.02 * em &&
    typefaceFor(a) === typefaceFor(b) &&
    Math.abs(next.x - first.x) <= Math.max(LEFT_EDGE_EM * em, 0.3) &&
    (leading === null
      ? step >= MIN_LEADING_EM * em && step <= MAX_LEADING_EM * em
      : Math.abs(step - leading) <= Math.max(LEADING_EM * em, 0.3)) &&
    (shareStyle(line, next) || linkRunsOn(line, next)) &&
    !next.marked &&
    !LIST_MARK.test(textOf(next))
  );
}

/** How wide `line` would be with the next line's first word on it. */
function withNextWord(line: ScannedTextLine, next: ScannedTextLine): number {
  const space = JOINS_TIGHT.test(textOf(line))
    ? 0
    : SPACE_EM * biggest(line).size;
  return line.width + space + next.firstPiece!;
}

/** Do these lines read as sentences, not as items or cells? */
function readsAsText(texts: readonly string[]): boolean {
  if (texts.length > 2 && texts.slice(0, -1).every((t) => ITEM_ENDS.test(t)))
    return false;
  const signs = [
    STARTS.test(texts[0]!),
    SENTENCE_ENDS.test(texts.at(-1)!),
    texts.some((t) => SENTENCE_INSIDE.test(t)),
  ];
  return signs.filter(Boolean).length >= 2;
}

/** The paragraph `lines` make, or null when that is not sure. */
function paragraphOf(lines: readonly ScannedTextLine[]): Paragraph | null {
  if (lines.length < 2) return null;
  const em = biggest(lines[0]!).size;
  const widest = Math.max(...lines.map((l) => l.width));
  if (widest < MIN_COLUMN_EM * em) return null;
  const texts = lines.map(textOf);
  const joined = texts.slice(0, -1);
  if (joined.some((t) => !/\S\s+\S/.test(t) || CUT.test(lastWord(t))))
    return null;
  if (!readsAsText(texts)) return null;
  const goesOn = texts.slice(1).filter((t) => GOES_ON.test(t)).length;
  if (goesOn * 2 < joined.length) return null;
  const tooWide = Math.min(
    ...lines.slice(0, -1).map((l, i) => withNextWord(l, lines[i + 1]!)),
  );
  const margin = wrapMargin(widest);
  const width = Math.min(tooWide - margin, widest + MAX_SLACK_EM * em);
  const room = width - margin;
  if (widest > room * (1 + MAX_TIGHTEN)) return null;

  const runs: ParagraphRun[] = [];
  let kerned = 0;
  let kernedEms = 0;
  for (const [i, line] of lines.entries()) {
    const letters = [...texts[i]!].length;
    const tighten = line.width > room ? (room - line.width) / letters : 0;
    for (const run of line.runs) {
      const fit = deckSpacing(run);
      if (!fit) return null;
      if (!fit.measured) {
        const n = [...run.text].length;
        kerned += n * fit.spacing;
        kernedEms += n * run.size;
      }
      runs.push({ ...run, deckSpacing: fit.spacing + tighten });
    }
    if (i < lines.length - 1 && !JOINS_TIGHT.test(texts[i]!)) {
      const last = runs.at(-1)!;
      const next = lines[i + 1]!.runs[0]!;
      // The space is the plainer side's, so a link's underline stops at its
      // last letter.
      if (last.href && !next.href)
        runs.push({ ...next, text: " ", deckSpacing: 0 });
      else last.text += " ";
    }
  }
  if (kerned < -MAX_KERNING_EM * kernedEms) return null;
  return {
    kind: "paragraph",
    lines,
    runs,
    x: lines[0]!.x,
    baseline: baselineOf(lines[0]!),
    leading:
      (baselineOf(lines.at(-1)!) - baselineOf(lines[0]!)) / (lines.length - 1),
    width,
  };
}

/** A page's items with its paragraphs' lines joined, order kept. */
export function withParagraphs(
  items: readonly ScannedItem[],
): (ScannedItem | Paragraph)[] {
  const out: (ScannedItem | Paragraph)[] = [];
  let i = 0;
  while (i < items.length) {
    const first = items[i]!;
    const block: ScannedTextLine[] = [];
    if (first.kind === "text" && canFlow(first, items[i + 1])) {
      block.push(first);
      let leading: number | null = null;
      for (let k = i + 1; k < items.length; k++) {
        const line = block.at(-1)!;
        const next = items[k]!;
        if (
          next.kind !== "text" ||
          !canFlow(next, items[k + 1]) ||
          !sitsUnder(first, line, next, leading)
        )
          break;
        leading ??= baselineOf(next) - baselineOf(line);
        block.push(next);
      }
    }
    if (block.length < 2) {
      out.push(first);
      i += 1;
      continue;
    }
    // A line with room left for the next word ended its paragraph.
    const column = Math.max(...block.map((l) => l.width));
    const ended = (k: number) =>
      k === block.length || withNextWord(block[k - 1]!, block[k]!) <= column;
    // Ended, and yet the next line goes on in a small letter: the lines were
    // broken by hand (verse, a caption), so none of the block is joined.
    if (block.some((l, k) => k > 0 && ended(k) && GOES_ON.test(textOf(l)))) {
      out.push(...block);
      i += block.length;
      continue;
    }
    let from = 0;
    for (let k = 1; k <= block.length; k++) {
      if (!ended(k)) continue;
      const lines = block.slice(from, k);
      const paragraph = paragraphOf(lines);
      if (paragraph) out.push(paragraph);
      else out.push(...lines);
      from = k;
    }
    i += block.length;
  }
  return out;
}
