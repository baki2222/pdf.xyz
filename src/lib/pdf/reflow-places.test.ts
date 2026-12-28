// @native-canvas
/**
 * What a fresh reader found wrong in PDF to HTML and PDF to EPUB on real
 * files (2026-12-23), each in the measurements of the file it was seen in:
 * where a bookmark opens, links over contents lines, Chinese line ends,
 * numbered slides, and what is missing from the file without a word said.
 */
import { readFileSync } from "node:fs";
import { PDFDocument, StandardFonts } from "pdf-lib";
import { expect, it, describe } from "vitest";
import { withoutNames } from "@/tests/named-letters-page";
import { linesFromRight, rightToLeftPdf } from "@/tests/right-to-left-page";
import { formAnswersNote } from "./form-answers";
import { chaptersOf } from "./pdf-to-epub";
import { pdfToHtml } from "./pdf-to-html";
import { pdfToMarkdown } from "./pdf-to-markdown-read";
import {
  buildReflow,
  isPageStart,
  type ReflowBlock,
  type ReflowDocument,
} from "./reflow-document";
import { lettersNote } from "./reflow-options";
import { readForReflow, type ReflowInput } from "./reflow-read";

const legacy = async () =>
  (await import("pdfjs-dist/legacy/build/pdf.mjs")) as unknown as Pick<
    typeof import("pdfjs-dist"),
    "getDocument"
  >;

type Line = [text: string, y: number, size?: number, x?: number];

/** One page of lines, as the reader hands them over. */
function page(
  lines: Line[],
  extra: Partial<Pick<ReflowInput, "placeLinks" | "bookmarks">> = {},
): ReflowInput {
  const text = lines.map(([line]) => line).join("\n");
  const facts = { characterCount: text.length, text };
  return {
    text: {
      ...facts,
      pageCount: 1,
      hasText: true,
      pages: [
        {
          ...facts,
          pageNumber: 1,
          lines: lines.map(([line, y, size = 12, x = 57]) => ({
            text: line,
            x,
            y,
            size,
            fontName: null,
          })),
        },
      ],
    },
    placeLinks: [[]],
    bookmarks: [],
    facts: { title: null, author: null, language: null },
    pictures: [],
    picturesLeftOut: 0,
    losses: { unreadLetters: 0, orderInDoubt: false, formAnswers: 0 },
    ...extra,
  };
}

const textOf = (block: ReflowBlock) =>
  "inline" in block
    ? block.inline.map((run) => (isPageStart(run) ? "" : run.text)).join("")
    : block.kind;
const build = (input: ReflowInput) =>
  buildReflow(input, { removeRepeatedLines: true });
const opens = (doc: ReflowDocument) =>
  doc.contents.map((entry) =>
    textOf(doc.blocks[doc.anchors.get(entry.place)!]!),
  );
const at = (y: number, x: number | null = 57) => ({ pageIndex: 0, x, y });

describe("where a bookmark opens", () => {
  // The HWiNFO manual, page 13: the bullet's last baseline is 632.52 and its
  // span ends at 627.72; the bookmark is at 628, over the heading at 599.
  const lines: Line[] = [
    ["Automatic updates are looked for each week.", 700],
    ["\u2022 Do not notify about Beta versions, considers only", 649.3],
    ["the releases", 632.52, 12, 75],
    ["6. Main Settings", 603.84, 16],
    ["The settings are in the first window of the program.", 580],
  ];
  const doc = build(
    page(lines, {
      bookmarks: [{ title: "6. Main Settings", depth: 0, to: at(628) }],
    }),
  );

  it("is the heading under the space the place is at the top of", () => {
    expect(opens(doc)).toEqual(["6. Main Settings"]);
    const [before, chapter] = chaptersOf(doc, "Manual");
    expect(textOf(before!.blocks.at(-1)!)).toMatch(/the releases$/);
    expect(textOf(chapter!.blocks[0]!)).toBe("6. Main Settings");
  });

  it("is still the paragraph when the place is in its last line", () => {
    const inside = build(
      page(lines, { bookmarks: [{ title: "x", depth: 0, to: at(640) }] }),
    );
    expect(opens(inside)[0]).toMatch(/the releases$/);
  });

  it("is the last block when nothing is under the place", () => {
    const last = build(
      page(lines, { bookmarks: [{ title: "x", depth: 0, to: at(576) }] }),
    );
    expect(opens(last)[0]).toMatch(/^The settings are/);
  });

  it("is in its own column, not in the text beside it", () => {
    const columns: Line[] = [
      ["The left column starts here and goes", 700],
      ["down the page to this line.", 686],
      ["Tools", 650, 16],
      ["The tools are on the wall.", 630],
      ["The right column has one long text", 700, 12, 320],
      ["that is beside the heading too, and", 686, 12, 320],
      ["it goes on and on without a gap for", 672, 12, 320],
      ["as long as there is room for it on", 658, 12, 320],
      ["the page.", 644, 12, 320],
    ];
    const open = (y: number, x: number) =>
      opens(
        build(
          page(columns, {
            bookmarks: [{ title: "x", depth: 0, to: at(y, x) }],
          }),
        ),
      )[0];
    expect(open(683, 57)).toBe("Tools");
    expect(open(683, 320)).toMatch(/^The right column/);
  });
});

