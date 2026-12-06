import { outputName } from "./files";

/**
 * Small, pure helpers for drawing markups: colour parsing, opacity, note
 * text, line wrapping and arrowheads. The shared editor uses them
 * (`editor-export.ts`, `editor/comments.ts`, `editor/text.ts`,
 * `editor/object-svg.tsx`), as do the coordinate-op engine (`edit.ts`),
 * the Annotate PDF runner and its guide (`annotatedOutputName`).
 *
 * WHAT THIS MODULE USED TO BE. Until 2026-12-06 it was also the Annotate PDF
 * form's engine: `annotatePdf` flattened highlights, boxes, notes and lines
 * placed by typed coordinates, with `validateAnnotations`, `noteFitIssues`,
 * `findNoteOverflows` and `getAnnotatePageSizes` beside it. The form was
 * replaced by the shared editor on 2026-10-24 and nothing in production called
 * the engine after that, but its docblock still said the tool had "no PDF
 * /Annot comment objects" and "no freehand drawing canvas" — false of the
 * editor, which saves markups as comments and draws freehand ink. Audit
 * annotate-pdf#6 deleted the engine; the tests that exercised it now run the
 * editor's export (`exportEditedPdf`) for the same properties.
 * `annotate-live-exports.test.ts` fails if an export here loses its last
 * production importer, so dead code cannot hide in this file again.
 */

/** A page's size in PDF points, as displayed (rotation- and crop-aware). */
export interface PageSize {
  width: number;
  height: number;
}

/** RGB channels in the 0–1 range pdf-lib expects. */
interface Rgb {
  r: number;
  g: number;
  b: number;
}

/** A download name for an annotated document, derived from the source file. */
export function annotatedOutputName(sourceName: string): string {
  return outputName(sourceName || "document", "annotated");
}

/**
 * Parse a `#rgb` / `#rrggbb` hex color (the leading `#` is optional) into 0–1
 * channels. Returns `null` for anything that isn't a valid hex color so callers
 * can reject it with a clear message.
 */
export function parseHexColor(hex: string): Rgb | null {
  if (typeof hex !== "string") return null;
  const match = /^#?([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(hex.trim());
  if (!match) return null;
  let digits = match[1]!;
  if (digits.length === 3) {
    digits = digits
      .split("")
      .map((c) => c + c)
      .join("");
  }
  const int = Number.parseInt(digits, 16);
  return {
    r: ((int >> 16) & 0xff) / 255,
    g: ((int >> 8) & 0xff) / 255,
    b: (int & 0xff) / 255,
  };
}

/** True when `hex` is a color pdf-lib can draw with. */
export function isValidHexColor(hex: string): boolean {
  return parseHexColor(hex) !== null;
}

/** Clamp an opacity into pdf-lib's meaningful [0, 1] range; NaN → fully opaque. */
export function clampOpacity(value: number): number {
  if (!Number.isFinite(value)) return 1;
  return Math.min(1, Math.max(0, value));
}

/**
 * Normalize note text for drawing: tabs become spaces and newlines are
 * preserved so callers can wrap on them.
 *
 * WHAT THIS FUNCTION USED TO DO, AND WHY IT NO LONGER DOES IT
 *
 * Until 2026-08-10 it SUBSTITUTED. Every character WinAnsi cannot represent —
 * all CJK, Cyrillic, Greek, Arabic, Hebrew, Hindi, every emoji, and ordinary
 * marks like the arrow and the tick — became `?` and the export reported
 * success. A user annotating a contract in Chinese was told "Markups applied"
 * and downloaded a PDF of question marks: their words destroyed, with nothing
 * anywhere saying so. That was replaced by a refusal, which was right and
 * remains the rule.
 *
 * The refusal is no longer HERE, because the alphabet limit is no longer here.
 * A real Unicode face is now chosen and embedded by `embedDrawingFont`
 * (`unicode-font.ts`; the editor calls it once per text box), which draws Bengali, Chinese, Japanese, Korean, Cyrillic, Greek, Devanagari
 * and Latin-Extended, and which refuses — by name, per character, saying which
 * scripts it does and does not draw — for everything else. One place decides,
 * and it is the place that knows what the font can do. Leaving a second,
 * narrower refusal here would have meant Bengali notes rejected by a check that
 * had not noticed the fonts arrived.
 *
 * The invariant that survived both changes: this never substitutes. It returns
 * the user's characters, or the caller throws. There is no third outcome.
 */
export function sanitizeNoteText(text: string): string {
  let out = "";
  for (const ch of text) {
    out += ch === "\t" ? "    " : ch;
  }
  return out;
}

/** Break a single over-long word into width-bounded chunks, char by char. */
function breakWord(
  word: string,
  maxWidth: number,
  measure: (s: string) => number,
): string[] {
  const chunks: string[] = [];
  let current = "";
  for (const ch of word) {
    const next = current + ch;
    if (current && measure(next) > maxWidth) {
      chunks.push(current);
      current = ch;
    } else {
      current = next;
    }
  }
  if (current) chunks.push(current);
  return chunks;
}

/**
 * Greedily wrap `text` into lines no wider than `maxWidth`, measured by
 * `measure`. Explicit newlines always start a new line. A `maxWidth ≤ 0` (or
 * non-finite) disables width-wrapping and returns one line per input line. A
 * single word wider than `maxWidth` is split across lines so nothing overflows.
 *
 * `measure` is injected (rather than a pdf-lib font) so wrapping is pure and
 * testable with plain numbers.
 */
export function wrapText(
  text: string,
  maxWidth: number,
  measure: (s: string) => number,
): string[] {
  const paragraphs = text.replace(/\r\n?/g, "\n").split("\n");
  const wrap = Number.isFinite(maxWidth) && maxWidth > 0;
  const lines: string[] = [];

  for (const paragraph of paragraphs) {
    if (!wrap || paragraph.length === 0) {
      lines.push(paragraph);
      continue;
    }
    const parts = paragraph.split(/(\s+)/).filter((part) => part.length > 0);
    let current = "";
    for (const part of parts) {
      const pieces =
        measure(part) > maxWidth ? breakWord(part, maxWidth, measure) : [part];
      for (const piece of pieces) {
        const next = current + piece;
        if (current && measure(next) > maxWidth) {
          lines.push(current.trimEnd());
          current = piece.trimStart();
        } else {
          current = next;
        }
      }
    }
    lines.push(current.trimEnd());
  }

  return lines;
}

interface Point {
  x: number;
  y: number;
}

interface Segment {
  start: Point;
  end: Point;
}

/**
 * The two short segments forming a `V` arrowhead at a line's end point (x2, y2),
 * opening back toward its start (x1, y1). `size` is the barb length in points
 * and `spread` the half-angle between each barb and the shaft. Returns `[]` for
 * a zero-length line or a non-positive size.
 */
export function arrowHeadSegments(
  x1: number,
  y1: number,
  x2: number,
  y2: number,
  size: number,
  spread = Math.PI / 7,
): Segment[] {
  const dx = x2 - x1;
  const dy = y2 - y1;
  const length = Math.hypot(dx, dy);
  if (length === 0 || size <= 0 || !Number.isFinite(length)) return [];
  const angle = Math.atan2(dy, dx);
  const tip: Point = { x: x2, y: y2 };
  return [
    {
      start: tip,
      end: {
        x: x2 - size * Math.cos(angle - spread),
        y: y2 - size * Math.sin(angle - spread),
      },
    },
    {
      start: tip,
      end: {
        x: x2 - size * Math.cos(angle + spread),
        y: y2 - size * Math.sin(angle + spread),
      },
    },
  ];
}
