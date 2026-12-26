import type { PDFDocument, PDFFont, PDFPage } from "pdf-lib";
import { PdfEngineError } from "../engine";
import type { PdfLibModule } from "../pdf-lib";
import type { embedDrawingFont } from "../unicode-font";
import { fillOps, opacityOps } from "./content-edit";
import { hexString, num } from "./content-stream";
import {
  apply,
  invert,
  type GlyphRef,
  type Mat,
  type StreamAnalysis,
} from "./page-content";
import {
  changedPart,
  layoutParagraph,
  ownCovers,
  ownWidth,
  type NewLine,
  type ParagraphLayout,
  type TextWidth,
} from "./paragraph-layout";
import {
  lineArea,
  readPage,
  readParagraph,
  type NamedRun,
  type Paragraph,
} from "./paragraphs";
import type { StandardFace } from "../font-packs";
import { substituteLabel } from "./runs";
import { faceFor, needsUnicodeFace } from "./text";

/**
 * Write a retyped paragraph into its page.
 *
 * The paragraph is read again from the file and laid out again here. If it is
 * no longer one, or its lines are not those the editor drew, nothing is
 * written and the visitor is told: a save that breaks lines elsewhere than the
 * screen did is a different document.
 *
 * Only the lines from the first changed one on are taken out and written. The
 * face is one for all of them: the page's own font when it has every letter of
 * them, otherwise the nearest substitute.
 *
 * Loaded by `content-edit.ts` when a paragraph is saved, and not before.
 */

export interface ParagraphRequest {
  /** The runs of the paragraph, in the order of the page. */
  runs: readonly NamedRun[];
  /**
   * Every line of the new paragraph, as the editor drew them. Null when it
   * showed none for certain, its font still on the way.
   */
  lines: readonly string[] | null;
}

export interface ParagraphPlan {
  /** What goes: the letters of the lines that are written again. */
  gone: GlyphRef[];
  /** All of the paragraph. No other edit may touch them. */
  all: GlyphRef[];
  /** "own", or the substitute's name. */
  font: string;
  /** The operators that draw the new lines. Names their font on `page`. */
  write: (page: PDFPage) => string | null;
}

export interface SetParagraph {
  layout: ParagraphLayout;
  /** Null: the page's own font. */
  face: PDFFont | null;
  widthOf: TextWidth;
  /** Points added between two letters of a substitute. */
  spacing: number;
  /** "own", or the substitute's name. */
  font: string;
}

/** Letter spacing wide enough to be meant, in ems. Kerning is not. */
const MEANT_SPACING_EM = 0.03;
/** Letters may touch the edge of the page, not cross it. */
const EDGE = 0.5;

/** What to embed for the changed words `rest`; null for the page's own font. */
export const substituteFace = (
  p: Paragraph,
  rest: string,
): StandardFace | null => (ownCovers(p, rest) ? null : faceFor(rest, p.style));

/** Choose the face for the changed words and lay the paragraph out with it. */
export async function setParagraph(
  doc: PDFDocument,
  p: Paragraph,
  text: string,
  embedFont: typeof embedDrawingFont,
): Promise<SetParagraph> {
  const { rest } = changedPart(p, text);
  const face = substituteFace(p, rest);
  return setInFace(p, text, face && (await embedFont(doc, [rest], face)));
}

/**
 * Lay the paragraph out in `face`, which is {@link substituteFace}'s. The editor
 * draws what this returns, and the export writes it.
 */
export function setInFace(
  p: Paragraph,
  text: string,
  face: PDFFont | null,
): SetParagraph {
  if (!face) {
    const widthOf = ownWidth(p);
    return {
      layout: layoutParagraph(p, text, widthOf),
      face: null,
      widthOf,
      spacing: 0,
      font: "own",
    };
  }
  const { rest } = changedPart(p, text);
  const unicode = needsUnicodeFace(rest);
  const { show } = p.lead;
  const size = show.fs * show.th * p.scale;
  const spacing =
    Math.abs(p.spacing) > MEANT_SPACING_EM * p.size ? p.spacing : 0;
  // `widthOfTextAtSize` counts the kerning of a standard face, which nothing
  // writes. An embedded face joins letters, so there the whole line counts.
  const plain = (line: string) =>
    unicode
      ? face.widthOfTextAtSize(line, size)
      : [...line].reduce(
          (sum, ch) => sum + face.widthOfTextAtSize(ch, size),
          0,
        );
  const widthOf = (line: string) =>
    plain(line) + spacing * Math.max(0, [...line].length - 1);
  return {
    layout: layoutParagraph(p, text, widthOf),
    face,
    widthOf,
    spacing,
    font: substituteLabel(p.style, rest),
  };
}

