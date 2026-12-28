import type {
  PDFDocument,
  PDFFont,
  PDFPage,
  PDFPageDrawTextOptions,
} from "pdf-lib";
import { candidatePacks, loadCoverage } from "./font-coverage";
import { FontUnavailableError, embedDrawingFont } from "./unicode-font";
import { allWinAnsi } from "./winansi";

/**
 * A file name drawn letter for letter, for Merge PDF's contents page and its
 * names at the foot of the pages (organize-2, 2026-12-28). Both are loaded
 * with their option, and this with them.
 *
 * Until then the contents page put every name into ONE font: an emoji in one
 * name, or two names in two scripts, turned all of them into question marks,
 * and nothing said so. Now each name is on its own. It takes one font where
 * one has every letter, else a run per font; an emoji is left out; and a
 * letter no font of ours has is "?". A name that lost anything is remembered
 * for the note beside the result ({@link nameNote}). The names are not text
 * the visitor typed, so nothing here ever fails the merge.
 */
export interface NameRun {
  text: string;
  font: PDFFont;
}

type Lost = "letters" | "download";

interface Drawn {
  runs: NameRun[];
  lost?: Lost;
}

const ELLIPSIS = "…";

/** The joiners and selectors that build an emoji out of several. */
const JOINS = /[\p{Join_Control}\p{Variation_Selector}]/u;
/** Emoji and what builds them: pictures, not letters. */
const PICTURED =
  /[\p{Extended_Pictographic}\p{Emoji_Modifier}\p{Regional_Indicator}\p{Join_Control}\p{Variation_Selector}]/u;

/** Helvetica, built into every PDF reader, draws all of Latin-1. */
const latinOnly = (text: string) =>
  Array.from(text, (c) => (allWinAnsi([c]) ? c : "?")).join("");

const names = new WeakMap<PDFDocument, Map<string, Promise<Drawn>>>();
const lost = new WeakMap<PDFDocument, Map<string, Lost>>();
const builtIn = new WeakMap<PDFDocument, Promise<PDFFont>>();

/** The built-in font, once per document: it also draws every "…". */
function helvetica(doc: PDFDocument): Promise<PDFFont> {
  let font = builtIn.get(doc);
  if (!font) builtIn.set(doc, (font = embedDrawingFont(doc, [], "sans")));
  return font;
}

/** The font that draws all of `text`, or null when none of ours does. */
async function fontFor(
  doc: PDFDocument,
  text: string,
): Promise<PDFFont | null> {
  if (allWinAnsi([text])) return helvetica(doc);
  try {
    return await embedDrawingFont(doc, [text], "sans");
  } catch (err) {
    // Not the name's fault, and said in other words.
    if (err instanceof FontUnavailableError) throw err;
    return null;
  }
}

async function draw(doc: PDFDocument, name: string): Promise<Drawn> {
  const whole = await fontFor(doc, name);
  if (whole) return { runs: [{ text: name, font: whole }] };

  const coverage = await loadCoverage();
  const drawable = (text: string) =>
    allWinAnsi([text]) || candidatePacks(coverage, text).length > 0;
  let missing = false;
  // Of a letter no font has, a "?"; of a picture, nothing, and nothing of the
  // joiners and selectors after it, which some fonts have.
  let picture = false;
  // A name of nothing but pictures still needs something on its line.
  const kept =
    Array.from(name, (c) => {
      if (drawable(c) && !(picture && JOINS.test(c))) {
        picture = false;
        return c;
      }
      missing = true;
      picture = PICTURED.test(c);
      return picture ? "" : "?";
    })
      .join("")
      .replace(/\s+/g, " ")
      .trim() || "?";
  // As few runs as there are fonts to change: a space or a digit, which most
  // fonts have, stays with the letters before it.
  const parts: string[] = [];
  for (const c of kept) {
    const last = parts.at(-1);
    if (last !== undefined && drawable(last + c)) {
      parts[parts.length - 1] = last + c;
    } else parts.push(c);
  }
  const runs: NameRun[] = [];
  for (const part of parts) {
    const font = await fontFor(doc, part);
    if (font) runs.push({ text: part, font });
    else {
      // The table had the letter and shaping it gave a blank.
      missing = true;
      runs.push({ text: latinOnly(part), font: await helvetica(doc) });
    }
  }
  return { runs, ...(missing ? { lost: "letters" } : {}) };
}

