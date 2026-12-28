// @native-canvas
import { PDFDocument, StandardFonts, type PDFFont } from "pdf-lib";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";
import { describe, expect, it } from "vitest";
import { extractedTextToMarkdown } from "./pdf-to-markdown";
import { endedByHand, endsInLeaders } from "./pdf-to-markdown-lines";
import {
  assembleExtraction,
  linePageFromItems,
  type TextItemLike,
} from "./text";
import { PDFJS_DOCUMENT_DEFAULTS } from "./wasm-assets";

/**
 * Lines ended by hand (sweep of 2026-12-28, reading-2), through the whole
 * chain: pdf-lib draws the page, pdfjs reads it, the converter gets what
 * `extractPdfLines` would hand it. Every wrapped text here is wrapped by its
 * measured width, so nothing says where the column ends but the lines.
 */

const SIZE = 11;
const PITCH = 14;

interface Text {
  lines: string[];
  x?: number;
  y: number;
  size?: number;
  centred?: boolean;
}

/** `text` wrapped to `width(line)`, as a word processor would. */
function wrap(
  font: PDFFont,
  text: string,
  width: number | ((line: number) => number),
): string[] {
  const lines: string[] = [];
  for (const word of text.split(" ")) {
    const most = typeof width === "number" ? width : width(lines.length - 1);
    const longer = `${lines.at(-1)} ${word}`;
    if (lines.length > 0 && font.widthOfTextAtSize(longer, SIZE) <= most)
      lines[lines.length - 1] = longer;
    else lines.push(word);
  }
  return lines;
}

