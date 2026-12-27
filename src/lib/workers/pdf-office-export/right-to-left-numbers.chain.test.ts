// @vitest-environment node
// @native-canvas
/**
 * Numbers at the ends of a line, in the three Office files (2026-12-28), from
 * recorded pages: every one is told to stand as its page has it. That Word,
 * Excel and PowerPoint then draw it so was measured in their printed PDFs.
 */
import { PDFDocument } from "pdf-lib";
import { describe, expect, it } from "vitest";
import { parseBboxFlow } from "@/lib/workers/pdf-text/parse";
import { sheetLines, turnedPages } from "@/lib/workers/pdf-text/reading-tables";
import { readMarkedCell } from "@/lib/workers/pdf-text/sheet-marks";
import { SheetStyles, worksheetXml } from "@/lib/workers/ooxml/sheet-cells";
import { recordedWord } from "@/tests/flow-recordings";
import { rightToLeftPage } from "@/tests/right-to-left-pages";
import { scanPdfPages } from "./page-scan";
import { docxRightToLeftProbePdf } from "./right-to-left-probe";

const PRODUCER = /<meta name="Producer"[^>]*>\n/;

/** Each paragraph's runs: its text, "‹…›" round one that runs from the right. */
async function wordLines(xhtml: string): Promise<string[]> {
  const { xml } = await recordedWord(xhtml);
  return xml
    .split("<w:p>")
    .slice(1)
    .map((p) =>
      p
        .split("<w:r>")
        .slice(1)
        .map((run) => {
          const text = [...run.matchAll(/<w:t[^>]*>([^<]*)</g)]
            .map((m) => m[1])
            .join("");
          return /<w:rtl\/>/.test(run) ? `‹${text}›` : text;
        })
        .join(""),
    );
}

function sheetTexts(xhtml: string): string[] {
  const texts: string[] = [];
  const steps = turnedPages(parseBboxFlow(xhtml));
  let step = steps.next();
  while (!step.done) step = steps.next();
  for (const { page } of step.value.values())
    for (const line of sheetLines(page))
      texts.push(line.map((run) => run.text).join(" | "));
  return texts;
}

describe("a number at the start of a line, in Word", () => {
  it("goes from the left as Chrome drew it, and turned as Word did", async () => {
    const chrome = await wordLines(
      rightToLeftPage("chrome-arabic-numbers").xhtml,
    );
    expect(chrome).toContain("2027-01-15‹ تاريخ التوقيع على العقد›");
    const word = await wordLines(rightToLeftPage("word-arabic-numbers").xhtml);
    expect(word).toContain("2027‹-›01‹-›15‹ تاريخ التوقيع على العقد›");
  });

  it("is told by the file's Producer alone", async () => {
    const { xhtml } = rightToLeftPage("chrome-arabic-numbers");
    expect(xhtml).toMatch(PRODUCER);
    // CONTROL: the same page without it is read as one from Word.
    const nameless = await wordLines(xhtml.replace(PRODUCER, ""));
    expect(nameless).toContain("15‹-›01‹-›2027‹ تاريخ التوقيع على العقد›");
  });

  it("has a sign that the page turns in a run of its own", async () => {
    expect(
      await wordLines(rightToLeftPage("chrome-arabic-numbers").xhtml),
    ).toContain("‹الرصيد في الحساب ›‹-›500");
  });
});

describe("a number at the start of a line, in Excel", () => {
  const texts = sheetTexts(rightToLeftPage("chrome-arabic-numbers").xhtml);

  it("is in a cell that starts at the right", () => {
    expect(texts).toContain("\u20672027-01-15 تاريخ التوقيع على العقد");
    const cell = readMarkedCell("\u20672027-01-15 تاريخ");
    const styles = new SheetStyles();
    const xml = worksheetXml([[cell, "Total"]], styles, {});
    expect(xml).toContain('<c r="A1" s="1" t="inlineStr">');
    expect(xml).toContain('<c r="B1" t="inlineStr">');
    expect(xml).not.toContain("\u2067");
    expect(styles.xml()).toContain(
      '<xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0" applyAlignment="1"><alignment readingOrder="2"/></xf>',
    );
  });

  it("keeps a number a number, its sign at the page's side", () => {
    const styles = new SheetStyles();
    const xml = worksheetXml([[readMarkedCell("\u2067-500")]], styles, {});
    expect(xml).toContain('<c r="A1" s="1"><v>-500</v></c>');
    expect(styles.xml()).toContain('readingOrder="2"');
  });
});

describe("a number at the start of a line, on a slide", () => {
  const linesOf = async (producer: string) => {
    const doc = await PDFDocument.load(
      await docxRightToLeftProbePdf({
        sentence: "2027-01-15 تاريخ العقد",
        rows: [
          ["الوصف", "المبلغ"],
          ["كرسي", "980.00"],
        ],
      }),
      { updateMetadata: false },
    );
    doc.setProducer(producer);
    const { pages } = await scanPdfPages(await doc.save());
    return pages[0]!.items.flatMap((item) =>
      item.kind === "text" ? [item.runs.map((r) => r.text).join("")] : [],
    );
  };

  it("is read by the PDF's Producer", async () => {
    expect(await linesOf("Skia/PDF m149")).toContain("2027-01-15 تاريخ العقد");
    expect(await linesOf("Microsoft® Word 2021")).toContain(
      "15-01-2027 تاريخ العقد",
    );
  }, 30_000);
});
