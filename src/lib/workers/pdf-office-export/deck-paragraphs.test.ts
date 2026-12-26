// @vitest-environment node
// @native-canvas
/**
 * A paragraph is one text box that wraps where the PDF did; what is not one
 * keeps a box per line; web links and the document's title, author and subject
 * reach the deck (audit wave 2, pdf-to-powerpoint#5 and #8, 2026-12-23).
 *
 * Nearly every case goes through the engine and reads the .pptx a
 * person would download, with a reader that shares nothing with the writer
 * (`@/tests/pptx-deck-read`). Whether PowerPoint breaks the lines where these
 * tests say it will was measured against PowerPoint itself (the box's margins
 * and the faces it was tried with are in `./deck-paragraphs`).
 */
import {
  PDFBool,
  PDFDict,
  PDFDocument,
  PDFName,
  PDFRawStream,
  PDFRef,
  PDFString,
  StandardFonts,
  TextRenderingMode,
  rgb,
  setTextRenderingMode,
  type PDFFont,
} from "pdf-lib";
import { describe, expect, it, vi } from "vitest";
import { encryptPdf } from "@/tests/encrypted-pdf";
import { readDeck, type Deck, type DeckText } from "@/tests/pptx-deck-read";
import {
  cellGridPdf,
  linkAnnotation,
  PARAGRAPHS,
  paragraphsPdf,
  wrapWords,
} from "@/tests/pptx-fidelity-fixtures";
import {
  pptxParagraphsProbePdf,
  pptxParagraphsProblem,
  provesPptxParagraphsAndLinks,
} from "./capability";
import { withParagraphs } from "./deck-paragraphs";
import { runPdfOfficeExport } from "./engine";
import { pdfOfficeExportDeps } from "./native";
import {
  PageScanTimeoutError,
  scanPdfPages,
  type PdfPageScan,
  type ScannedItem,
  type ScannedTextLine,
} from "./page-scan";
import { planLayers } from "./page-scan";
import { inspectPptxPackage } from "./pptx-inspect";
import { pptxPackage } from "./pptx-package";
import { readPptx } from "./validate-ooxml";

async function deckOf(
  pdf: Uint8Array,
  /** Off for the 1,000-cell page: that reader takes over 30 s on it. */
  validate = true,
): Promise<Deck> {
  const run = await runPdfOfficeExport("pdf-to-powerpoint", pdf, {
    ...pdfOfficeExportDeps(),
    // pdftotext only classifies the file; the page reader is the real one.
    extract: async () => ({
      pageCount: 1,
      pages: [{ pageNumber: 1, text: "text", characterCount: 4 }],
      text: "text",
      characterCount: 4,
      hasText: true,
    }),
  });
  if (!run.ok) throw new Error(`${run.kind}: ${run.message}`);
  expect((await inspectPptxPackage(run.output)).problems).toEqual([]);
  if (validate) expect((await readPptx(run.output)).problems).toEqual([]);
  return readDeck(run.output);
}

interface Line {
  text: string;
  x?: number;
  y: number;
  size?: number;
  font?: StandardFonts;
  invisible?: boolean;
}
async function pageOf(
  lines: readonly Line[],
  more?: (doc: PDFDocument) => void,
): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  const page = doc.addPage([612, 792]);
  const fonts = new Map<StandardFonts, PDFFont>();
  for (const l of lines) {
    const face = l.font ?? StandardFonts.Helvetica;
    if (!fonts.has(face)) fonts.set(face, await doc.embedFont(face));
    page.pushOperators(
      setTextRenderingMode(
        l.invisible ? TextRenderingMode.Invisible : TextRenderingMode.Fill,
      ),
    );
    page.drawText(l.text, {
      x: l.x ?? 72,
      y: 792 - l.y,
      size: l.size ?? 12,
      font: fonts.get(face)!,
    });
  }
  more?.(doc);
  return doc.save();
}

/** `texts` set one under another, `leading` apart. */
const stack = (
  texts: readonly string[],
  line: Partial<Line> = {},
  leading = 15,
) => texts.map((text, i) => ({ ...line, text, y: 100 + i * leading }));

const WRAPPED = [
  "The desk answers every request within two working days, and",
  "it checks the dates against the calendar before it says that a",
  "ticket can be bought by the person who asked for the trip.",
];
/** Two of them that are a paragraph alone: what the cases below change. */
const TWO = [
  "The desk checks the dates against the calendar before it says a",
  "ticket can be bought by the person who asked for the trip.",
];
const boxesOf = async (lines: readonly Line[]) =>
  (await deckOf(await pageOf(lines))).slides[0]!.texts;
const textsOf = async (lines: readonly Line[]) =>
  (await boxesOf(lines)).map((b) => b.text);

/**
 * Where a word processor that fills each line breaks `box`'s words, by the
 * published widths of the standard faces plus the box's own letter spacing.
 */
async function linesInBox(box: DeckText): Promise<string[]> {
  const doc = await PDFDocument.create();
  const regular = await doc.embedFont(StandardFonts.Helvetica);
  const letters = box.runs.flatMap((r) =>
    [...r.text].map((char) => ({
      char,
      width: regular.widthOfTextAtSize(char, r.size!) + r.spacing,
    })),
  );
  const lines: string[] = [];
  let line = "";
  let used = 0;
  let word = "";
  let wordWidth = 0;
  const place = () => {
    if (used + wordWidth > box.width && line) {
      lines.push(line.trimEnd());
      line = "";
      used = 0;
    }
    line += word;
    used += wordWidth;
    word = "";
    wordWidth = 0;
  };
  for (const { char, width } of letters) {
    if (char === " ") {
      place();
      line += char;
      used += width;
    } else {
      word += char;
      wordWidth += width;
    }
  }
  place();
  lines.push(line);
  return lines;
}

