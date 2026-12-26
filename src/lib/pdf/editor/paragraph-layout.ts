/**
 * How a paragraph that is already on the page breaks its lines, and how it
 * breaks them again after its words changed.
 *
 * Pure: the editor draws the lines this returns, and the export lays the text
 * out itself with the same function and refuses when its lines are others
 * (`paragraph-export.ts`).
 *
 * The rule that has to hold before a paragraph is offered at all is
 * {@link breaksAsDrawn}: its own words, unchanged, give the lines the page has.
 *
 * Lines above the first changed one are never touched. The page's own letters,
 * their kerning and their font stay there byte for byte.
 */

/** One line of a paragraph, as the page has it. */
export interface ParagraphLine {
  text: string;
  /** What stands between it and the next line in the text: a space, or nothing after a hyphen. */
  joint: string;
  /** From the paragraph's left edge to the end of its last letter, points. */
  width: number;
  /** From the first baseline down to this one, points. */
  down: number;
}

/** What the layout needs to know of a paragraph. Lengths are page points. */
export interface ParagraphText {
  text: string;
  lines: readonly ParagraphLine[];
  /** From baseline to baseline. */
  leading: number;
  /** Its widest line as drawn. No new line is wider. */
  width: number;
  /**
   * What the page's own font can write, with the advance of each character.
   * It has every character of `text`.
   */
  advances: ReadonlyMap<string, number>;
  /** Points the page adds between two letters: kerning, letter spacing. */
  pairs: ReadonlyMap<string, number>;
  /** The same for two letters that never stand together in the paragraph. */
  spacing: number;
}

/** Width of `text` in points, in the face that is written. */
export type TextWidth = (text: string) => number;

export interface NewLine {
  text: string;
  width: number;
  /** From the first baseline down to this one, points. */
  down: number;
}

export interface ParagraphLayout {
  /** How many of the page's lines stay as they are, from the top. */
  kept: number;
  /** The lines under them, to be written. An empty one is only room. */
  written: NewLine[];
  /** Every line from the top: what the reader will see. */
  lines: string[];
}

/** Rounding of a content stream's numbers, over a line. */
const SLACK = 0.02;

const segmenter = new Intl.Segmenter(undefined, { granularity: "grapheme" });

/**
 * A line may break after a space, and after a hyphen or dash between two
 * letters. Every piece keeps the spaces after it.
 */
const PIECES =
  /(?<= )(?=[^ ])|(?<=[\p{L}\p{N}][-\u2010\u2013\u2014])(?=\p{L})/u;

const trimEnd = (text: string) => text.replace(/ +$/, "");

/** The words up to the first place where a line may break. */
export const firstPiece = (text: string): string =>
  trimEnd(text.split(PIECES, 1)[0] ?? "");

/**
 * What a visitor typed, as it is laid out and written. Words copied from a web
 * page may have soft hyphens in them: a browser shows none, and the file would
 * have a hyphen for each.
 */
export function cleanText(text: string): string {
  return text
    .replace(/\r\n?/g, "\n")
    .replace(/\t/g, " ")
    .replace(/[\u0000-\u0009\u000b-\u001f\u00ad]/g, "")
    .replace(/[ \n]+$/, "");
}

/** Greedy lines no wider than `limit`; a word wider than that is cut. */
function wrap(text: string, limit: number, widthOf: TextWidth): string[] {
  const out: string[] = [];
  const fits = (line: string) => widthOf(trimEnd(line)) <= limit + SLACK;
  for (const part of text.split("\n")) {
    let line = "";
    for (let piece of part.split(PIECES)) {
      if (fits(line + piece)) {
        line += piece;
        continue;
      }
      if (line) out.push(trimEnd(line));
      line = "";
      if (!fits(piece)) {
        for (const { segment } of segmenter.segment(piece)) {
          if (line && !fits(line + segment)) {
            out.push(line);
            line = "";
          }
          line += segment;
        }
        piece = "";
      }
      line += piece;
    }
    out.push(trimEnd(line));
  }
  return out;
}

