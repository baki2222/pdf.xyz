// @native-canvas
/**
 * Audit wave 2, pdf-to-markdown#7: bold and italic, read from the PDF's own
 * fonts.
 *
 * Until this test headings were found by SIZE alone and no **bold** or
 * *italic* was ever written, although every text item names its font. Real
 * bytes (Helvetica, Helvetica-Bold, Helvetica-Oblique drawn by pdf-lib), the
 * reader pdf.js runs (the legacy build), the converter, and the Markdown
 * read back:
 *  - a bold phrase inside a sentence comes out as `**phrase**`, an oblique
 *    one as `*phrase*`;
 *  - a short line set wholly in bold at body size, with space above and
 *    below, becomes the lowest heading level;
 *  - NEGATIVE CONTROL: a document in regular Helvetica only gets no markup
 *    and no extra heading.
 */
import { describe, expect, it } from "vitest";
import {
  PDFDocument,
  StandardFonts,
  type PDFFont,
  type PDFPage,
} from "pdf-lib";
import { pdfToMarkdown } from "./pdf-to-markdown-read";

const legacy = async () =>
  (await import("pdfjs-dist/legacy/build/pdf.mjs")) as unknown as Pick<
    typeof import("pdfjs-dist"),
    "getDocument"
  >;

const SIZE = 11;
const PITCH = 14;

/** Draw runs of [text, font] one after another on a line. */
function runs(page: PDFPage, y: number, parts: [string, PDFFont][]) {
  let x = 72;
  for (const [text, font] of parts) {
    page.drawText(text, { x, y, size: SIZE, font });
    x += font.widthOfTextAtSize(text, SIZE);
  }
}

async function emphasisPdf(styled: boolean): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  const regular = await doc.embedFont(StandardFonts.Helvetica);
  const bold = styled
    ? await doc.embedFont(StandardFonts.HelveticaBold)
    : regular;
  const italic = styled
    ? await doc.embedFont(StandardFonts.HelveticaOblique)
    : regular;
  const page = doc.addPage([612, 792]);
  let y = 720;
  // A wrapped paragraph: two lines at one pitch, a bold phrase in the first
  // and an oblique one in the second.
  runs(page, y, [
    ["The payment is due ", regular],
    ["within thirty days", bold],
    [" of the invoice date, and every reminder", regular],
  ]);
  y -= PITCH;
  runs(page, y, [
    ["is sent by post to the ", regular],
    ["registered address", italic],
    [" on file with the office.", regular],
  ]);
  // A gap, then a short bold line alone, then a gap: a heading.
  y -= PITCH * 2.2;
  runs(page, y, [["Late Payment", bold]]);
  y -= PITCH * 2.2;
  runs(page, y, [
    [
      "Interest is charged on any amount still unpaid after the date shown",
      regular,
    ],
  ]);
  y -= PITCH;
  runs(page, y, [
    ["on the invoice, at the rate agreed in the contract.", regular],
  ]);
  return doc.save({ useObjectStreams: false });
}

describe("PDF to Markdown writes the bold and italic a PDF's fonts carry", () => {
  it("bold and oblique runs inside a paragraph become **bold** and *italic*", async () => {
    const { markdown } = await pdfToMarkdown(
      await emphasisPdf(true),
      { sourceName: "terms.pdf" },
      legacy,
    );
    expect(markdown).toContain(
      "The payment is due **within thirty days** of the invoice date",
    );
    expect(markdown).toContain("to the *registered address* on file");
  });

  it("a short bold line standing alone at body size becomes a heading", async () => {
    const { markdown } = await pdfToMarkdown(
      await emphasisPdf(true),
      { sourceName: "terms.pdf" },
      legacy,
    );
    expect(markdown).toMatch(/^## Late Payment$/m);
    expect(markdown).not.toContain("**Late Payment**");
  });

  it("NEGATIVE CONTROL: the same document in regular type only gets no markup", async () => {
    const { markdown } = await pdfToMarkdown(
      await emphasisPdf(false),
      { sourceName: "terms.pdf" },
      legacy,
    );
    expect(markdown).not.toContain("**");
    expect(markdown).not.toMatch(/(^|[^*])\*[^*\s]/);
    expect(markdown).not.toMatch(/^## Late Payment$/m);
    expect(markdown).toContain(
      "The payment is due within thirty days of the invoice date",
    );
    expect(markdown).toContain("Late Payment");
  });
});

describe("text.ts keeps font runs only when asked (additive for every other caller)", () => {
  const items = [
    {
      str: "Due ",
      fontName: "r",
      transform: [11, 0, 0, 11, 72, 700],
      width: 20,
      height: 11,
    },
    {
      str: "now",
      fontName: "b",
      transform: [11, 0, 0, 11, 92, 700],
      width: 18,
      height: 11,
      hasEOL: true,
    },
  ];
  it("default lines carry no runs; asked, the runs join to the line's text", async () => {
    const { linePageFromItems } = await import("./text");
    const plain = linePageFromItems(items, 1);
    expect(plain.lines.every((line) => !("runs" in line))).toBe(true);
    const withRuns = linePageFromItems(items, 1, { runs: true });
    expect(withRuns.lines.map((l) => l.text)).toEqual(
      plain.lines.map((l) => l.text),
    );
    const first = withRuns.lines[0]!;
    expect(first.runs!.map((r) => r.text).join("")).toBe(first.text);
    expect(first.runs!.map((r) => r.fontName)).toEqual(["r", "b"]);
  });
});