describe("a page of running text, through the engine", () => {
  it("each paragraph is one box; a list, an address, a table and a heading are not joined", async () => {
    const fixture = await paragraphsPdf();
    const { texts } = (await deckOf(fixture.pdf)).slides[0]!;
    const p = PARAGRAPHS;
    // Health: the paragraphs really are several lines in the PDF.
    expect(fixture.lines.long).toHaveLength(5);
    expect(fixture.lines.left.length).toBeGreaterThanOrEqual(3);
    expect(fixture.lines.right.length).toBeGreaterThanOrEqual(3);
    expect(texts.filter((t) => t.wraps).map((t) => t.text)).toEqual([
      p.long,
      p.left,
      p.right,
    ]);
    expect(texts.filter((t) => !t.wraps).map((t) => t.text)).toEqual([
      p.title,
      ...p.list,
      ...p.address,
      ...p.table.flat(),
    ]);
  });

  it("each paragraph wraps where the PDF did, its first line where the PDF has it", async () => {
    const fixture = await paragraphsPdf();
    const { texts } = (await deckOf(fixture.pdf)).slides[0]!;
    const drawn = fixture.pages[0]!.texts;
    for (const [name, leading] of [
      ["long", 20],
      ["left", 15],
      ["right", 15],
    ] as const) {
      const box = texts.find((t) => t.text === PARAGRAPHS[name])!;
      expect(await linesInBox(box), name).toEqual(fixture.lines[name]);
      expect(box.lineSpacing).toBeCloseTo(leading, 1);
      const first = drawn.find((t) => t.text === fixture.lines[name][0])!;
      expect(box.x).toBeCloseTo(first.x, 0);
      // PowerPoint's first baseline: 0.755 of the line distance down.
      expect(Math.abs(box.y + 0.755 * leading - first.baseline)).toBeLessThan(
        0.2,
      );
    }
  });

  it("links are on their words and over the picture; script and file links are nowhere", async () => {
    const fixture = await paragraphsPdf();
    const deck = await deckOf(fixture.pdf);
    const slide = deck.slides[0]!;
    const p = PARAGRAPHS;
    const linked = slide.texts
      .flatMap((t) => t.runs)
      .filter((r) => r.href)
      .map((r) => [r.text, r.href]);
    expect(linked).toEqual([
      [p.link.words, p.link.href],
      [p.mail.words, p.mail.href],
    ]);
    const picture = slide.pictures.find((x) => Math.abs(x.x - 500) < 1)!;
    expect(slide.links.map((l) => l.href)).toEqual([p.picture.href]);
    const [area] = slide.links;
    expect(area!.x).toBeCloseTo(picture.x, 0);
    expect(area!.y).toBeCloseTo(picture.y, 0);
    expect(area!.width).toBeCloseTo(picture.width, 0);
    expect(area!.height).toBeCloseTo(picture.height, 0);
    // Above the picture, or a click would reach the picture instead.
    expect(area!.z).toBeGreaterThan(picture.z);
    expect(JSON.stringify(deck)).not.toMatch(/javascript:|file:/i);
  });

  it("the title, author and subject are the PDF's, markup characters included", async () => {
    const { properties } = await deckOf((await paragraphsPdf()).pdf);
    expect(properties).toMatchObject({
      title: PARAGRAPHS.title,
      creator: PARAGRAPHS.author,
      subject: PARAGRAPHS.subject,
    });
  });

  it("a PDF locked against editing keeps its links and its title", async () => {
    const { pdf } = await paragraphsPdf();
    const plain = await deckOf(pdf);
    const locked = await deckOf(
      await encryptPdf(pdf, {
        userPassword: "",
        ownerPassword: "owner",
        objectStreams: true,
      }),
    );
    expect(locked.properties).toEqual(plain.properties);
    expect(locked.slides[0]!.links).toEqual(plain.slides[0]!.links);
    expect(locked.slides[0]!.texts).toEqual(plain.slides[0]!.texts);
  });
});

describe("what is joined", () => {
  it("CONTROL: three wrapped lines are one box, and so are two", async () => {
    expect(await textsOf(stack(WRAPPED))).toEqual([WRAPPED.join(" ")]);
    // The cases below change one thing about these two.
    expect(await textsOf(stack(TWO))).toEqual([TWO.join(" ")]);
  });

  it("the end of a paragraph from the column before, and the start of one that goes on after", async () => {
    const end = [
      "before it answers the person who asked. The desk then books a",
      "room near the meeting for each of the guests.",
    ];
    const start = [
      "The desk answers every request. It checks the dates before it",
      "books a room near the meeting for each of the guests who",
    ];
    expect(await textsOf(stack(end))).toEqual([end.join(" ")]);
    expect(await textsOf(stack(start))).toEqual([start.join(" ")]);
  });

  it("in Times as in Helvetica", async () => {
    const words = WRAPPED.join(" ");
    const doc = await PDFDocument.create();
    const times = await doc.embedFont(StandardFonts.TimesRoman);
    const lines = wrapWords(words, 300, (t) => times.widthOfTextAtSize(t, 12));
    expect(lines.length).toBeGreaterThan(2);
    expect(
      await textsOf(stack(lines, { font: StandardFonts.TimesRoman })),
    ).toEqual([words]);
  });

  it("a word cut at a hyphen stays one word", async () => {
    const [box] = await textsOf(
      stack([
        "The desk answers every request within two days, and a well-",
        "known hotel near the meeting is the first one that it tries to",
        "book for the guests.",
      ]),
    );
    expect(box).toContain("a well-known hotel");
  });

  it("two paragraphs with no gap between them are two boxes", async () => {
    // The first ends short: there was room for "Then".
    expect(
      await textsOf(
        stack([
          ...WRAPPED.slice(0, 2),
          "ticket can be bought.",
          "Then the claim is handed in at the end of the month, with each",
          "of the receipts that belong to it.",
        ]),
      ),
    ).toHaveLength(2);
  });

  it("a bold word inside a paragraph stays bold inside its box", async () => {
    const doc = await PDFDocument.create();
    const regular = await doc.embedFont(StandardFonts.Helvetica);
    const at = 72 + regular.widthOfTextAtSize("The desk answers ", 12);
    const boxes = await boxesOf([
      { text: "The desk answers ", y: 100 },
      { text: "every", x: at, y: 100, font: StandardFonts.HelveticaBold },
      {
        text: " request within two working days, and it",
        x: at + 32.7,
        y: 100,
      },
      { text: "checks the dates before it buys a ticket.", y: 115 },
    ]);
    expect(boxes).toHaveLength(1);
    expect(
      boxes[0]!.runs.filter((r) => r.bold).map((r) => r.text.trim()),
    ).toEqual(["every"]);
  });
});

