// @vitest-environment node
// @native-canvas
/**
 * A page in Arabic, Hebrew, Persian or Urdu from the PDF to the slide
 * (2026-12-27): the reader, the deck and the file. What is on a line, and in
 * which order, is `right-to-left-lines.test.ts`.
 */
import JSZip from "jszip";
import { describe, expect, it } from "vitest";
import { pageOf, says } from "@/tests/named-letters-page";
import { deckFromScan } from "./deck-from-scan";
import {
  type ScannedItem,
  type ScannedTextLine,
  scanPdfPages,
} from "./page-scan";
import { pptxPackage } from "./pptx-package";
import {
  DOCX_RIGHT_TO_LEFT_PROBE as PROBE,
  docxRightToLeftProbePdf,
} from "./right-to-left-probe";

const EMU = 12_700;
const textOf = (line: ScannedTextLine) => line.runs.map((r) => r.text).join("");
const itemsOf = async (pdf: Uint8Array): Promise<ScannedItem[]> =>
  (await scanPdfPages(pdf)).pages[0]!.items;
const linesOf = async (pdf: Uint8Array) =>
  (await itemsOf(pdf)).filter((i): i is ScannedTextLine => i.kind === "text");

/** The text boxes of the first slide: words, right edge and the paragraph. */
async function boxesOf(pdf: Uint8Array) {
  const file = await pptxPackage(deckFromScan(await scanPdfPages(pdf)));
  const zip = await JSZip.loadAsync(file);
  const xml = await zip.file("ppt/slides/slide1.xml")!.async("string");
  return [...xml.matchAll(/<p:sp>.*?<\/p:sp>/gs)]
    .map(([sp]) => ({
      text: [...sp.matchAll(/<a:t>([^<]*)/g)].map((m) => m[1]).join(""),
      right:
        (Number(/<a:off x="(-?\d+)"/.exec(sp)![1]) +
          Number(/<a:ext cx="(\d+)"/.exec(sp)![1])) /
        EMU,
      side: /<a:pPr[^>]*>/.exec(sp)?.[0],
      languages: [...sp.matchAll(/<a:rPr lang="([^"]*)"/g)].map((m) => m[1]),
      xml: sp,
    }))
    .filter((box) => box.text !== "");
}

/** Hebrew and Arabic names for some letters of `pageOf`'s Helvetica. */
const LETTERS = {
  a: "ש",
  b: "ל",
  c: "ו",
  d: "ם",
  e: "ع",
  f: "ي",
};

describe("a page as a browser paints it", () => {
  it("is on the slide as it was typed, each line held at its right edge", async () => {
    const boxes = await boxesOf(await docxRightToLeftProbePdf());
    expect(boxes.map((b) => b.text)).toEqual([
      PROBE.sentence,
      ...PROBE.rows.flat(),
    ]);
    const [sentence, ...cells] = boxes;
    expect(sentence!.right).toBeCloseTo(540, 0);
    expect(sentence!.side).toBe('<a:pPr algn="r" rtl="1"/>');
    // The date and the code are drawn from the left, the words are not.
    expect(sentence!.languages).toEqual([
      "ar-SA",
      "en-US",
      "ar-SA",
      "en-US",
      "ar-SA",
    ]);
    // CONTROL: a number alone in its cell is what it was.
    const number = cells.find((c) => c.text === "980.00")!;
    expect([number.side, number.languages]).toEqual([undefined, ["en-US"]]);
  });

  it("has no word of direction or language when nothing runs from the right", async () => {
    const boxes = await boxesOf(
      await pageOf("BT /F 20 Tf 20 50 Td (Total) Tj ET", undefined, { l: "l" }),
    );
    expect(boxes.map((b) => b.text)).toEqual(["Total"]);
    expect(boxes[0]!.xml).not.toMatch(/algn=|rtl="1"/);
    expect(boxes[0]!.languages).toEqual(["en-US"]);
  });
});

describe("the words over a scan", () => {
  /** As Tesseract has a word: mirrored, from its right end, as it is read. */
  const word = (mode: number, end = 200) =>
    `BT ${mode} Tr /F 20 Tf -1 0 0 1 ${end} 50 Tm (abcd) Tj ET`;

  it("stand upright at their place, in the order they are read", async () => {
    const [line] = await linesOf(await pageOf(word(3), undefined, LETTERS));
    expect(textOf(line!)).toBe("שלום");
    expect([line!.rotation, line!.fromRight]).toEqual([0, true]);
    expect(line!.runs[0]!.invisible).toBe(true);
    expect(line!.x + line!.width).toBeCloseTo(200, 0);
  });

  it("two of them are one line", async () => {
    const [box] = await boxesOf(
      await pageOf(word(3) + "\n" + word(3, 145), undefined, LETTERS),
    );
    expect(box!.text).toBe("שלום שלום");
  });

  it("CONTROL: ones that are seen are a mirror's image, and stay one", async () => {
    const [line] = await linesOf(await pageOf(word(0), undefined, LETTERS));
    expect(line!.rotation).toBe(180);
  });

  it("CONTROL: an English page's are not touched", async () => {
    const [line] = await linesOf(await pageOf(word(3), undefined));
    expect([textOf(line!), line!.rotation]).toEqual(["abcd", 180]);
  });
});