it("a contents line stays a link when its box takes in the space above it", () => {
  // The manual's first contents line: box 714.75 to 682.95, item top 697.44.
  const doc = build(
    page(
      [
        ["Content", 740, 16],
        ["1. Introduction ........ 5", 685.44],
        ["2. System Requirements ........ 6", 653.6],
      ],
      {
        placeLinks: [
          [
            {
              text: "1. Introduction ........ 5",
              top: 714.75,
              bottom: 682.95,
              to: at(740),
            },
            {
              text: "2. System Requirements ........ 6",
              top: 682.95,
              bottom: 651.15,
              to: at(740),
            },
          ],
        ],
      },
    ),
  );
  expect(doc.linkCount).toBe(2);
  const items = doc.blocks.filter((block) => block.kind === "item");
  expect(items.map((item) => item.inline)).toEqual([
    [expect.objectContaining({ text: "Introduction \u2026 5", place: "b1" })],
    [
      expect.objectContaining({
        text: "System Requirements \u2026 6",
        place: "b1",
      }),
    ],
  ]);
});

describe("Chinese and Japanese lines", () => {
  const joined = (...lines: string[]) =>
    build(page(lines.map((line, i): Line => [line, 700 - i * 16])));

  it("are joined with no space where the PDF cut them", () => {
    const text = (...lines: string[]) => textOf(joined(...lines).blocks[0]!);
    expect(text("港口的清", "晨很安静，", "海鸥飞翔。")).toBe(
      "港口的清晨很安静，海鸥飞翔。",
    );
    expect(text("カモメが冷たい", "水面の上を飛ぶ")).toBe(
      "カモメが冷たい水面の上を飛ぶ",
    );
    expect(text("他说：“走吧。”", "然后离开")).toBe("他说：“走吧。”然后离开");
    // Korean has spaces, and so has a line that ends in Latin letters.
    expect(text("항구의 아침은", "매우 조용하다")).toBe(
      "항구의 아침은 매우 조용하다",
    );
    expect(text("请使用 PDF", "tools here")).toBe("请使用 PDF tools here");
  });

  it("keep a link that runs over the cut, and the spaces a line has", () => {
    const input = page(
      [
        ["第一章 港口的清", 700],
        ["晨很安静", 684],
      ],
      {
        placeLinks: [
          [
            {
              text: "第一章 港口的清 晨很",
              top: 712,
              bottom: 680,
              to: at(712),
            },
          ],
        ],
      },
    );
    const doc = build(input);
    expect(doc.linkCount).toBe(1);
    expect(
      doc.blocks.flatMap((b) => ("inline" in b ? b.inline : [])),
    ).toContainEqual(
      expect.objectContaining({ text: "第一章 港口的清晨很", place: "b1" }),
    );
  });
});

async function pdf(
  pages: (Line[] | ((doc: PDFDocument) => void))[],
): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  for (const lines of pages) {
    if (typeof lines === "function") {
      lines(doc);
      continue;
    }
    const sheet = doc.addPage([720, 405]);
    for (const [text, y, size = 12, x = 57] of lines)
      sheet.drawText(text, { x, y, size, font });
  }
  return doc.save();
}
const readPdf = (bytes: Uint8Array) =>
  readForReflow(bytes, { pictures: false, removeRepeated: true }, legacy);