describe("what is not joined, because it might not be a paragraph", () => {
  const CASES: readonly [string, readonly Line[]][] = [
    [
      "lines that each had room for the next word (a poem, an address)",
      stack([
        "The desk answers",
        "every request. It takes two working days and it checks",
        "the dates against it.",
        "the calendar before it says so.",
      ]),
    ],
    [
      "list items as wide as the column",
      stack([
        "- The desk checks the dates against the calendar before it says a",
        "- ticket can be bought by the person who asked for the trip.",
      ]),
    ],
    [
      "numbered items as wide as the column",
      stack([
        "1. The desk checks the dates against the calendar before it says a",
        "2. ticket can be bought by the person who asked for the trip.",
      ]),
    ],
    // The three below were ONE box each until the review of 2026-12-23: a
    // browser's bullets are not text, and nothing else marks these as items.
    [
      "items as wide as each other, with no mark",
      stack([
        "roasted tomato soup with basil leaves",
        "grilled salmon fillet with lemon rice",
        "baked apple tart with vanilla cream",
      ]),
    ],
    [
      "items with no mark and a full stop after the last",
      stack([
        "the passport or the identity card of each traveller",
        "the booking reference of the hotel near the meeting",
        "the receipts from the trip before this one.",
      ]),
    ],
    [
      "the rows of a small table",
      stack([
        "one handles billing questions from clients",
        "two handles delivery problems and refunds",
      ]),
    ],
    [
      "items that each end with a comma",
      stack([
        "Roasted tomato soup with basil leaves,",
        "grilled salmon fillet with lemon rice,",
        "baked apple tart with vanilla cream.",
      ]),
    ],
    [
      "a line that ends at an en dash inside a range",
      stack([
        "The desk was open to every member in the years 1990\u2013",
        "2000 and it then closed because nobody asked for a trip.",
      ]),
    ],
    [
      "a line that ends at a slash inside a word",
      stack([
        "The desk is the only one who can book a trip for you and/",
        "or a ticket, and it answers within two working days.",
      ]),
    ],
    [
      "a heading over text",
      [
        {
          text: "The desk answers every request within two days and",
          y: 100,
          font: StandardFonts.HelveticaBold,
        },
        {
          text: "it checks the dates against the calendar before it says so.",
          y: 115,
        },
      ],
    ],
    [
      "two sizes",
      [
        { text: TWO[0]!, y: 100, size: 12 },
        { text: TWO[1]!, y: 115, size: 11 },
      ],
    ],
    [
      "centred lines",
      [
        { text: TWO[0]!, x: 72, y: 100 },
        { text: TWO[1]!, x: 78, y: 115 },
      ],
    ],
    ["lines a blank line apart", stack(TWO, {}, 30)],
    [
      "code, in a typewriter face",
      stack(TWO, { font: StandardFonts.Courier, size: 10 }),
    ],
    [
      "invisible words, as OCR leaves them",
      stack(WRAPPED, { invisible: true }),
    ],
    [
      "titles, each line starting with a capital",
      stack([
        "The desk answers every request within two working days, and",
        "It checks the dates against the calendar before it says that a",
        "Ticket can be bought by the person who asked for the trip.",
      ]),
    ],
    [
      "an address cut across lines",
      stack([
        "The rules are on the page at https://example.com/the-rules-of",
        "the-desk-and-its-calendar for every person who asks for a trip.",
      ]),
    ],
  ];
  it.each(CASES)("%s", async (_, lines) => {
    expect(await textsOf(lines)).toEqual(lines.map((l) => l.text));
  });

  it("lines with a bullet drawn beside them; without the bullets they are a paragraph", async () => {
    const lines = stack(WRAPPED);
    const bulleted = (x: number) =>
      pageOf(lines, (doc) =>
        lines.forEach((l) =>
          doc.getPage(0).drawCircle({ x, y: 792 - l.y + 4, size: 2.5 }),
        ),
      ).then(async (pdf) => {
        const [slide] = (await deckOf(pdf)).slides;
        return slide!.texts.map((t) => t.text);
      });
    expect(await bulleted(60)).toEqual(WRAPPED);
    // CONTROL: the same dots far from the text are no bullets.
    expect(await bulleted(20)).toEqual([WRAPPED.join(" ")]);
  });

  it("a face whose letters are not as wide as the deck's: a narrow cut, or kerned letters", async () => {
    const scan = await scanPdfPages(await pageOf(stack(WRAPPED)));
    const items = scan.pages[0]!.items;
    const joined = (edit: object) =>
      withParagraphs(
        items.map((i) =>
          i.kind === "text"
            ? {
                ...i,
                runs: i.runs.map((r) => ({ ...r, family: "Georgia", ...edit })),
              }
            : i,
        ) as ScannedItem[],
      ).length;
    // CONTROL: the same lines in a face the deck keeps by name are joined.
    expect(joined({})).toBe(1);
    expect(joined({ otherCut: true })).toBe(3);
    expect(joined({ spacing: -0.1 })).toBe(3);
    // "Arial Narrow" is read as Arial: its width gives it away.
    expect(joined({ family: "Arial" })).toBe(1);
    const narrow = items.map((i) =>
      i.kind === "text"
        ? {
            ...i,
            runs: i.runs.map((r) => ({ ...r, extent: r.extent! * 0.82 })),
          }
        : i,
    );
    expect(withParagraphs(narrow)).toHaveLength(3);
  });
});

/**
 * Drawing painted halfway through a line, as Chromium prints a link, <u> and
 * <mark>: "it checks the ", the rule or the highlight, "dates", " against ...".
 * It stood between two lines of the paragraph, which was cut there, and a
 * highlight lay over its own words (review of 2026-12-23).
 */
