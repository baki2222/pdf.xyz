// @native-canvas
import { readFileSync } from "node:fs";
import { join } from "node:path";
import * as lib from "pdf-lib";
import { describe, expect, it } from "vitest";
import { loadNodePdfjs } from "@/lib/workers/pdf-office-export/pdfjs-node";
import { encryptPdf } from "@/tests/encrypted-pdf";
import { chromeFont, ownUnitPdf, type OwnFont } from "@/tests/own-unit-pdfs";
import { ownFacts } from "./own-unit-facts";
import { ownStyles } from "./own-unit-styles";
import { PdfPartMissingError } from "./part-missing";
import { fontStylesOfPage, pdfToMarkdown } from "./pdf-to-markdown-read";

/**
 * PDF to Markdown, HTML and EPUB keep the bold and italic of a font with units
 * of its own: one reader feeds the three. Its name says nothing; until
 * 2026-12-27 its words came out plain.
 */
const markdownOf = async (bytes: Uint8Array) =>
  (
    await pdfToMarkdown(
      bytes,
      {},
      loadNodePdfjs as unknown as Parameters<typeof pdfToMarkdown>[2],
    )
  ).markdown;

const plain = chromeFont({ says: { name: "BAAAAA+Sample", weight: 400 } });
const bremen = { name: "AAAAAA+Sample", weight: 400 };

/** A plain line, with one word of `font` in the middle of it. */
const lineWith = (more: Partial<OwnFont>) =>
  ownUnitPdf([
    { text: "Hamburg and", font: plain, size: 12, x: 60, y: 700 },
    {
      text: "Bremen",
      font: chromeFont({ says: bremen, ...more }),
      size: 12,
      x: 130,
      y: 700,
    },
    { text: "are open today", font: plain, size: 12, x: 180, y: 700 },
  ]);

const inLine = async (more: Partial<OwnFont>) =>
  markdownOf(await lineWith(more));

describe("bold and italic of a font with units of its own", () => {
  it("control: a second plain font is plain", async () => {
    const text = await inLine({});
    expect(text).toContain("Bremen");
    expect(text).not.toContain("*");
  });

  it("made bold by going round the outlines", async () => {
    expect(await inLine({ wentRound: true })).toContain("**Bremen**");
  });

  it("leaning outlines", async () => {
    expect(await inLine({ lean: 0.3 })).toContain(" *Bremen* ");
  });

  it("a weight or an angle only the descriptor has", async () => {
    expect(await inLine({ says: { ...bremen, weight: 700 } })).toContain(
      "**Bremen**",
    );
    expect(await inLine({ says: { ...bremen, angle: -12 } })).toContain(
      " *Bremen* ",
    );
  });

  it("a restricted file is read all the same, by its shapes", async () => {
    const locked = async (more: Partial<OwnFont>) =>
      markdownOf(
        await encryptPdf(await lineWith(more), {
          userPassword: "",
          ownerPassword: "owner",
        }),
      );
    expect(await locked({ wentRound: true })).toContain("**Bremen**");
    const said = await locked({ says: { ...bremen, weight: 700 } });
    expect(said).toContain("Hamburg and Bremen are open today");
  });

  it("a part that did not load is said, not taken for a plain font", async () => {
    const font = { name: "AAAAAA+Sample", isType3Font: true };
    const page = {
      getOperatorList: async () => ({ fnArray: [], argsArray: [] }),
      commonObjs: { has: () => true, get: () => font },
    };
    const items = ["f1", "f2"].map((fontName) => ({ str: "a", fontName }));
    const read = (err: Error) =>
      fontStylesOfPage(page, items, () => Promise.reject(err));
    await expect(read(new PdfPartMissingError())).rejects.toThrow(
      PdfPartMissingError,
    );
    expect(await read(new Error("odd glyph"))).toEqual({});
  });

  it("the bold words of a page Chrome printed", async () => {
    const text = await markdownOf(
      new Uint8Array(
        readFileSync(
          join(
            process.cwd(),
            "src/tests/fixtures/paragraphs/chrome-report.pdf",
          ),
        ),
      ),
    );
    expect(text).toContain("apart from **one rafter near the chimney**,");
    expect(text.match(/\*\*/g)).toHaveLength(2);
  });
});

describe("a page of many such fonts", () => {
  it("is gone through once, not once for each font", async () => {
    let read = 0;
    const page = (length: number) => ({
      fnArray: { length },
      get argsArray() {
        read++;
        return [];
      },
    });
    const ask = ownStyles(
      new Uint8Array(),
      async () => ({ OPS: { save: 1 } }),
      async () => [lib],
    );
    const font = () => ({ name: "Type3", isType3Font: true });
    const first = page(1);
    for (let i = 0; i < 20; i++)
      expect(await ask(font(), first)).toEqual({ bold: false, italic: false });
    expect(read).toBe(1);
    await ask(font(), page(1));
    expect(read).toBe(2);
  });
});

describe("what the file says of a font", () => {
  const fonts = (weights: number[]) =>
    weights.map((weight) =>
      chromeFont({ says: { name: "AAAAAA+Sample", family: "Sample", weight } }),
    );
  const glyphs = { g48: {}, g61: {} } as never;
  const factsFor = async (weights: number[]) => {
    const bytes = await ownUnitPdf(
      fonts(weights).map((font, i) => ({
        text: "Ha",
        font,
        size: 12,
        x: 60,
        y: 700 - 50 * i,
      })),
    );
    return ownFacts(
      lib,
      await lib.PDFDocument.load(bytes),
    )({
      name: "AAAAAA+Sample",
      isType3Font: true,
      charProcOperatorList: glyphs,
    } as never);
  };

  it("is found by its name and its glyphs", async () => {
    expect(await factsFor([700])).toMatchObject({
      family: "Sample",
      bold: true,
    });
  });

  it("two such fonts that disagree say only what they agree on", async () => {
    const facts = await factsFor([700, 400]);
    expect(facts.family).toBe("Sample");
    expect(facts.bold).toBeFalsy();
  });

  it("a file that could not be read says nothing", () => {
    expect(ownFacts(lib, null)({ name: "AAAAAA+Sample" } as never)).toEqual({});
  });
});