describe("the words over a scan, laid from left to right as they are read", () => {
  const MORE = { ...LETTERS, "1": "1", "2": "2" };
  /** Each word at its place, with its first letter at the left end. */
  const page = (mode: number, ...words: [string, number][]) =>
    pageOf(
      words
        .map(([w, x]) => `BT ${mode} Tr /F 20 Tf ${x} 50 Td (${w}) Tj ET`)
        .join("\n"),
      undefined,
      MORE,
    );
  const texts = async (pdf: Uint8Array) => (await linesOf(pdf)).map(textOf);

  it("run to the left, in the room they take", async () => {
    const pdf = await page(3, ["abcd", 150], ["abcd", 100]);
    const [line, ...more] = await linesOf(pdf);
    expect([textOf(line!), more]).toEqual(["שלום שלום", []]);
    expect(line!.x).toBeCloseTo(100, 0);
  });

  it("each by itself, where the left one is laid first", async () => {
    const pdf = await page(3, ["bcd", 100], ["abcd", 150]);
    expect(await texts(pdf)).toEqual(["שלום לום"]);
  });

  it("but for the number in one", async () => {
    const pdf = await page(3, ["abcd", 150], ["c12", 110], ["abcd", 58]);
    expect(await texts(pdf)).toEqual(["שלום ו12 שלום"]);
  });

  it("CONTROL: ones laid as they are seen stay, and so do words that are seen", async () => {
    expect(await texts(await page(3, ["dcba", 150], ["dcba", 100]))).toEqual([
      "שלום שלום",
    ]);
    expect(await texts(await page(0, ["abcd", 150], ["abcd", 100]))).toEqual([
      "םולש םולש",
    ]);
    // One word shows too little.
    expect(await texts(await page(3, ["abcd", 150]))).toEqual(["םולש"]);
  });
});

describe("the words over a page that came as one picture", () => {
  it("stand in reading order too, and are not seen", async () => {
    // Each word is painted before the dashed border of its cell.
    const cells = Array.from({ length: 60 }, (_, i) => {
      const [x, y] = [10 + (i % 7) * 40, 5 + Math.floor(i / 7) * 10];
      return `BT /F 7 Tf 1 0 0 1 ${x + 4} ${y + 2} Tm (dcba) Tj ET 0 0 0 RG [3 2] 0 d ${x} ${y} 40 10 re S`;
    });
    const items = await itemsOf(
      await pageOf(cells.join("\n"), undefined, LETTERS),
    );
    const lines = items.filter((i): i is ScannedTextLine => i.kind === "text");
    expect(items.length - lines.length).toBe(1);
    expect(lines).toHaveLength(60);
    for (const line of lines) {
      expect(textOf(line)).toBe("שלום");
      expect(line.fromRight).toBe(true);
      expect(line.runs.every((r) => r.invisible)).toBe(true);
    }
  });
});

describe("a letter the file names beside its shape", () => {
  it("is written as it is named: Chrome gives a glyph another script's letter", async () => {
    // The font says it is an Arabic yeh, the text that it is a Persian one.
    const [line] = await linesOf(
      await pageOf(
        `BT /F 20 Tf 20 50 Td ${says("ی")} (f) Tj EMC (e) Tj ET`,
        undefined,
        LETTERS,
      ),
    );
    expect(textOf(line!)).toBe("عی");
    const [plain] = await linesOf(
      await pageOf("BT /F 20 Tf 20 50 Td (fe) Tj ET", undefined, LETTERS),
    );
    expect(textOf(plain!)).toBe("عي");
  });

  it("is found in the name of its word where the shapes have none", async () => {
    // Chrome draws a sheen as two shapes, which the font has no letter for.
    const word = async (name: string) => {
      const inside = `${says(name)} (fxxe) Tj EMC`;
      const page = `BT /F 20 Tf 20 50 Td ${inside} ET`;
      const [line] = await linesOf(await pageOf(page, undefined, LETTERS));
      return textOf(line!);
    };
    expect(await word("عشي")).toBe("عشي");
    // CONTROL: the letters beside it are not the word's.
    expect(await word("لشي")).toBe("عي");
    expect(await word("عشل")).toBe("عي");
    expect(await word("عي")).toBe("عي");
  });

  it("not where the name is of more than one shape with room", async () => {
    const [line] = await linesOf(
      await pageOf(
        `BT /F 20 Tf 20 50 Td ${says("عی")} (fe) Tj EMC ET`,
        undefined,
        LETTERS,
      ),
    );
    expect(textOf(line!)).toBe("عي");
  });
});

describe("what is drawn between two pieces of a line", () => {
  /** The right word, a box behind the left one, and the left word. */
  const page = (box: string) =>
    pageOf(
      `BT /F 20 Tf 100 50 Td (dcba) Tj ET\n1 0 0 rg ${box} re f 0 g\nBT /F 20 Tf 50 50 Td (dcba) Tj ET`,
      undefined,
      LETTERS,
    );
  const kinds = async (box: string) =>
    (await itemsOf(await page(box))).map((i) => i.kind);

  it("is under the word that is painted on it", async () => {
    const [first, ...rest] = await kinds("48 45 48 20");
    expect(first).not.toBe("text");
    expect(rest).toEqual(["text"]);
  });

  it("CONTROL: over the word painted before it, it stays there", async () => {
    expect((await kinds("98 45 48 20"))[0]).toBe("text");
  });
});

describe("PDF to Word", () => {
  it("has the page as it is drawn: poppler's words are put in order there", async () => {
    const { pages } = await scanPdfPages(
      await pageOf("BT /F 20 Tf 20 50 Td (dcba) Tj ET", undefined, LETTERS),
      { picturesOnly: true },
    );
    const [line] = pages[0]!.items.filter((i) => i.kind === "text");
    expect(textOf(line as ScannedTextLine)).toBe("םולש");
    expect(line).not.toHaveProperty("fromRight");
  });
});