describe("lines that count the pages", () => {
  const deck = [1, 2, 3].map((n): Line[] => [
    [`Slide ${n} title`, 340, 32],
    ...["First", "Second", "Third", "Fourth"].map((word, i): Line => [
      `${word} point ${n}`,
      270 - i * 40,
      18,
      60,
    ]),
  ]);

  it("stay when they are a short page's title and points", async () => {
    const doc = build(await readPdf(await pdf(deck)));
    expect(doc.removedLineCount).toBe(0);
    const words = doc.blocks.map(textOf).join(" ").split(/\s+/);
    expect(words).toHaveLength(45);
    expect(doc.contents.map((entry) => entry.title)).toEqual([
      "Slide 1 title",
      "Slide 2 title",
      "Slide 3 title",
    ]);
  });

  it("still go when they are a header or a footer, on a full page or a short one", async () => {
    const body = (n: number, lines: number) =>
      Array.from({ length: lines }, (_, i): Line => [
        `Line ${"abcdefghij"[i]} of page text number ${"xyzw"[n]} goes here`,
        330 - i * 14,
      ]);
    const report = [1, 2, 3, 4].map((n, i): Line[] => [
      [`Annual report, page ${n}`, 380, 9],
      ...body(i, i === 3 ? 1 : 10),
      ["Harbour office", 42, 9],
      [`${n} of 4`, 30, 9],
    ]);
    const doc = build(await readPdf(await pdf(report)));
    expect(doc.removedLineCount).toBe(12);
    expect(doc.blocks.map(textOf).join(" ")).not.toMatch(/report|of 4|office/);
  });

  it("and PDF to Markdown's output is as it was", async () => {
    const { removedLineCount } = await pdfToMarkdown(
      await pdf(deck),
      {},
      legacy,
    );
    expect(removedLineCount).toBe(12);
  });
});

describe("what is missing is said", () => {
  const BANGLA = "src/tests/fixtures/bangla-text/chromium-noto-bengali.pdf";
  // INVERTED 2026-12-26, history kept. Until then this file from Chromium lost
  // 17 marks: what they are stands in the file, and it is read now.
  it("letters that the PDF names are not lost", async () => {
    const { losses } = await readPdf(new Uint8Array(readFileSync(BANGLA)));
    // (There is text: enough of it to be warned about the script.)
    expect(losses).toEqual({
      unreadLetters: 0,
      orderInDoubt: true,
      formAnswers: 0,
    });
  });

  it("letters with no letter in the PDF are counted", async () => {
    const bangla = await withoutNames(new Uint8Array(readFileSync(BANGLA)));
    const { losses } = await readPdf(bangla);
    expect(losses).toEqual({
      unreadLetters: 17,
      orderInDoubt: true,
      formAnswers: 0,
    });
    expect(lettersNote(losses)).toMatch(
      /^Some letters could not be read: 17 marks have no letter/,
    );
    // The same count reaches the page with the file.
    const result = await pdfToHtml(
      bangla,
      {
        sourceName: "a.pdf",
        pictures: false,
        pageMarks: false,
        removeRepeatedLines: true,
      },
      legacy,
    );
    expect(result.losses).toEqual(losses);
  });

  it("a doubt about the order is said without a missing letter, and plain text has none", async () => {
    const plain = (await readPdf(await pdf([[["Plain words", 300]]]))).losses;
    expect(lettersNote(plain)).toBeNull();
    expect(formAnswersNote(plain.formAnswers)).toBeNull();
    expect(lettersNote({ ...plain, orderInDoubt: true })).toMatch(
      /Check the text against the page/,
    );
  });

  // Until 2026-12-27 any Hebrew was in doubt, because the words of its lines
  // were: they are in order now, and what can be off is a vowel sign.
  it("Hebrew is in doubt with vowel signs alone", async () => {
    const doubt = async (line: string) =>
      (
        await readPdf(
          await rightToLeftPdf([linesFromRight([line, line, line, line])]),
        )
      ).losses.orderInDoubt;
    expect(await doubt("המחיר של כל שולחן הוא לפי הרשימה")).toBe(false);
    expect(await doubt("שָׁלוֹם לְכָל הַיְלָדִים")).toBe(true);
    expect(await doubt("السعر حسب القائمة المرفقة")).toBe(true);
  });

  it("the answers of a form are counted, and empty fields are not", async () => {
    const bytes = await pdf([
      [["Name", 300]],
      (doc) => {
        const sheet = doc.getPage(0);
        const form = doc.getForm();
        const box = (y: number) => ({ x: 200, y, width: 90, height: 18 });
        const name = form.createTextField("name");
        name.setText("Mary Whitcombe");
        name.addToPage(sheet, box(300));
        form.createTextField("empty").addToPage(sheet, box(270));
        const agree = form.createCheckBox("agree");
        agree.addToPage(sheet, box(240));
        agree.check();
        form.createCheckBox("not ticked").addToPage(sheet, box(210));
        const one = form.createRadioGroup("one of two");
        one.addOptionToPage("a", sheet, box(180));
        one.addOptionToPage("b", sheet, box(150));
        one.select("b");
      },
    ]);
    const { losses } = await readPdf(bytes);
    expect(losses.formAnswers).toBe(3);
    expect(formAnswersNote(3)).toMatch(/^3 answers filled in on this form are/);
  });
});