export async function planParagraph(
  lib: PdfLibModule,
  doc: PDFDocument,
  page: PDFPage,
  analysis: StreamAnalysis,
  where: string,
  { runs, lines }: ParagraphRequest,
  text: string,
  embedFont: typeof embedDrawingFont,
): Promise<ParagraphPlan> {
  const p = readParagraph(readPage(lib, page, analysis), runs);
  if (typeof p === "string")
    throw new PdfEngineError(
      `A paragraph on ${where} can't be changed as a whole. Edit it line by line instead.`,
    );
  const set = await setParagraph(doc, p, text, embedFont);
  const { layout, font } = set;
  if (
    lines &&
    (layout.lines.length !== lines.length ||
      layout.lines.some((line, i) => line !== lines[i]))
  )
    throw new PdfEngineError(
      `The lines of a paragraph on ${where} would break in other places than the editor showed. Undo that edit and type it again.`,
    );
  const drawn = layout.written.filter((line) => line.text);
  if (runsOffPage(page, p, layout))
    throw new PdfEngineError(
      `A paragraph on ${where} runs off the page. Make it shorter.`,
    );
  return {
    gone: p.glyphs.slice(layout.kept).flat(),
    all: p.glyphs.flat(),
    font,
    write: (target) => (drawn.length ? operators(target, p, set, drawn) : null),
  };
}

/** Does a new line cross the edge of what a viewer shows of the page? */
export function runsOffPage(
  page: PDFPage,
  p: Paragraph,
  { written }: ParagraphLayout,
): boolean {
  const { x, y, width, height } = visibleBox(page);
  return written.some((line) => {
    // A line the page already had there may stand as near the edge as it did.
    if (!line.text || p.lines.some((l) => l.down === line.down)) return false;
    const box = lineArea(p, line);
    return (
      box.x0 < x - EDGE ||
      box.y0 < y - EDGE ||
      box.x1 > x + width + EDGE ||
      box.y1 > y + height + EDGE
    );
  });
}

/** What a viewer shows of the page. */
function visibleBox(page: PDFPage) {
  const crop = page.getCropBox();
  const media = page.getMediaBox();
  const x = Math.max(crop.x, media.x);
  const y = Math.max(crop.y, media.y);
  return {
    x,
    y,
    width: Math.min(crop.x + crop.width, media.x + media.width) - x,
    height: Math.min(crop.y + crop.height, media.y + media.height) - y,
  };
}

function operators(
  page: PDFPage,
  p: Paragraph,
  { face, widthOf, spacing, font }: SetParagraph,
  lines: readonly NewLine[],
): string {
  const { show } = p.lead;
  const key =
    font === "own" || !face
      ? page.node.newFontDictionary("EditF", p.font.ref!)
      : page.node.newFontDictionary(face.name, face.ref);
  const [a, b, c, d] = show.glyphs[p.lead.index]!.tm;
  const back = invert(show.ctm)!;
  /** Points of the page to units of the text. */
  const unit = show.th * p.scale;
  const out = lines.map((line) => {
    const at = apply(
      back,
      p.origin.x + line.down * p.along.y,
      p.origin.y - line.down * p.along.x,
    );
    const tm: Mat = [a, b, c, d, at.x, at.y];
    const gaps = Math.max(1, [...line.text].length - 1);
    // Set closer by the hair that it measures too wide.
    const closer = Math.min(0, (p.width - widthOf(line.text)) / gaps);
    const between = (face ? spacing : p.spacing) + closer;
    const shown = face
      ? `${face.encodeText(line.text).toString()} Tj`
      : ownLetters(p, line.text);
    return `${num(between / unit)} Tc ${tm.map(num).join(" ")} Tm ${shown}`;
  });
  return `q ${show.ctm.map(num).join(" ")} cm ${opacityOps(page, show)}${fillOps(p.lead)} BT ${key.toString()} ${num(show.fs)} Tf ${num(show.th * 100)} Tz 0 Tw ${num(show.ts)} Ts 0 Tr ${out.join(" ")} ET Q`;
}

/** The page's own codes, with its kerning where a pair has its own. */
function ownLetters(p: Paragraph, text: string): string {
  const { show } = p.lead;
  const em = show.fs * show.th * p.scale;
  const parts: (string | number)[] = [];
  let bytes: number[] = [];
  let before = "";
  for (const ch of text) {
    const by = before ? (p.pairs.get(before + ch) ?? p.spacing) - p.spacing : 0;
    if (Math.abs(by / em) > 0.0005) {
      parts.push(hexString(bytes), num((-by / em) * 1000));
      bytes = [];
    }
    bytes.push(...p.font.codeBytes(p.codes.get(ch)!));
    before = ch;
  }
  parts.push(hexString(bytes));
  return parts.length === 1 ? `${parts[0]} Tj` : `[${parts.join(" ")}] TJ`;
}