describe("underlined, highlighted and linked words inside a paragraph", () => {
  const [BEFORE, WORDS, AFTER] = ["it checks the ", "dates", " against"];
  const SECOND = WRAPPED[1]!;
  /** `draw` gets the words' left edge, width and baseline. */
  async function halfway(
    draw: (at: { x: number; width: number; y: number }) => {
      x: number;
      y: number;
      width: number;
      height: number;
    },
    when: "before the words" | "after the line" = "before the words",
  ) {
    expect(SECOND.startsWith(BEFORE + WORDS + AFTER)).toBe(true);
    const doc = await PDFDocument.create();
    const page = doc.addPage([612, 792]);
    const font = await doc.embedFont(StandardFonts.Helvetica);
    const at = (text: string) => 72 + font.widthOfTextAtSize(text, 12);
    const text = (t: string, x: number, y: number, blue = false) =>
      page.drawText(t, {
        x,
        y,
        size: 12,
        font,
        color: blue ? rgb(0, 0, 0.9) : rgb(0, 0, 0),
      });
    const shape = () =>
      page.drawRectangle({
        ...draw({
          x: at(BEFORE),
          width: at(BEFORE + WORDS) - at(BEFORE),
          y: 677,
        }),
        color: rgb(1, 0.9, 0),
      });
    text(WRAPPED[0]!, 72, 692);
    text(BEFORE, 72, 677);
    if (when === "before the words") shape();
    text(WORDS, at(BEFORE), 677, true);
    text(SECOND.slice((BEFORE + WORDS).length), at(BEFORE + WORDS), 677);
    if (when === "after the line") shape();
    text(WRAPPED[2]!, 72, 662);
    const slide = (await deckOf(await doc.save())).slides[0]!;
    // A plain box was a picture until 2026-12-26 and is a shape now; what
    // these ask is the same: is it under its words, or over them?
    expect(slide.pictures).toEqual([]);
    expect(slide.shapes).toHaveLength(1);
    return { ...slide, drawn: slide.shapes[0]! };
  }
  const rule = (at: { x: number; width: number; y: number }) => ({
    x: at.x,
    y: at.y - 2,
    width: at.width,
    height: 0.75,
  });
  const block = (at: { x: number; width: number; y: number }) => ({
    x: at.x,
    y: at.y - 3,
    width: at.width,
    height: 13,
  });

  it.each([
    ["an underline painted before its words", rule, "before the words"],
    ["an underline painted after its line", rule, "after the line"],
    ["a highlight", block, "before the words"],
  ] as const)("%s is under one box", async (_, draw, when) => {
    const { texts, drawn } = await halfway(draw, when);
    expect(texts.map((t) => [t.text, t.wraps])).toEqual([
      [WRAPPED.join(" "), true],
    ]);
    // Under the words: a highlight above them hides them.
    expect(drawn.z).toBeLessThan(texts[0]!.z);
  });

  it("PRIVACY: a bar over words already painted stays over them", async () => {
    const { texts, drawn } = await halfway(block, "after the line");
    const covered = texts.find((t) => t.text.includes(WORDS))!;
    expect(drawn.z).toBeGreaterThan(covered.z);
    // The same bar painted in the middle of the line, over its first words.
    const early = await halfway(
      (at) => ({ ...block(at), x: 72, width: at.x + at.width - 72 }),
      "before the words",
    );
    const under = early.texts.find((t) => t.text.includes(BEFORE))!;
    expect(early.drawn.z).toBeGreaterThan(under.z);
  });

  it("a line struck through words stays over them", async () => {
    const { texts, drawn } = await halfway(
      (at) => ({ ...rule(at), y: at.y + 3 }),
      "after the line",
    );
    const struck = texts.find((t) => t.text.includes(WORDS))!;
    expect(drawn.z).toBeGreaterThan(struck.z);
  });

  it("a link that fills a whole line does not cut the paragraph; a linked title is not joined", async () => {
    const linked = async (texts: readonly string[], which: number) => {
      const lines = stack(texts);
      const doc = await PDFDocument.create();
      const page = doc.addPage([612, 792]);
      const font = await doc.embedFont(StandardFonts.Helvetica);
      lines.forEach((l, i) =>
        page.drawText(l.text, {
          x: 72,
          y: 792 - l.y,
          size: 12,
          font,
          color: i === which ? rgb(0, 0, 0.9) : rgb(0, 0, 0),
        }),
      );
      linkAnnotation(
        page,
        { x: 70, y: lines[which]!.y - 11, width: 400, height: 14 },
        "https://example.com/rules",
      );
      const slide = (await deckOf(await doc.save())).slides[0]!;
      return slide.texts.map((t) => t.text);
    };
    expect(await linked(WRAPPED, 1)).toEqual([WRAPPED.join(" ")]);
    const title = "How the travel desk answers a request in two working days";
    expect(await linked([title, ...WRAPPED], 0)).toEqual([
      title,
      WRAPPED.join(" "),
    ]);
  });
});

/**
 * What the review of the fix above still found (2026-12-23): it measured the
 * box grown for the picture, half a point past the ink on each side.
 */
describe("shapes that touch a letter, or come after one that stays", () => {
  type Paint =
    | { text: string; x?: number; y?: number; size?: number }
    /** From the end of `after` to the end of `to`, in points off the baseline. */
    | { over: string; after: string; from: number; height: number };
  /** The slide's order, bottom first: a line's words, or "rule" / "block". */
  async function orderOf(paints: readonly Paint[], size: number) {
    const doc = await PDFDocument.create();
    const page = doc.addPage([612, 792]);
    const font = await doc.embedFont(StandardFonts.Helvetica);
    const wide = (t: string) => font.widthOfTextAtSize(t, size);
    let x = 72;
    for (const p of paints) {
      if ("over" in p)
        page.drawRectangle({
          // As Chromium moves it to a whole pixel: up to 0.375 points left.
          x: 72 + wide(p.after) - 0.375,
          y: 677 + p.from,
          width: wide(p.over),
          height: p.height,
          color: rgb(1, 0.9, 0),
        });
      else {
        const at = p.x ?? x;
        page.drawText(p.text, {
          x: at,
          y: p.y ?? 677,
          size: p.size ?? size,
          font,
        });
        x = at + font.widthOfTextAtSize(p.text, p.size ?? size);
      }
    }
    const slide = (await deckOf(await doc.save())).slides[0]!;
    return [
      ...slide.texts.map((t) => ({ z: t.z, is: t.text })),
      // Pictures until 2026-12-26, shapes since.
      ...[...slide.pictures, ...slide.shapes].map((p) => ({
        z: p.z,
        is: p.height < size / 2 ? "rule" : "block",
      })),
    ]
      .sort((a, b) => a.z - b.z)
      .map((e) => e.is);
  }
  const block = { from: -3, height: 13 };

  it.each([9, 11, 12])(
    "a highlight right after a bracket is under its words at %s pt",
    async (size) => {
      expect(
        await orderOf(
          [
            { text: "See the notes (" },
            { over: "like these", after: "See the notes (", ...block },
            { text: "like these) here" },
          ],
          size,
        ),
      ).toEqual(["block", "See the notes (like these) here"]);
    },
  );

  it("PRIVACY: a bar over the last letter painted stays over it", async () => {
    expect(
      await orderOf(
        [
          { text: "See the code 7" },
          { over: "7 and", after: "See the code ", ...block },
          { text: " and the rest" },
        ],
        12,
      ),
    ).toEqual(["See the code 7 and the rest", "block"]);
  });

  it("a highlight after struck words is under its own; one over the strike is not", async () => {
    const strike = { over: "struck", after: "Old ", from: 3, height: 0.75 };
    expect(
      await orderOf(
        [
          { text: "Old struck" },
          strike,
          { text: " and then " },
          { over: "marked words", after: "Old struck and then ", ...block },
          { text: "marked words" },
        ],
        12,
      ),
    ).toEqual(["block", "Old struck and then marked words", "rule"]);
    // Under the line it would bring back a shape it covers.
    const covered = await orderOf(
      [
        { text: "Old struck" },
        { ...strike, over: "struck and then marked" },
        { text: " and then " },
        { over: "marked words", after: "Old struck and then ", ...block },
        { text: "marked words" },
      ],
      12,
    );
    expect(covered[0]).toBe("Old struck and then marked words");
  });

  it("a line struck through a price stays over it when a raised sign comes first", async () => {
    const order = await orderOf(
      [
        { text: "$", y: 689, size: 20 },
        { text: "49", size: 40 },
        { over: "49", after: "", from: 8, height: 2 },
      ],
      40,
    );
    expect(order).toEqual(["$49", "rule"]);
  });

  it.each([9, 10, 11])(
    "an underline painted after its line does not cut the paragraph at %s pt",
    async (size) => {
      const doc = await PDFDocument.create();
      const page = doc.addPage([612, 792]);
      const font = await doc.embedFont(StandardFonts.Helvetica);
      WRAPPED.forEach((text, i) => {
        const y = 692 - i * size * 1.25;
        page.drawText(text, { x: 72, y, size, font });
        if (i !== 1) return;
        const x = 72 + font.widthOfTextAtSize("it checks the ", size);
        const width = font.widthOfTextAtSize("dates", size);
        const height = 0.066 * size;
        page.drawRectangle({ x, y: y - 0.15 * size, width, height });
      });
      const slide = (await deckOf(await doc.save())).slides[0]!;
      expect(slide.shapes).toHaveLength(1);
      expect(slide.texts.map((t) => t.text)).toEqual([WRAPPED.join(" ")]);
    },
  );
});