/** The width of `text` in the page's own font. NaN for a letter it lacks. */
export function ownWidth({
  advances,
  pairs,
  spacing,
}: Pick<ParagraphText, "advances" | "pairs" | "spacing">): TextWidth {
  return (text) => {
    let sum = 0;
    let before = "";
    for (const ch of text) {
      if (before) sum += pairs.get(before + ch) ?? spacing;
      sum += advances.get(ch) ?? NaN;
      before = ch;
    }
    return sum;
  };
}

/** Can the page's own font write all of `text`? */
export const ownCovers = (
  { advances }: Pick<ParagraphText, "advances">,
  text: string,
): boolean => [...text].every((ch) => ch === "\n" || advances.has(ch));

/**
 * The widest a line may be, measured: the widest of the page's lines, by
 * letter widths or as drawn. A pair of letters is not spaced alike everywhere,
 * so the two differ by a hair; `width` still holds, because a line that
 * measures wider is set that much closer when it is written.
 */
const limitOf = (p: ParagraphText, widthOf: TextWidth) =>
  Math.max(p.width, ...p.lines.map((l) => widthOf(l.text)));

/** Do the paragraph's own words, laid out, give the lines the page has? */
export function breaksAsDrawn(p: ParagraphText): boolean {
  const widthOf = ownWidth(p);
  const lines = wrap(p.text, limitOf(p, widthOf), widthOf);
  return (
    lines.length === p.lines.length &&
    lines.every((line, i) => line === p.lines[i]!.text)
  );
}

/** How many of the page's lines `text` still starts with, and what is left. */
function unchanged(p: ParagraphText, text: string): [number, string] {
  let at = 0;
  for (const [i, line] of p.lines.entries()) {
    const end = at + line.text.length;
    if (!text.startsWith(line.text, at)) return [i, text.slice(at)];
    const gap = /^ *\n?/.exec(text.slice(end))![0];
    const over = end + gap.length === text.length;
    const goesOn = i < p.lines.length - 1 && line.joint === "";
    if (!over && !gap && !goesOn) return [i, text.slice(at)];
    // The last line goes on only after Enter: more words on it change it.
    if (!over && i === p.lines.length - 1 && !gap.endsWith("\n"))
      return [i, text.slice(at)];
    at = end + gap.length;
    if (over) return [i + 1, ""];
  }
  return [p.lines.length, text.slice(at)];
}

/**
 * The words that have to be written if the paragraph is to say `text`: from
 * the start of the first line that changes. One face draws all of them.
 */
export function changedPart(
  p: ParagraphText,
  text: string,
): { kept: number; rest: string } {
  const clean = cleanText(text);
  let [kept, rest] = unchanged(p, clean);
  if (!rest || !ownCovers(p, rest)) return { kept, rest };
  // A shorter word at the start of the first changed line may fit on the line
  // above now. Only in the page's own font: in another, one line more of the
  // paragraph would change its look for the sake of a word.
  const widthOf = ownWidth(p);
  const above = p.lines[kept - 1];
  const start = clean.length - rest.length;
  if (above && clean[start - 1] !== "\n") {
    const joined = above.text + above.joint + firstPiece(rest);
    if (widthOf(joined) <= limitOf(p, widthOf) + SLACK) {
      kept--;
      rest = above.text + above.joint + rest;
    }
  }
  return { kept, rest };
}

/**
 * Lay the paragraph out with new words. `widthOf` measures the face that
 * writes the changed part: {@link ownWidth}, or a substitute's.
 */
export function layoutParagraph(
  p: ParagraphText,
  text: string,
  widthOf: TextWidth = ownWidth(p),
): ParagraphLayout {
  const { kept, rest } = changedPart(p, text);
  const own = ownCovers(p, rest);
  const limit = own ? limitOf(p, widthOf) : p.width;
  const last = p.lines[p.lines.length - 1]!;
  const written = rest
    ? wrap(rest, limit, widthOf).map((line, i) => {
        const at = kept + i;
        return {
          text: line,
          width: Math.min(p.width, line ? widthOf(line) : 0),
          down:
            p.lines[at]?.down ??
            last.down + (at - p.lines.length + 1) * p.leading,
        };
      })
    : [];
  return {
    kept,
    written,
    lines: [
      ...p.lines.slice(0, kept).map((l) => l.text),
      ...written.map((l) => l.text),
    ],
  };
}
