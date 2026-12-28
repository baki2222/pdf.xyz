/**
 * Does THIS worker image's PDF to Word read a page of Arabic in order
 * (2026-12-27, heartbeat key `docxRightToLeft`)? One generated page for the
 * start-up proof (`provesDocxRightToLeft`): a sentence with a date and a code
 * in it, and a drawn table of two columns under it.
 *
 * The page needs no font of the image, and none of ours: it brings its own,
 * whose every sign is the same box, and which says what letter each code is.
 * Poppler reads letters by that and by their places, so the answer is the same
 * on any image. The letters stand as a browser would draw them, the first word
 * at the right.
 *
 * An image before this key gives every word and line back to front.
 */
import { PDFDocument, PDFName, PDFRawStream } from "pdf-lib";
import {
  type DocxBodyBlock,
  docxLayoutProblems,
  type DocxReadRun,
  docxStructureProblems,
  readDocxStructure,
} from "./docx-structure";

export const DOCX_RIGHT_TO_LEFT_PROBE = {
  sentence: "توافق الشركة على دفع المبلغ قبل 15/01/2027 حسب العقد رقم INV-204.",
  date: "15/01/2027",
  /** The first column is the rightmost. */
  rows: [
    ["الوصف", "المبلغ"],
    ["كرسي خشبي", "1,250.50"],
    ["طاولة كبيرة", "980.00"],
  ],
} as const;

const PAGE = { width: 612, height: 792 };
const RIGHT = 540;
const SIZE = 12;
/** Every sign is half as wide as it is high, a space a quarter. */
const EM = { sign: 500, space: 250 };
const TABLE = { left: 240, top: 150, column: 150, row: 28 };
const FROM_RIGHT = /\p{Script=Arabic}/u;

/** `text`'s signs from left to right, as a page shows them. */
export const asDrawn = (text: string): string =>
  text
    .split(" ")
    .map((word) =>
      FROM_RIGHT.test(word)
        ? [...word].reverse().join("")
        : // The full stop after a Latin word stands left of it.
          word.replace(/^(.*[^.])(\.)$/, "$2$1"),
    )
    .reverse()
    .join(" ");

/** The page, or one with other words in its places. */
export async function docxRightToLeftProbePdf(
  words: {
    sentence: string;
    rows: readonly (readonly string[])[];
  } = DOCX_RIGHT_TO_LEFT_PROBE,
): Promise<Uint8Array> {
  const { sentence, rows } = words;
  const signs = [...new Set([sentence, ...rows.flat()].join(""))].sort();
  const codeOf = new Map(signs.map((sign, i) => [sign, 33 + i]));
  const wide = (sign: string) => (sign === " " ? EM.space : EM.sign);
  const hex = (n: number, digits: number) =>
    n.toString(16).toUpperCase().padStart(digits, "0");

  const doc = await PDFDocument.create();
  const page = doc.addPage([PAGE.width, PAGE.height]);
  const { context } = doc;
  const stream = (body: string): PDFRawStream => context.stream(body);
  const glyph = (body: string) => context.register(stream(body));
  const last = 33 + signs.length - 1;
  const font = context.register(
    context.obj({
      Type: "Font",
      Subtype: "Type3",
      FontBBox: [0, -200, 500, 800],
      FontMatrix: [0.001, 0, 0, 0.001, 0, 0],
      FirstChar: 33,
      LastChar: last,
      Widths: signs.map(wide),
      Encoding: {
        Type: "Encoding",
        Differences: [33, ...signs.map((s) => (s === " " ? "blank" : "box"))],
      },
      CharProcs: {
        box: glyph(`${EM.sign} 0 0 0 450 600 d1 50 0 400 600 re f`),
        blank: glyph(`${EM.space} 0 0 0 0 0 d1`),
      },
      Resources: {},
      ToUnicode: context.register(
        stream(
          [
            "/CIDInit /ProcSet findresource begin 12 dict begin begincmap",
            "/CMapName /Probe def /CMapType 2 def",
            "1 begincodespacerange <00> <FF> endcodespacerange",
            `${signs.length} beginbfchar`,
            ...signs.map(
              (s) =>
                `<${hex(codeOf.get(s)!, 2)}> <${hex(s.codePointAt(0)!, 4)}>`,
            ),
            "endbfchar endcmap end end",
          ].join("\n"),
        ),
      ),
    }),
  );
  page.node.setFontDictionary(PDFName.of("Probe"), font);

  const drawing: string[] = [];
  /** `text` with its first word at `right`, on a line `y` from the top. */
  const write = (text: string, right: number, y: number) => {
    const drawn = [...asDrawn(text)];
    const width = drawn.reduce((s, c) => s + wide(c), 0) * (SIZE / 1000);
    const codes = drawn.map((c) => hex(codeOf.get(c)!, 2)).join("");
    drawing.push(
      `BT /Probe ${SIZE} Tf 1 0 0 1 ${right - width} ${PAGE.height - y} Tm <${codes}> Tj ET`,
    );
  };
  write(sentence, RIGHT, 100);
  const { left, top, column, row } = TABLE;
  rows.forEach((cells, r) =>
    cells.forEach((text, c) =>
      write(text, left + (2 - c) * column - 8, top + r * row + 18),
    ),
  );
  const line = (x0: number, y0: number, x1: number, y1: number) =>
    drawing.push(
      `1 w ${x0} ${PAGE.height - y0} m ${x1} ${PAGE.height - y1} l S`,
    );
  for (let r = 0; r <= rows.length; r++)
    line(left, top + r * row, left + 2 * column, top + r * row);
  for (let c = 0; c <= 2; c++)
    line(left + c * column, top, left + c * column, top + rows.length * row);
  page.node.addContentStream(glyph(drawing.join("\n")));
  return doc.save();
}