/** Files of a few KB that held the worker without yielding (2026-12-23). */
describe("pages made to take long", () => {
  // Read again from each "@", these lines took 64 s; read once, about 2 s.
  // The time limit is the check: the same lines of "x" take as long.
  it(
    "lines of 100,000 at signs are read once",
    { timeout: 30_000 },
    async () => {
      const size = 0.004;
      const texts = Array.from(
        { length: 12 },
        () => "the desk " + "@".repeat(100_000) + " a b",
      );
      const pdf = await pageOf(stack(texts, { size }, size * 1.2));
      const slide = (await deckOf(pdf, false)).slides[0]!;
      expect(slide.texts.map((t) => t.text.length)).toEqual(
        texts.map((t) => t.length),
      );
    },
  );

  it("the search for bullets stops, and a line it did not reach is not joined", async () => {
    const page = (lines: number, shapes: number) =>
      pageOf([{ text: "x", y: 780 }], (doc) => {
        const p = doc.getPage(0);
        const font = p.node.Resources()!.lookup(PDFName.of("Font"), PDFDict);
        const ops = ["1 g"];
        for (let i = 0; i < shapes; i++)
          ops.push(`${300 + i * 0.01} 401 .1 .1 re f`);
        ops.push(`0 g BT ${font.keys()[0]!.toString()} 0.01 Tf`);
        for (let i = 0; i < lines; i++)
          ops.push(`1 0 0 1 ${20 + i * 0.05} ${400 + (i % 3)} Tm (a) Tj`);
        ops.push("ET");
        const { context } = doc;
        p.node.set(
          PDFName.of("Contents"),
          context.register(context.flateStream(ops.join("\n"))),
        );
      });
    const marks = async (lines: number, shapes: number) => {
      const scan = await scanPdfPages(await page(lines, shapes));
      return scan.pages[0]!.items.flatMap((i) =>
        i.kind === "text" ? [i.marked === true] : [],
      );
    };
    const long = await marks(5_000, 5_000);
    expect(long).toHaveLength(5_000);
    expect([long[0], long.at(-1)]).toEqual([false, true]);
    // Health: no shape here is a bullet, so a page read to its end marks none.
    expect(await marks(500, 500)).toEqual(Array(500).fill(false));
  });
});

/**
 * More files of a few KB that held the worker for a minute, or ended it
 * (second review of 2026-12-23). Work is counted, never timed.
 */
