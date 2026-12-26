/**
 * Does a .docx put each paragraph where the PDF has it (wave 10, 2026-12-26,
 * heartbeat key `docxParagraphLayout`)? A generated page, and the check of
 * the Word file made from it, for the start-up proof in the worker image
 * (`provesDocxParagraphLayout`) and for the proof of a deployment.
 *
 * The check does not ask for one spelling of a place. poppler may give a line
 * whose halves stand far apart as one paragraph with a tab or as two, and
 * both can be right; so it works out where Word starts the words, from the
 * margins, the indents, the side and the tab stops (this file's own sums, not
 * `./docx-placement`'s), and compares that with where they were drawn.
 */
import { PDFDocument, type PDFFont } from "pdf-lib";
import { embedDrawingFont } from "@/lib/pdf/unicode-font";
import {
  asXmlCarries,
  docxLayoutProblems,
  docxPageTexts,
  docxStructureProblems,
  readDocxStructure,
  type DocxBodyBlock,
  type DocxStructure,
} from "./docx-structure";

type Paragraph = Extract<DocxBodyBlock, { kind: "p" }>;

/** Words drawn on a page: from `x`, `width` wide, points. */
export interface DrawnPiece {
  text: string;
  x: number;
  width: number;
}

/** How far Word's start may be from the PDF's, points. */
export const PLACE_SLACK = 3;

const textOf = (p: Paragraph) => p.runs.map((r) => r.text).join("");

/**
 * Where Word starts `piece`, points from the page's left edge: it must begin
 * a paragraph, or follow one of its tabs. Null when it does neither.
 */
export function wordStartOf(
  body: Pick<DocxStructure, "blocks" | "textWidth" | "textLeft">,
  piece: DrawnPiece,
): number | null {
  if (body.textWidth === undefined || body.textLeft === undefined) return null;
  for (const p of body.blocks) {
    if (p.kind !== "p") continue;
    const at = textOf(p)
      .split("\t")
      .findIndex((cell) => cell.startsWith(piece.text));
    if (at < 0) continue;
    const { left = 0, right = 0, firstLine = 0, hanging = 0 } = p.indents ?? {};
    let twips: number;
    if (at > 0) {
      const stop = p.tabs?.[at - 1];
      if (!stop) return null;
      twips = stop.pos - (stop.kind === "right" ? piece.width * 20 : 0);
    } else if (p.jc === "right")
      twips = body.textWidth - right - piece.width * 20;
    else if (p.jc === "center")
      twips = (left + body.textWidth - right - piece.width * 20) / 2;
    else twips = left + firstLine - hanging;
    return (body.textLeft + twips) / 20;
  }
  return null;
}

/** The first of `pieces` Word starts somewhere else, in words; or null. */
export function misplacedPiece(
  body: Pick<DocxStructure, "blocks" | "textWidth" | "textLeft">,
  pieces: readonly DrawnPiece[],
): string | null {
  for (const piece of pieces) {
    const at = wordStartOf(body, piece);
    if (at === null)
      return `"${piece.text}" starts no paragraph and follows no tab stop`;
    if (Math.abs(at - piece.x) > PLACE_SLACK)
      return `"${piece.text}" starts ${at.toFixed(1)} points from the page's edge, not ${piece.x.toFixed(1)}`;
  }
  return null;
}

const PAGE = { width: 612, height: 792, left: 54, right: 558 } as const;

/** The probe's words. */
export const DOCX_PLACEMENT_PROBE = {
  title: "Placement probe",
  left: "Harbour office",
  right: "26 December",
  label: "Vessel:",
  answer: "Meghna Queen",
  justified:
    "The tide tables for the coming year are kept in the harbour office, where any master of a vessel may read them without charge on a working day. A copy is sent by post to those who ask for it in writing, and a second copy hangs on the board beside the main gate, under glass, for the crews who come in after dark.",
  items: [
    "Report to the office before the lines are made fast, and leave the name of the vessel, its length and the hour at which it means to sail.",
    "Keep the steps clear.",
  ],
  last: "Signed for the harbour",
} as const;
/** How far below the last item the last line stands, points. */
const WHITE = 90;

