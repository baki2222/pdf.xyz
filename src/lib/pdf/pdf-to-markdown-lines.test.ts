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

  it("keeps the entries of a list over a narrow box", async () => {
    // "Copy of the bill" fills the box's width, and not the page's.
    const list = ["passport", "copy of the last bill", "strong shoes"];
    const note = "The new road opens in April. The lamps come in three weeks.";
    const blocks = await markdownOf((font) => [
      [
        { lines: wrap(font, PROSE, 440), y: 780 },
        { lines: list, x: 100, y: 700 },
        { lines: wrap(font, note, 115), x: 86, y: 630 },
      ],
    ]);
    expect(blocks).toEqual([PROSE, ...list, note]);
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

  it("in a paragraph right under a wider one", async () => {
    // One pitch down: beside a picture, or two boxes with no space between.
    const under =
      "On Friday the ferry leaves earlier. The office opens at eight and closes at five. We counted all of them in June and July.";
    const blocks = await markdownOf((font) => {
      const lines = wrap(font, PROSE, 300);
      return [
        [
          { lines: wrap(font, PROSE, 440), y: 780 },
          { lines, y: 700 },
          { lines: wrap(font, under, 245), y: 700 - lines.length * PITCH },
        ],
      ];
    });
    expect(blocks).toEqual([PROSE, PROSE, under]);
  });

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

  /**
   * A German line starts with a capital wherever a noun falls on it, so how it
   * starts is no sign (attack of 2026-12-28, 4 of 700 made pages). A sentence
   * that ends inside a line is one, and so is one that ends in the last line.
   */
  it.each([
    [
      "Die Kosten für Strom und Heizung sind im letzten",
      "Winter deutlich gestiegen. Bitte bringen Sie Ihren",
      "Ausweis und eine Kopie der Rechnung mit.",
    ],
    ["Kinder unter zwei Jahren zahlen keinen", "Eintritt."],
    // Narrow enough to pass for a list of short entries.
    [
      "Der neue Spielplatz",
      "hinter der Schule wird",
      "im April frei. Die",
      "Lieferung von Lampen",
      "und Betten dauert",
      "etwa drei Wochen.",
    ],
  ])("in German, where nouns start a line: %s", async (...lines) => {
    const blocks = await markdownOf((font) => [
      [
        { lines: wrap(font, PROSE, 440), y: 780 },
        { lines, y: 640 },
      ],
    ]);
    expect(blocks).toEqual([PROSE, lines.join(" ")]);
  });

  /** A margin note under wide text: 13 of 250 made ones came out in pieces. */
  it.each([
    [
      "The lake district is",
      "best seen in autumn.",
      "The report from",
      "London arrived late",
      "and nobody had time",
      "to read it.",
    ],
    ["A small fee applies", "to changes made", "after this day in", "May."],
    ["Cost per person of the", "ferry and of the bus", "in the first year"],
  ])("in a narrow note: %s", async (...lines) => {
    const blocks = await markdownOf((font) => [
      [
        { lines: wrap(font, PROSE, 440), y: 780 },
        { lines, y: 640 },
      ],
    ]);
    expect(blocks).toEqual([PROSE, lines.join(" ")]);
  });

  it("and the lines of a verse with one full stop, at its end", async () => {
    const verse = [
      "My father stands beside the wheel",
      "And looks across the grey,",
      "He has a hat of oily felt",
      "And nothing much to say.",
    ];
    // Nothing shows a column wider than the longest line, so that one runs on.
    expect(await markdownOf(() => [[{ lines: verse, y: 780 }]])).toEqual([
      `${verse[0]} ${verse[1]}`,
      ...verse.slice(2),
    ]);
  });

  it('a short line that ends in a word like "the" goes on', async () => {
    const lines = [
      "Visit the",
      "Museum of the",
      "Harbour and stay for the day",
    ];
    const blocks = await markdownOf((font) => [
      [
        { lines: wrap(font, PROSE, 440), y: 780 },
        { lines, y: 640 },
      ],
    ]);
    expect(blocks).toEqual([PROSE, lines.join(" ")]);
  });

  it("but entries with a full stop each, or none, stay apart", async () => {
    const stops = ["Bring a rain coat.", "Wear strong shoes.", "Be on time."];
    const people = ["Prof. Anna Berg from Hull", "Mrs. Ruth Miller from Leeds"];
    const blocks = await markdownOf((font) => [
      [
        { lines: wrap(font, PROSE, 440), y: 780 },
        { lines: stops, y: 640 },
        { lines: people, y: 560 },
      ],
    ]);
    expect(blocks).toEqual([PROSE, ...stops, ...people]);
  });

  /** The line under them is longer: there was room for its first word. */
  it.each([
    [
      "Dear Ms Berg,",
      "Thank you for your letter of 3 March. The ferry leaves at noon.",
    ],
    ["Total due: 35,100.00", "Pay within 14 days to the bank named above."],
    ["Order no", "Name", "Refund to", "Cut here and send the slip to us."],
    ["a rain coat", "strong shoes", "sun cream", "Please pack them on Sunday."],
    // The lines of a form to fill in by hand, and a date with its full stop.
    [`Address: ${"_".repeat(40)}`, `Name: ${"_".repeat(34)}`, "I will come."],
    ["Standing order, rent of the hall", "Value 02.01."],
  ])("nor does a sentence under short lines take them in: %s", async (...l) => {
    const blocks = await markdownOf((font) => [
      [
        { lines: wrap(font, PROSE, 440), y: 780 },
        { lines: l, y: 640 },
      ],
    ]);
    expect(blocks).toEqual([PROSE, ...l]);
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

  /**
   * Lines Chrome printed, with the right edge it gave them (attack of
   * 2026-12-28). `|` is where a line was ended by hand, `/` where it wrapped.
   */
  it.each([
    // A sentence ends inside a line, and the names under it have capitals.
    "Der neue Platz hinter der Schule wird im April frei. Frau 365 / Berg hat den Weg zu dem Lager im Keller. Kinder unter zehn 379 / Jahren zahlen keinen Eintritt. Bitte bringen Sie Ihren Ausweis und eine 389 / Kopie der Rechnung mit. 169",
    // Entries of a list, though some letter stands before a full stop.
    "Prof. Anna Berg from the school in Hull 230 | Mrs. Ruth Miller from Leeds 210 | Mr. Tom Reed from Port Ellen 220",
    // Four lines with capitals, and one full stop.
    "Name of the parent or guardian 220 | Address of the school in Hull 215 | Telephone number at the office 222 | Reason for the visit in June. 212",
    // Its short words go down the page, the sentence ends in the middle.
    "Children under 115 / twelve do not pay. 131 / Mrs Patel keeps 119",
    // One sentence a line: the first has none that ends inside it.
    "The harbour office opens at eight and closes 300 / at five. 100",
    "I have never seen so many birds. The office opens at eight on Monday. 473 | A small fee applies to changes made after May. 298",
    "The road to the mill is closed in the month of May, 300 | If it rains, the show will move to the hall. 302",
    // Room on the line for "Your", as the line under it shows.
    "Total due for the year: 1,250.00 (net) 221 | Your answer helps us. Send it with the letter about the contract. 482",
    // A narrow note whose third line has no room for its next word.
    "The old mill 138 / near the big 137 / bridge will open 155 / tomorrow at nine. 145",
  ])("ends the lines where they were ended: %s", (printed) => {
    const parts = printed.split(/ ([|/]) /);
    const lines = parts
      .filter((_, i) => i % 2 === 0)
      .map((part, i) => {
        const [, text, right] = /^(.*) (\d+)$/.exec(part)!;
        return line(text!, i, Number(right));
      });
    const right = printed.startsWith("The old mill") ? 205 : 520;
    const want = parts
      .filter((_, i) => i % 2 === 1)
      .map((mark) => mark === "|");
    // Over them, and apart from them, the page has a wider text.
    const wide = { ...line("The rules of the club for this year", -3), right };
    expect(endedByHand([wide, ...lines], (i) => i > 1)).toEqual([
      false,
      false,
      ...want,
    ]);
  });

  it("holds two lines to the text beside them, not to the wider text above", () => {
    // Text over the whole page, and two columns under it: this is the first.
    const lines = [
      line(
        "Some words about the club that go over the page from one side",
        0,
        500,
      ),
      line("to the other and stop here.", 1, 240),
      line("The Lake Hall has a new roof made by a firm from Hull.", 3, 329),
      line("It is open to all of you who want to come and look at it.", 4, 329),
      line(
        "Bring a cup and a plate to the lunch in the hall on Monday",
        6,
        340,
      ),
      line("and a chair if you have one.", 7, 180),
    ];
    const isNext = (i: number) => i === 1 || i === 3 || i === 5;
    expect(endedByHand(lines, isNext)[3]).toBe(false);
    // The control: without the text under them, only the wide one says.
    expect(endedByHand(lines.slice(0, 4), isNext)[3]).toBe(true);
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
