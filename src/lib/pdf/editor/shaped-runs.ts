import { calledSpaces, drawnSpaces, level } from "../drawn-spaces";
import { unsupportedScriptFor } from "../font-packs";
import { stretchesOf, usable } from "../marked-stretches";
import { misplacedIn, UNNAMED } from "../misread";
import type { PdfLibModule } from "../pdf-lib";
import { SHAPED } from "../shaped-text";
import {
  glyphsInRun,
  type GlyphRef,
  type RunGeometry,
  type ShownGlyph,
  type StreamAnalysis,
} from "./page-content";

/**
 * Text that cannot be retyped without damage to it.
 *
 * In Bengali, Hindi and like scripts a PDF holds the shapes of letters, and
 * what a line reads as may lack letters or have them in another order than they
 * are read in. The editor puts that text in the box to be typed over: whoever
 * changed one word of it lost the others (until 2026-12-27).
 */
export const SHAPES_NOT_LETTERS =
  "This text is stored in the PDF as shapes, not as the letters you read, so changing it here would damage its words. To replace it, put a Whiteout box over it and type the new words with the Text tool. The old text stays in the file under the box; the Redact tool removes it.";

/** The same for a script that the Text tool has no font for. */
export const SHAPES_NO_FONT =
  "This text is stored in the PDF as shapes, not as the letters you read, so changing it here would damage its words. The Text tool can't write this script either. To replace it, put a Whiteout box over it and place a picture of the new words with the Image tool. The old text stays in the file under the box; the Redact tool removes it.";

const refusalFor = (text: string) =>
  [...text].some((ch) => unsupportedScriptFor(ch.codePointAt(0)!))
    ? SHAPES_NO_FONT
    : SHAPES_NOT_LETTERS;

/** Nearer than this to a letter, in ems, is a part of its word. */
const TOUCHES = 0.1;

/** Does `str` by itself say that it is not what stands on the page? */
const misread = (str: string) =>
  UNNAMED.test(str) || /^\s*\p{M}/u.test(str) || misplacedIn(str).length > 0;

/** The letters of `text`, whatever their order and the spaces between them. */
function countOf(text: string): Map<string, number> {
  const count = new Map<string, number>();
  for (const ch of text.normalize("NFKD").replace(/[\s\p{Cf}]/gu, ""))
    count.set(ch, (count.get(ch) ?? 0) + 1);
  return count;
}

/**
 * Do the shapes that would go hold a letter that the line does not show? For
 * pdf.js a sign without a width can be a text of its own: "ಮತ್ತ" was offered,
 * and its last sign went with it. A line that is painted twice, for a shadow,
 * has every letter twice, and both go.
 */
function losesMore(str: string, glyphs: readonly GlyphRef[]): boolean {
  const shown = countOf(str);
  const gone = countOf(
    glyphs.map((g) => g.show.glyphs[g.index]!.unicode).join(""),
  );
  const times = [...gone].map(([ch, n]) => n / (shown.get(ch) ?? 0));
  const most = Math.max(0, ...times);
  return (
    most > 1 && !(Number.isInteger(most) && times.every((n) => n === most))
  );
}

/**
 * In Hebrew and Arabic a point that is drawn by itself goes with the letter it
 * is on, as whoever takes the letter out expects.
 */
const POINTED = /[\p{Script=Hebrew}\p{Script=Arabic}]/u;

interface ShapedPage {
  /** A cluster whose letters the file names beside it: its glyphs, and them. */
  named: Map<ShownGlyph, string>;
  /** Is a letter that the file calls a space in this run, or beside it? */
  touches: ((glyphs: readonly GlyphRef[]) => boolean) | null;
}

function readShaped(lib: PdfLibModule, page: StreamAnalysis): ShapedPage {
  const stretches = stretchesOf(lib, page);
  const named = new Map<ShownGlyph, string>();
  for (const { says, glyphs } of stretches) {
    const text = says && usable(says(glyphs.length));
    if (!text || !SHAPED.test(text)) continue;
    if (text === glyphs.map((g) => g.glyph.unicode).join("")) continue;
    for (const g of glyphs) named.set(g.glyph, text);
  }
  const all = stretches.flatMap((s) => s.glyphs);
  const spaces = drawnSpaces(all);
  const unsaid = calledSpaces(all, spaces);
  const letters = all
    .filter((g) => unsaid.has(g.glyph))
    .map((g) => spaces.onLine(g));
  if (letters.length === 0) return { named, touches: null };
  return {
    named,
    touches: (glyphs) =>
      glyphs.some(({ show, index }) => {
        const own = spaces.onLine({ show, glyph: show.glyphs[index]! });
        const near = TOUCHES * own.em;
        return letters.some(
          (l) =>
            level(l, own) && l.from < own.to + near && l.to > own.from - near,
        );
      }),
  };
}

const pages = new WeakMap<StreamAnalysis, ShapedPage>();

/** Why the text of `run` cannot be retyped, or null when it can. */
export function shapedRefusal(
  lib: PdfLibModule,
  page: StreamAnalysis,
  run: RunGeometry,
): string | null {
  const { str = "" } = run;
  let shaped = pages.get(page);
  if (!shaped) pages.set(page, (shaped = readShaped(lib, page)));
  const { named, touches } = shaped;
  const bad = misread(str);
  // Almost every line: nothing on its page is like that.
  if (!bad && !SHAPED.test(str) && named.size === 0 && !touches) return null;
  const glyphs = glyphsInRun(page, run);
  const names = glyphs.map((g) => named.get(g.show.glyphs[g.index]!) ?? "");
  return bad ||
    names.some(Boolean) ||
    touches?.(glyphs) ||
    (SHAPED.test(str) && !POINTED.test(str) && losesMore(str, glyphs))
    ? refusalFor(str + names.join(""))
    : null;
}