describe("pages whose parts were compared each with each", () => {
  /** A page whose content is `ops`; "@F" is its font. */
  const contentPage = (ops: string, more?: (doc: PDFDocument) => void) =>
    pageOf([{ text: "x", y: 780 }], (doc) => {
      const { node } = doc.getPage(0);
      const font = node.Resources()!.lookup(PDFName.of("Font"), PDFDict);
      const content = ops.replaceAll("@F", font.keys()[0]!.toString());
      node.set(
        PDFName.of("Contents"),
        doc.context.register(doc.context.flateStream(content)),
      );
      more?.(doc);
    });

  it("two lines that change colour at every letter: each run is read a few times", () => {
    let reads = 0;
    const line = (colors: readonly string[], y: number): ScannedTextLine => ({
      kind: "text",
      x: 72,
      y,
      width: 300,
      height: 12,
      rotation: 0,
      flipH: false,
      flipV: false,
      baseline: 10,
      firstPiece: 20,
      runs: Array.from({ length: 1_000 }, (_, i) => ({
        text: i % 9 ? "a" : " ",
        family: "Arial",
        fontClass: "sans" as const,
        bold: false,
        italic: false,
        size: 12,
        get color() {
          reads++;
          return colors[i % colors.length]!;
        },
        alpha: 1,
        invisible: false,
        spacing: 0,
      })),
    });
    const lines = [
      line(["FF0000", "00FF00"], 100),
      line(["0000FF", "FFFF00"], 115),
    ];
    expect(withParagraphs(lines)).toEqual(lines);
    const compared = reads;
    // Health: the lines were compared at all, down to their last run.
    expect(compared).toBeGreaterThanOrEqual(2_000);
    expect(compared).toBeLessThan(20_000);
  });

  it("a slide's links and pictures are found by id, not searched for", async () => {
    const n = 300;
    const pdf = await contentPage(
      [
        "q .1 0 0 .1 300 300 cm",
        ...Array(n).fill("BI /W 1 /H 1 /CS /RGB /BPC 8 ID abc EI"),
        "Q BT @F 1 Tf 72 700 Td",
        ...Array.from(
          { length: n },
          (_, i) => `${i % 2 ? "1 0 0" : "0 0 1"} rg (a) Tj`,
        ),
        "ET",
      ].join("\n"),
      (doc) =>
        linkAnnotation(
          doc.getPage(0),
          { x: 60, y: 80, width: 500, height: 20 },
          "https://example.com/",
        ),
    );
    const run = await runPdfOfficeExport("pdf-to-powerpoint", pdf, {
      ...pdfOfficeExportDeps(),
      extract: async () => ({
        pageCount: 1,
        pages: [{ pageNumber: 1, text: "text", characterCount: 4 }],
        text: "text",
        characterCount: 4,
        hasText: true,
      }),
    });
    if (!run.ok) throw new Error(run.message);
    const find = Array.prototype.find;
    let asked = 0;
    const spy = vi.spyOn(Array.prototype, "find").mockImplementation(function (
      this: unknown[],
      test,
    ) {
      return find.call(this, (value, i, all) => {
        asked++;
        return test(value, i, all);
      });
    });
    let report: Awaited<ReturnType<typeof inspectPptxPackage>>;
    try {
      report = await inspectPptxPackage(run.output);
    } finally {
      spy.mockRestore();
    }
    expect(report).toMatchObject({
      problems: [],
      counts: { pictures: n, links: n },
    });
    expect(asked).toBeLessThan(10 * n);
  });

  const xmpPage = (body: string, info?: string) =>
    contentPage("BT @F 12 Tf 72 700 Td (One line) Tj ET", (doc) => {
      const { context } = doc;
      context.trailerInfo.Info = info
        ? context.register(context.obj({ Title: PDFString.of(info) }))
        : undefined;
      doc.catalog.set(
        PDFName.of("Metadata"),
        context.register(
          context.flateStream(
            `<x:xmpmeta xmlns:x="adobe:ns:meta/"><rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#"><rdf:Description xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:title><rdf:Alt><rdf:li>From XMP</rdf:li></rdf:Alt></dc:title><dc:note>${body}</dc:note></rdf:Description></rdf:RDF></x:xmpmeta>`,
            { Type: "Metadata", Subtype: "XML" },
          ),
        ),
      );
    });
  const titleOf = async (pdf: Uint8Array) =>
    (await scanPdfPages(pdf)).properties?.title;

  it("a title only in the XMP is read; XMP over 64 KB is not parsed, and the title is the Info's", async () => {
    expect(await titleOf(await xmpPage("short"))).toBe("From XMP");
    const long = "&".repeat(70_000);
    expect(await titleOf(await xmpPage(long))).toBeUndefined();
    expect(await titleOf(await xmpPage(long, "From Info"))).toBe("From Info");
  });

  it("XMP left in the clear in a locked PDF is measured as it is", async () => {
    const open = await PDFDocument.load(await xmpPage("short"));
    const clear = open.catalog.lookup(PDFName.of("Metadata")) as PDFRawStream;
    const doc = await PDFDocument.load(
      await encryptPdf(await xmpPage("short"), {
        userPassword: "",
        ownerPassword: "owner",
        cipher: "aes-256",
      }),
      { ignoreEncryption: true, updateMetadata: false },
    );
    const { context } = doc;
    context
      .lookup(context.trailerInfo.Encrypt, PDFDict)
      .set(PDFName.of("EncryptMetadata"), PDFBool.False);
    const sealed = doc.catalog.get(PDFName.of("Metadata")) as PDFRef;
    const { dict } = context.lookup(sealed) as PDFRawStream;
    context.assign(sealed, PDFRawStream.of(dict, clear.contents));
    expect(await titleOf(await doc.save({ useObjectStreams: false }))).toBe(
      "From XMP",
    );
  });

  it("links are read beside highlights, until highlights times letters is too many", async () => {
    const marked = async (highlights: number, letters: number) => {
      const pdf = await contentPage(
        `BT @F .01 Tf 72 700 Td (${"a".repeat(letters)}) Tj ET`,
        (doc) => {
          const page = doc.getPage(0);
          const mark = doc.context.register(
            doc.context.obj({
              Type: "Annot",
              Subtype: "Highlight",
              Rect: [70, 690, 600, 710],
              QuadPoints: [70, 710, 600, 710, 70, 690, 600, 690],
            }),
          );
          for (let i = 0; i < highlights; i++) page.node.addAnnot(mark);
          linkAnnotation(
            page,
            { x: 60, y: 300, width: 100, height: 20 },
            "https://example.com/",
          );
        },
      );
      return (await scanPdfPages(pdf)).pages[0]!.linkAreas?.length ?? 0;
    };
    expect(await marked(20, 10_000)).toBe(1);
    expect(await marked(1_100, 10_000)).toBe(0);
  });

  it("shapes are compared with the lines before them up to a limit, then start a layer", () => {
    const page = (lines: number, shapes: number) =>
      planLayers([
        ...Array.from({ length: lines }, () => ({
          kind: "text" as const,
          box: [100, 100, 110, 110] as [number, number, number, number],
        })),
        ...Array.from({ length: shapes }, () => ({
          kind: "vector" as const,
          box: [0, 0, 1, 1] as [number, number, number, number],
        })),
      ]);
    const kinds = (plan: ReturnType<typeof page>) =>
      plan.filter((s) => s.kind === "layer").length;
    expect(kinds(page(500, 500))).toBe(1);
    // 200,000 lines: more than one call can be given as arguments.
    const long = page(200_000, 600);
    expect(long).toHaveLength(200_002);
    // Past the limit a shape is over every line before it: nothing is unhidden.
    expect(long.at(-1)).toMatchObject({ kind: "layer" });
    expect((long.at(-1) as { ops: number[] }).ops.at(-1)).toBe(200_599);
  });

  /** `work`'s elements read through array iterators, spreads included. */
  async function elementsRead(work: () => Promise<unknown>): Promise<number> {
    const real = Array.prototype[Symbol.iterator];
    let read = 0;
    Array.prototype[Symbol.iterator] = function (this: unknown[]) {
      read += this.length;
      return real.call(this);
    } as typeof real;
    try {
      await work();
    } finally {
      Array.prototype[Symbol.iterator] = real;
    }
    return read;
  }

  it("clips inside clips share their list, and a picture inside them is placed", async () => {
    const nested = (n: number) =>
      contentPage(
        [
          ...Array(n).fill("q 0 0 m 600 0 l 0 700 l h W n"),
          "q 200 0 0 200 100 300 cm BI /W 2 /H 2 /CS /G /BPC 8 ID abcd EI Q",
          ...Array(n).fill("Q"),
        ].join("\n"),
      );
    const [few, many] = [await nested(500), await nested(1_000)];
    const grown =
      (await elementsRead(() => scanPdfPages(many))) -
      (await elementsRead(() => scanPdfPages(few)));
    // 500 levels more: a copy per level read 375,000 elements more.
    expect(grown).toBeGreaterThan(0);
    expect(grown).toBeLessThan(150_000);
    const items = (await scanPdfPages(few)).pages[0]!.items;
    expect(items).toMatchObject([{ kind: "picture", media: { ext: "png" } }]);
  });

  it("a page nested deeper than pdf.js can read in time is refused before it is read", async () => {
    const nested = (n: number) =>
      contentPage(
        `${"q 0 0 m 9 0 l 0 9 l h W n\n".repeat(n)}${"Q\n".repeat(n)}`,
      );
    await expect(scanPdfPages(await nested(40_000))).rejects.toThrow(
      PageScanTimeoutError,
    );
    // Health: a page a careless writer could make is read.
    expect((await scanPdfPages(await nested(2_000))).pages).toHaveLength(1);
  });

  it("marked content inside marked content is not checked again at each level", async () => {
    const pdf = await contentPage(
      [
        ...Array(2_000).fill("/P <</MCID 0>> BDC"),
        "/OC /Off BDC BT @F 12 Tf 72 600 Td (hidden) Tj ET EMC",
        "BT @F 12 Tf 72 700 Td (shown) Tj ET",
        ...Array(2_000).fill("EMC"),
      ].join("\n"),
      (doc) => {
        const { context } = doc;
        const off = context.register(
          context.obj({ Type: "OCG", Name: PDFString.of("Off") }),
        );
        doc.catalog.set(
          PDFName.of("OCProperties"),
          context.obj({ OCGs: [off], D: { OFF: [off] } }),
        );
        doc
          .getPage(0)
          .node.Resources()!
          .set(PDFName.of("Properties"), context.obj({ Off: off }));
      },
    );
    const every = Array.prototype.every;
    let asked = 0;
    const spy = vi.spyOn(Array.prototype, "every").mockImplementation(function (
      this: unknown[],
      test,
    ) {
      asked += this.length;
      return every.call(this, test);
    });
    let scan: PdfPageScan;
    try {
      scan = await scanPdfPages(pdf);
    } finally {
      spy.mockRestore();
    }
    const texts = scan.pages[0]!.items.flatMap((i) =>
      i.kind === "text" ? i.runs.map((r) => r.text) : [],
    );
    expect(texts).toEqual(["shown"]);
    expect(asked).toBeLessThan(200_000);
  });
});