/** The probe's PDF, and where each of its paragraphs starts. */
export async function docxPlacementProbePdf(): Promise<{
  pdf: Uint8Array;
  pieces: DrawnPiece[];
}> {
  const doc = await PDFDocument.create();
  const p = DOCX_PLACEMENT_PROBE;
  const texts = [
    p.title,
    p.left,
    p.right,
    p.label,
    p.answer,
    p.justified,
    ...p.items,
    p.last,
    "\u2022",
  ];
  const font = await embedDrawingFont(doc, texts, "sans");
  const page = doc.addPage([PAGE.width, PAGE.height]);
  const pieces: DrawnPiece[] = [];
  let y = 80;
  const draw = (text: string, x: number, size = 11, f: PDFFont = font) =>
    page.drawText(text, { x, y: PAGE.height - y, size, font: f });
  const width = (text: string, size = 11) => font.widthOfTextAtSize(text, size);
  const piece = (text: string, x: number, size = 11) =>
    pieces.push({ text, x, width: width(text, size) });
  /** A paragraph from `x`, its first line from `first`. */
  const prose = (text: string, first: number, x: number, justified = false) => {
    let words: string[] = [];
    let at = first;
    const flush = (last: boolean) => {
      if (justified && !last) {
        const ink = words.reduce((sum, w) => sum + width(w), 0);
        const gap = (PAGE.right - at - ink) / (words.length - 1);
        for (const w of words) {
          draw(w, at);
          at += width(w) + gap;
        }
      } else draw(words.join(" "), at);
      y += 14;
      at = x;
    };
    for (const word of text.split(" ")) {
      if (
        words.length > 0 &&
        width([...words, word].join(" ")) > PAGE.right - at
      ) {
        flush(false);
        words = [];
      }
      words.push(word);
    }
    flush(true);
  };

  const middle = (PAGE.left + PAGE.right - width(p.title, 16)) / 2;
  draw(p.title, middle, 16);
  piece(p.title, middle, 16);
  y += 40;
  draw(p.left, PAGE.left);
  piece(p.left, PAGE.left);
  draw(p.right, PAGE.right - width(p.right));
  piece(p.right, PAGE.right - width(p.right));
  y += 30;
  draw(p.label, PAGE.left);
  piece(p.label, PAGE.left);
  draw(p.answer, 150);
  piece(p.answer, 150);
  y += 34;
  piece(p.justified.split(" ").slice(0, 3).join(" "), PAGE.left + 18);
  prose(p.justified, PAGE.left + 18, PAGE.left, true);
  y += 14;
  for (const item of p.items) {
    draw("\u2022", 72);
    piece("\u2022", 72);
    prose(item, 86, 86);
    y += 5;
  }
  y += WHITE - 5;
  draw(p.last, PAGE.left);
  piece(p.last, PAGE.left);
  return { pdf: await doc.save(), pieces };
}

/**
 * Why `docx` is NOT the probe's page, or null when it is; one reason each, so
 * that each negative control fails on its own check:
 *   1. "structure" (Word could refuse it) and "layout" (`docxLayoutProblems`);
 *   2. "text": the words read back are not poppler's;
 *   3. "place: …": a paragraph starts somewhere else than on the page;
 *   4. "hang": a list item's later lines do not start under its words;
 *   5. "justified": the paragraph with two straight edges has not got them;
 *   6. "space": the white above the last line is gone.
 */
export async function docxPlacementProblem(
  docx: Uint8Array,
  flowText: string[],
  pieces: readonly DrawnPiece[],
): Promise<string | null> {
  if ((await docxStructureProblems(docx)).length > 0) return "structure";
  const body = await readDocxStructure(docx);
  if (docxLayoutProblems(body).length > 0) return "layout";
  const want = flowText.map(asXmlCarries);
  const read = docxPageTexts(body).map(asXmlCarries);
  if (read.length !== want.length || read.some((t, k) => t !== want[k]))
    return "text";
  const wrong = misplacedPiece(body, pieces);
  if (wrong) return `place: ${wrong}`;
  const p = DOCX_PLACEMENT_PROBE;
  const holding = (text: string) =>
    body.blocks.find(
      (b): b is Paragraph => b.kind === "p" && textOf(b).includes(text),
    );
  const item = holding(p.items[0].slice(0, 20));
  const under = ((body.textLeft ?? 0) + (item?.indents?.left ?? 0)) / 20;
  if (Math.abs(under - 86) > PLACE_SLACK) return "hang";
  if (holding(p.justified.slice(0, 20))?.jc !== "both") return "justified";
  const last = body.blocks.indexOf(holding(p.last)!);
  const above = body.blocks[last - 1];
  const white =
    (body.blocks[last] as Paragraph).spacing?.before ??
    (above?.kind === "p" ? above.spacing?.after : 0) ??
    0;
  // The white between the lines, less what the lines themselves hold of it.
  return white / 20 > WHITE * 0.75 && white / 20 < WHITE * 1.1 ? null : "space";
}