/** `name` in the fonts that draw it. What it lost is kept for the note. */
export function nameRuns(
  doc: PDFDocument,
  rawName: string,
): Promise<NameRun[]> {
  const name = rawName.replace(/[\r\n\t]+/g, " ");
  let memo = names.get(doc);
  if (!memo) names.set(doc, (memo = new Map()));
  let drawn = memo.get(name);
  if (!drawn) {
    drawn = draw(doc, name).catch(async () => ({
      runs: [{ text: latinOnly(name), font: await helvetica(doc) }],
      lost: "download" as const,
    }));
    memo.set(name, drawn);
  }
  return drawn.then(({ runs, lost: how }) => {
    if (how) {
      const all = lost.get(doc) ?? new Map<string, Lost>();
      lost.set(doc, all.set(name, how));
    }
    return runs;
  });
}

/**
 * How wide `text` is as `drawText` writes it. A built-in font's own measure
 * takes the kerning between letters into account, and the line is written
 * without it: 75 dots with their spaces measured 407 points and took 456
 * (organize-3, 2026-12-28). So its letters are measured one by one.
 */
export function drawnWidth(font: PDFFont, text: string, size: number): number {
  if (!allWinAnsi([text])) return font.widthOfTextAtSize(text, size);
  let sum = 0;
  for (const c of text) sum += font.widthOfTextAtSize(c, size);
  return sum;
}

/** How wide the runs are, drawn one after the other. */
export const runsWidth = (runs: readonly NameRun[], size: number) =>
  runs.reduce((sum, r) => sum + drawnWidth(r.font, r.text, size), 0);

/** The runs if they fit `width`; else their longest opening, with "…". */
export async function fitRuns(
  doc: PDFDocument,
  runs: readonly NameRun[],
  size: number,
  width: number,
): Promise<readonly NameRun[]> {
  if (runsWidth(runs, size) <= width) return runs;
  const font = await helvetica(doc);
  const chars = runs.flatMap((r) =>
    Array.from(r.text, (c) => ({ text: c, font: r.font })),
  );
  const opening = (count: number): NameRun[] => {
    const cut: NameRun[] = [];
    for (const { text, font: of } of chars.slice(0, count)) {
      const last = cut.at(-1);
      if (last?.font === of) last.text += text;
      else cut.push({ text, font: of });
    }
    const last = cut.at(-1);
    if (last) last.text = last.text.trimEnd();
    if (last?.font === font) last.text += ELLIPSIS;
    else cut.push({ text: ELLIPSIS, font });
    return cut;
  };
  let lo = 0;
  let hi = chars.length;
  while (lo < hi) {
    const mid = Math.ceil((lo + hi) / 2);
    if (runsWidth(opening(mid), size) <= width) lo = mid;
    else hi = mid - 1;
  }
  return lo === 0 ? [] : opening(lo);
}

/** Draw the runs from `x`, `y` along a line turned `angle` degrees. */
export function drawRuns(
  page: PDFPage,
  runs: readonly NameRun[],
  size: number,
  { x, y, angle = 0 }: { x: number; y: number; angle?: number },
  options: PDFPageDrawTextOptions,
): void {
  const turn = (angle * Math.PI) / 180;
  let along = 0;
  for (const run of runs) {
    page.drawText(run.text, {
      ...options,
      x: x + along * Math.cos(turn),
      y: y + along * Math.sin(turn),
      size,
      font: run.font,
    });
    along += runsWidth([run], size);
  }
}

/** The names the note gives before it counts the rest. */
const SHOWN = 5;

function listed(of: readonly string[]): string {
  const shown = of.slice(0, SHOWN).map((n) => `“${n}”`);
  if (of.length > SHOWN) shown.push(`${of.length - SHOWN} more`);
  const last = shown.pop()!;
  return shown.length > 0 ? `${shown.join(", ")} and ${last}` : last;
}

/**
 * What the visitor is told of the names in `doc` that are not drawn as they
 * are, or null when all of them are.
 */
export function nameNote(doc: PDFDocument): string | null {
  const of = (how: Lost) =>
    [...(lost.get(doc) ?? [])].filter(([, h]) => h === how).map(([n]) => n);
  const letters = of("letters");
  const download = of("download");
  const said: string[] = [];
  if (letters.length > 0) {
    said.push(
      `Not every character of ${listed(letters)} could be drawn on the pages: we have no font for some of them. A letter we cannot draw is printed as “?”, and an emoji is left out.`,
    );
  }
  if (download.length > 0) {
    said.push(
      `${listed(download)} ${download.length === 1 ? "is" : "are"} printed with “?” because the font for ${download.length === 1 ? "it" : "them"} did not download. Check your connection and merge again.`,
    );
  }
  return said.length > 0 ? said.join(" ") : null;
}