describe("a letter far larger than the page", () => {
  it("does not make the search for bullets walk its height", async () => {
    const size = 1e11;
    const pdf = await pageOf([
      ...stack(["A line of text"]),
      { text: "H", x: 100, y: 792 + size / 2, size },
    ]);
    // Counted, not timed, and stopped: the walk was synchronous, so a test
    // of the time it takes would hang with it.
    const read = Map.prototype.get;
    let reads = 0;
    const spy = vi.spyOn(Map.prototype, "get").mockImplementation(function (
      this: Map<unknown, unknown>,
      key,
    ) {
      if (++reads > 1_000_000) throw new Error("walked the letter's height");
      return read.call(this, key);
    });
    let scan: PdfPageScan;
    try {
      scan = await scanPdfPages(pdf);
    } finally {
      spy.mockRestore();
    }
    // Health: the letter is on the page, and the count saw the page read.
    const lines = scan.pages[0]!.items.filter((i) => i.kind === "text");
    expect(lines.map((l) => l.runs[0]!.text)).toEqual(["A line of text", "H"]);
    expect(lines[1]!.height).toBeGreaterThan(size / 2);
    expect(reads).toBeGreaterThan(0);
  });
});

describe("links the words cannot carry", () => {
  it("a page drawn as one picture, and invisible words, get a clickable area", async () => {
    const grid = await PDFDocument.load((await cellGridPdf(1000)).pdf);
    linkAnnotation(
      grid.getPage(0),
      { x: 40, y: 40, width: 200, height: 40 },
      "https://example.com/grid",
    );
    const flattened = (await deckOf(await grid.save(), false)).slides[0]!;
    // Health: this page is the one-picture kind.
    expect(flattened.pictures).toHaveLength(1);
    expect(flattened.texts.every((t) => t.runs[0]!.invisible)).toBe(true);

    const scanned = await pageOf(
      stack(["Hidden words"], { invisible: true }),
      (doc) =>
        linkAnnotation(
          doc.getPage(0),
          { x: 70, y: 88, width: 90, height: 16 },
          "https://example.com/scan",
        ),
    );
    const hidden = (await deckOf(scanned)).slides[0]!;
    for (const [slide, href] of [
      [flattened, "https://example.com/grid"],
      [hidden, "https://example.com/scan"],
    ] as const) {
      expect(slide.links.map((l) => l.href)).toEqual([href]);
      expect(slide.texts.flatMap((t) => t.runs).some((r) => r.href)).toBe(
        false,
      );
    }
  });

  it("an address Office could not read is mended, and one that is not an address is dropped", async () => {
    const at = (i: number) => ({
      x: 72,
      y: 300 + i * 30,
      width: 90,
      height: 16,
    });
    const pdf = await pageOf([], (doc) => {
      [
        "HTTPS://Example.com/50%/a b?x=<1>&y=2",
        "https://example.com/" + "a".repeat(3000),
        "not an address",
        // pdf.js drops script, file and data links itself; these two it
        // passes on, and the page reader's own list drops them.
        "data:text/html,hello",
        "tel:+15550100",
        "ftp://example.com/file",
      ].forEach((uri, i) => linkAnnotation(doc.getPage(0), at(i), uri));
    });
    const { links } = (await deckOf(pdf)).slides[0]!;
    expect(links.map((l) => l.href)).toEqual([
      "https://example.com/50%25/a%20b?x=%3C1%3E&y=2",
    ]);
  });
});

