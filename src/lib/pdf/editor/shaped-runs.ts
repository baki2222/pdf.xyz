import { calledSpaces, drawnSpaces, level } from "../drawn-spaces";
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
  "This text is stored in the PDF as shapes, not as the letters you read, so changing it here would damage its words. To replace it, put a Whiteout box over it and type the new words with the Text tool.";

/** Nearer than this to a letter, in ems, is a part of its word. */
const TOUCHES = 0.1;

/** Does `str` by itself say that it is not what stands on the page? */
const misread = (str: string) =>
  UNNAMED.test(str) || /^\s*\p{M}/u.test(str) || misplacedIn(str).length > 0;

interface ShapedPage {
  /** The glyphs of a cluster whose letters the file names beside it. */
  named: Set<ShownGlyph>;
  /** Is a letter that the file calls a space in this run, or beside it? */
  touches: ((glyphs: readonly GlyphRef[]) => boolean) | null;
}

function readShaped(lib: PdfLibModule, page: StreamAnalysis): ShapedPage {
  const stretches = stretchesOf(lib, page);
  const named = new Set<ShownGlyph>();
  for (const { says, glyphs } of stretches) {
    const text = says && usable(says(glyphs.length));
    if (!text || !SHAPED.test(text)) continue;
    if (text === glyphs.map((g) => g.glyph.unicode).join("")) continue;
    for (const g of glyphs) named.add(g.glyph);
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
  if (misread(str)) return SHAPES_NOT_LETTERS;
  let shaped = pages.get(page);
  if (!shaped) pages.set(page, (shaped = readShaped(lib, page)));
  const { named, touches } = shaped;
  // Almost every page: nothing on it is like that.
  if (named.size === 0 && !touches) return null;
  const glyphs = glyphsInRun(page, run);
  return glyphs.some((g) => named.has(g.show.glyphs[g.index]!)) ||
    touches?.(glyphs)
    ? SHAPES_NOT_LETTERS
    : null;
}