type Paragraph = Extract<DocxBodyBlock, { kind: "p" }>;
type Table = Extract<DocxBodyBlock, { kind: "tbl" }>;
const textOf = (p: { runs: readonly DocxReadRun[] }) =>
  p.runs.map((r) => r.text).join("");

/**
 * Why `docx` is NOT the probe's page, or null when it is; one reason each, so
 * that each negative control fails on its own check:
 *   1. "structure" (Word could refuse it) and "layout" (`docxLayoutProblems`);
 *   2. "table": it is not one table that starts at the right;
 *   3. "columns": its cells, the rightmost column first, are others;
 *   4. "text": the sentence is not one paragraph, word for word;
 *   5. "side": a paragraph with Arabic letters does not start at the right, or
 *      such letters are in a run that does not run from there;
 *   6. "date": the date is in such a run, where Word would turn it round.
 */
export async function docxRightToLeftProblem(
  docx: Uint8Array,
): Promise<string | null> {
  if ((await docxStructureProblems(docx)).length > 0) return "structure";
  const body = await readDocxStructure(docx);
  if (docxLayoutProblems(body).length > 0) return "layout";
  const { sentence, date, rows } = DOCX_RIGHT_TO_LEFT_PROBE;
  const tables = body.blocks.filter((b): b is Table => b.kind === "tbl");
  if (tables.length !== 1 || !tables[0]!.bidiVisual) return "table";
  const paragraphsOf = (blocks: readonly DocxBodyBlock[]) =>
    blocks.filter(
      (b): b is Paragraph => b.kind === "p" && textOf(b).trim() !== "",
    );
  const cells = tables[0]!.rows.map((row) =>
    row.cells.map((c) => paragraphsOf(c.blocks)),
  );
  if (
    JSON.stringify(cells.map((r) => r.map((c) => c.map(textOf).join("\n")))) !==
    JSON.stringify(rows)
  )
    return "columns";
  const own = paragraphsOf(body.blocks);
  if (own.length !== 1 || textOf(own[0]!) !== sentence) return "text";
  const all = [...own, ...cells.flat(2)];
  if (
    all.some(
      (p) =>
        FROM_RIGHT.test(textOf(p)) &&
        (!p.bidi || p.runs.some((r) => FROM_RIGHT.test(r.text) && !r.rtl)),
    )
  )
    return "side";
  const dated = own[0]!.runs.filter((r) => r.text.includes(date));
  return dated.length === 1 && !dated[0]!.rtl ? null : "date";
}