describe("a mail address with a space in it", () => {
  // Until the review of 2026-12-23 each of these but the last two made the
  // whole conversion fail: `URL` leaves a space in a mail address, and the
  // delivery inspector refuses one.
  const MAIL: readonly [string, string | null][] = [
    ["mailto: info@example.com", "mailto:info@example.com"],
    ["mailto:a@b.com, c@d.com", "mailto:a@b.com,%20c@d.com"],
    [
      "mailto:John Doe <john@example.com>",
      "mailto:John%20Doe%20%3Cjohn@example.com%3E",
    ],
    ["mailto:", null],
    ["mailto: ", null],
    [
      "mailto:a@b.com?subject=Hello World",
      "mailto:a@b.com?subject=Hello%20World",
    ],
    ["mailto:a@b.com", "mailto:a@b.com"],
  ];
  it.each(MAIL)("%s", async (uri, href) => {
    const pdf = await pageOf(stack(["One line"]), (doc) =>
      linkAnnotation(
        doc.getPage(0),
        { x: 72, y: 300, width: 90, height: 16 },
        uri,
      ),
    );
    const { links } = (await deckOf(pdf)).slides[0]!;
    expect(links.map((l) => l.href)).toEqual(href ? [href] : []);
  });

  it("every printable character, anywhere in an address, passes the delivery inspector", async () => {
    const uris = Array.from({ length: 0x7f - 0x20 }, (_, i) =>
      String.fromCharCode(0x20 + i),
    )
      // These two delimit the string in the PDF file itself.
      .filter((c) => c !== "(" && c !== ")")
      .map((c) => (c === "\\" ? "\\\\" : c))
      .flatMap((c) => [
        `mailto:a${c}b@example.com`,
        `mailto:a@example.com?subject=a${c}b`,
        `https://example.com/a${c}b?q=a${c}b#a${c}b`,
      ]);
    const pdf = await pageOf([], (doc) =>
      uris.forEach((uri, i) =>
        linkAnnotation(
          doc.getPage(0),
          { x: 20 + (i % 10) * 50, y: 20 + i * 2, width: 40, height: 1 },
          uri,
        ),
      ),
    );
    // `deckOf` throws when the engine refuses the deck.
    const { links } = (await deckOf(pdf)).slides[0]!;
    // Health: the addresses got through, none was dropped.
    expect(links).toHaveLength(uris.length);
  });
});

describe("a deck that lost a link is not delivered", () => {
  it("the engine counts the links it planned", async () => {
    const run = await runPdfOfficeExport(
      "pdf-to-powerpoint",
      (await paragraphsPdf()).pdf,
      {
        ...pdfOfficeExportDeps(),
        extract: async () => ({
          pageCount: 1,
          pages: [{ pageNumber: 1, text: "text", characterCount: 4 }],
          text: "text",
          characterCount: 4,
          hasText: true,
        }),
        // A writer that drops the clickable area over the picture.
        writePptx: (deck) =>
          pptxPackage({
            ...deck,
            slides: deck.slides.map((slide) => ({
              ...slide,
              shapes: slide.shapes.filter((shape) => shape.kind !== "link"),
            })),
          }),
      },
    );
    expect(run).toMatchObject({ ok: false, kind: "incomplete_output" });
    expect(!run.ok && run.message).toContain("2 of 3 links");
  });
});

describe("document properties", () => {
  it("a PDF that says nothing of itself gets no properties part", async () => {
    const doc = await PDFDocument.load(await pageOf(stack(["One line"])), {
      updateMetadata: false,
    });
    doc.context.trailerInfo.Info = undefined;
    expect((await deckOf(await doc.save())).properties).toEqual({});
  });

  it("control characters are dropped and a very long title is cut", async () => {
    const pdf = await pageOf(stack(["One line"]), (doc) => {
      const info = doc.context.obj({});
      info.set(
        doc.context.obj({ Title: null }).keys()[0]!,
        PDFString.of(`A\\001title ${"x".repeat(5000)}`),
      );
      doc.context.trailerInfo.Info = doc.context.register(info);
    });
    const { title } = (await deckOf(pdf)).properties;
    expect(title).toMatch(/^A title x+$/);
    expect([...title!]).toHaveLength(1000);
  });
});

describe("provesPptxParagraphsAndLinks (heartbeat pptxParagraphsAndLinks)", () => {
  const extraction = {
    pageCount: 1,
    pages: [{ pageNumber: 1, text: "text", characterCount: 4 }],
    text: "text",
    characterCount: 4,
    hasText: true,
  };
  const deps = { extract: async () => extraction, scanPages: scanPdfPages };

  it("is true for the engine in this tree", async () => {
    await expect(provesPptxParagraphsAndLinks(deps)).resolves.toBe(true);
  });

  it("NEGATIVE: no page reader answers false", async () => {
    await expect(
      provesPptxParagraphsAndLinks({ ...deps, scanPages: undefined }),
    ).resolves.toBe(false);
  });

  it("NEGATIVE: a deck of a box per line, one with no link, and one with no title each fail by name", async () => {
    const problemWhen = async (edit: (scan: PdfPageScan) => PdfPageScan) => {
      const run = await runPdfOfficeExport(
        "pdf-to-powerpoint",
        await pptxParagraphsProbePdf(),
        {
          ...deps,
          scanPages: async (bytes, options) =>
            edit(await scanPdfPages(bytes, options)),
        },
      );
      if (!run.ok) throw new Error(run.message);
      return pptxParagraphsProblem(run.output);
    };
    const eachLine = (
      change: (line: ScannedTextLine) => ScannedTextLine,
    ): ((scan: PdfPageScan) => PdfPageScan) => {
      return (scan) => ({
        ...scan,
        pages: scan.pages.map((p) => ({
          ...p,
          items: p.items.map((i) => (i.kind === "text" ? change(i) : i)),
        })),
      });
    };
    expect(await problemWhen((scan) => scan)).toBeNull();
    expect(
      await problemWhen(eachLine((l) => ({ ...l, firstPiece: undefined }))),
    ).toBe("paragraph");
    expect(
      await problemWhen(
        eachLine((l) => ({
          ...l,
          runs: l.runs.map((r) => ({ ...r, href: undefined })),
        })),
      ),
    ).toBe("link");
    expect(
      await problemWhen((scan) => ({ ...scan, properties: undefined })),
    ).toBe("title");
  });
});