async function markdownOf(
  draw: (font: PDFFont) => Text[][],
): Promise<string[]> {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  for (const texts of draw(font)) {
    const page = doc.addPage([595, 842]);
    for (const { lines, x = 72, y, size = SIZE, centred } of texts)
      lines.forEach((line, i) => {
        const width = font.widthOfTextAtSize(line, size);
        page.drawText(line, {
          x: centred ? (595 - width) / 2 : x,
          y: y - i * PITCH,
          size,
          font,
        });
      });
  }
  const pdfjs = await import("pdfjs-dist/legacy/build/pdf.mjs");
  const require = createRequire(join(process.cwd(), "package.json"));
  const dir = dirname(require.resolve("pdfjs-dist/package.json"));
  const task = pdfjs.getDocument({
    data: await doc.save(),
    ...PDFJS_DOCUMENT_DEFAULTS,
    useWorkerFetch: false,
    disableFontFace: true,
    standardFontDataUrl: `${pathToFileURL(join(dir, "standard_fonts")).href}/`,
  });
  try {
    const read = await task.promise;
    const pages = [];
    for (let n = 1; n <= read.numPages; n += 1) {
      const content = await (
        await read.getPage(n)
      ).getTextContent({ includeMarkedContent: false });
      pages.push(linePageFromItems(content.items as TextItemLike[], n));
    }
    const { markdown } = extractedTextToMarkdown(
      assembleExtraction(read.numPages, pages),
      { sourceName: "x.pdf" },
    );
    return markdown
      .split("\n\n")
      .map((block) => block.trim())
      .filter((block) => block !== "" && !/^#+ (?:x|Page \d+)$/.test(block));
  } finally {
    await task.destroy();
  }
}

const PROSE =
  "The camp opens on Monday morning and every child should be at the gate before nine, because the bus to the lake leaves on time and will not wait for anybody who is late. The way back is slower, so please do not expect us before six in the evening.";

describe("lines that were ended by hand", () => {
  it("keeps the entries of a list whose bullets are drawn", async () => {
    const list = ["a rain coat", "strong shoes", "a water bottle", "sun cream"];
    const blocks = await markdownOf((font) => [
      [
        { lines: wrap(font, PROSE, 440), y: 780 },
        { lines: list, x: 90, y: 700 },
      ],
    ]);
    expect(blocks).toEqual([PROSE, ...list]);
  });

  it("keeps the entries of a list that stands right under its paragraph", async () => {
    const list = ["a rain coat", "strong shoes", "sun cream"];
    const blocks = await markdownOf((font) => {
      const lines = wrap(font, PROSE, 440);
      return [
        [
          { lines, y: 780 },
          { lines: list, y: 780 - lines.length * PITCH },
          { lines, y: 600 },
        ],
      ];
    });
    expect(blocks).toEqual([PROSE, ...list, PROSE]);
  });

  it("keeps a signature and an address line by line", async () => {
    const end = ["Yours sincerely,", "Ruth Miller", "Head of the camp"];
    const address = ["Lake House", "12 Shore Road", "Port Ellen"];
    const blocks = await markdownOf((font) => [
      [
        { lines: address, y: 790 },
        { lines: wrap(font, PROSE, 440), y: 700 },
        { lines: end, y: 600 },
      ],
    ]);
    expect(blocks).toEqual([...address, PROSE, ...end]);
  });

  it("keeps the lines of a verse, which start in lower case", async () => {
    const verse = [
      "I walked along the road at dawn,",
      "the fields were white with snow,",
      "a crow flew up,",
      "and then was gone to places far away.",
    ];
    expect(await markdownOf(() => [[{ lines: verse, y: 780 }]])).toEqual(verse);
  });

  it("keeps the entries of a contents page with dot leaders", async () => {
    const toc = [
      `Introduction ${". ".repeat(60)}3`,
      `the railway ${". ".repeat(61)}11`,
      `After the war${".".repeat(110)}xiv`,
    ];
    const blocks = await markdownOf(() => [[{ lines: toc, y: 780 }]]);
    expect(blocks).toHaveLength(3);
    expect(blocks.map((block) => block.slice(0, 11))).toEqual(
      toc.map((line) => line.slice(0, 11)),
    );
  });

  it("reads the column of a page of chapter names from the other pages", async () => {
    const chapters = Array.from({ length: 6 }, (_, i) => `Chapter ${i + 1}`);
    const blocks = await markdownOf((font) => [
      [{ lines: chapters, y: 780 }],
      [{ lines: wrap(font, PROSE, 440), y: 780 }],
    ]);
    expect(blocks).toEqual([...chapters, PROSE]);
  });
});

describe("lines that wrapped stay one paragraph", () => {
  const joins = async (draw: (font: PDFFont) => Text[], want: string[]) => {
    let most = 0;
    const blocks = await markdownOf((font) => {
      const texts = draw(font);
      most = Math.max(...texts.map(({ lines }) => lines.length));
      return [texts];
    });
    // The control: there were lines to put together.
    expect(most).toBeGreaterThan(2);
    expect(blocks).toEqual(want);
  };

  it.each([440, 300, 200, 130])("in a column %i points wide", (width) =>
    joins((font) => [{ lines: wrap(font, PROSE, width), y: 780 }], [PROSE]),
  );

  it("in a narrow column under a wide text", () =>
    joins(
      (font) => [
        { lines: wrap(font, PROSE, 440), y: 780 },
        { lines: wrap(font, PROSE, 190), y: 640 },
      ],
      [PROSE, PROSE],
    ));

  it("beside a picture, and then under it", () =>
    joins(
      (font) => [
        { lines: wrap(font, PROSE, (line) => (line < 4 ? 210 : 440)), y: 780 },
      ],
      [PROSE],
    ));

  it("in centred text", () =>
    joins(
      (font) => [{ lines: wrap(font, PROSE, 300), y: 780, centred: true }],
      [PROSE],
    ));

  it("in capitals, narrower than the text over them", () =>
    joins(
      (font) => [
        { lines: wrap(font, PROSE, 440), y: 780 },
        { lines: wrap(font, PROSE.toUpperCase(), 330), y: 690 },
      ],
      [PROSE, PROSE.toUpperCase()],
    ));

  it("in the first of two columns under a wide text", () => {
    // Its second line starts with a name: only the column's edge can say.
    const short = "The prizes were handed out by Anna Berg from Port Ellen.";
    return joins(
      (font) => {
        const lines = wrap(font, short, 190);
        expect(lines[1]).toMatch(/^Berg /);
        return [
          { lines: wrap(font, PROSE, 440), y: 780 },
          { lines, y: 700 },
          { lines: wrap(font, PROSE, 190), y: 640 },
        ];
      },
      [PROSE, short, PROSE],
    );
  });

  it("when a short caption wraps once", async () => {
    const caption = "Figure 2. The old ferry leaving Port Ellen";
    const blocks = await markdownOf((font) => [
      [
        { lines: wrap(font, PROSE, 440), y: 780 },
        { lines: ["Figure 2. The old ferry", "leaving Port Ellen"], y: 600 },
      ],
    ]);
    expect(blocks).toEqual([PROSE, caption]);
  });
});

describe("endedByHand", () => {
  const line = (text: string, i: number, right?: number) => ({
    text,
    x: 72,
    y: 700 - i * PITCH,
    size: SIZE,
    right,
  });
  const names = ["Anna Berg", "Tom Reed", "Ruth Miller"];
  const next = () => true;
  const wideOver = { ...line("The people who were there that day:", -1, 260) };

  it("says nothing about lines whose width is not known", () => {
    const known = names.map((name, i) => line(name, i, 72 + name.length * 5));
    expect(endedByHand([wideOver, ...known], next)).toEqual([
      false,
      false,
      true,
      true,
    ]);
    const unknown = names.map((name, i) => line(name, i));
    expect(endedByHand([wideOver, ...unknown], next)).not.toContain(true);
  });

  it("lets lines run on when nothing says where their column ends", () => {
    const known = names.map((name, i) => line(name, i, 72 + name.length * 5));
    expect(endedByHand(known, next)).not.toContain(true);
    // The same three lines, once another page says it.
    expect(endedByHand(known, next, () => 500)).toEqual([false, true, true]);
  });

  it("takes the pieces of one printed line for one line", () => {
    const first = line("Anna Berg, 2", 0, 135);
    const raised = { ...line("nd", 0, 145), x: 137, y: 703 };
    const second = line("Tom Reed", 1, 115);
    const isNext = (i: number) => i !== 2;
    expect(endedByHand([wideOver, first, raised, second], isNext)).toEqual([
      false,
      false,
      false,
      true,
    ]);
  });
});

describe("endsInLeaders", () => {
  it.each([
    "One .... 3",
    "Two . . . . . 12",
    "Three\u2026\u2026\u2026\u2026 iv",
  ])("sees the dots of %j", (text) => expect(endsInLeaders(text)).toBe(true));
  it.each(["and so on... 3", "Version 1.2.3.4", "Wait ....", "page 12"])(
    "does not see any in %j",
    (text) => expect(endsInLeaders(text)).toBe(false),
  );
});
