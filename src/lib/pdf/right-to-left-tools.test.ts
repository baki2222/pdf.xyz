// @vitest-environment node
// @native-canvas
import JSZip from "jszip";
import { PDFDocument, PDFName, PDFString } from "pdf-lib";
import { beforeAll, describe, expect, it } from "vitest";
import {
  linesFromRight,
  rightToLeftPdf,
  tableFromRight,
  type DrawnAs,
  type RightCell,
} from "@/tests/right-to-left-page";
import { rangeText, runCompareViewChain } from "@/tests/compare-view-chain";
import { pdfToEpub } from "./pdf-to-epub";
import { pdfToHtml } from "./pdf-to-html";
import { pdfToMarkdown } from "./pdf-to-markdown-read";
import { extractPdfText, type PdfTextReader } from "./text";

/**
 * One page from the right through the tools that write it (2026-12-27): PDF to
 * Text, Markdown, HTML and EPUB, and the page view of Compare PDF.
 */
const legacy = (() =>
  import("pdfjs-dist/legacy/build/pdf.mjs")) as unknown as PdfTextReader;

const ROWS = [
  ["פריט", "כמות", "מחיר"],
  ["שולחן", "3", "35.50"],
  ["כיסא נוח", "12", "-426.00"],
  ["Desk lamp", "7", "1,200.00"],
];
const PROSE = [
  "הפגישה עם הלקוח נקבעה ליום 15/01/2027 בשעה 10:30 בבוקר, והוא",
  "ביקש שנתקשר אליו לטלפון 03-5551234 לפני כן.",
];
const invoice = (as?: DrawnAs) =>
  rightToLeftPdf(
    [
      [
        ...linesFromRight(["חשבונית מס"], { size: 24, y: 800 }),
        ...linesFromRight(PROSE, { y: 750 }),
        ...tableFromRight(ROWS, { y: 690 }),
        ...linesFromRight(["\u2022 בדיקת המנוע", "\u2022 ניקוי המחסן"], {
          y: 560,
        }),
      ],
    ],
    as,
  );

describe.each(["words", "line"] as const)("an invoice drawn by %s", (as) => {
  let pdf: Uint8Array;
  beforeAll(async () => {
    pdf = await invoice(as);
  });

  it("PDF to Text: rows from the right, one space at a cell", async () => {
    const { text } = await extractPdfText(pdf.slice(), legacy);
    expect(text.split("\n").map((l) => l.trim())).toEqual([
      "חשבונית מס",
      ...PROSE,
      ...ROWS.map((row) => row.join(" ")),
      "\u2022 בדיקת המנוע",
      "\u2022 ניקוי המחסן",
    ]);
  });

  it("PDF to Markdown: the rightmost column first", async () => {
    const { markdown } = await pdfToMarkdown(
      pdf.slice(),
      { sourceName: "a.pdf" },
      legacy,
    );
    expect(markdown).toContain("# חשבונית מס");
    expect(markdown).toContain(PROSE.join(" "));
    for (const row of ROWS)
      expect(markdown.replace(/\\/g, "")).toContain(`| ${row.join(" | ")} |`);
    expect(markdown).toContain("- בדיקת המנוע\n- ניקוי המחסן");
  });

  it("PDF to HTML: each part says its direction, and numbers are kept", async () => {
    const { preview } = await pdfToHtml(
      pdf.slice(),
      {
        sourceName: "a.pdf",
        pictures: false,
        pageMarks: false,
        removeRepeatedLines: true,
      },
      legacy,
    );
    const html = preview!;
    expect(html).toContain('<html lang="he">');
    expect(html).toMatch(/<h\d id="\w+" dir="rtl">חשבונית מס<\/h\d>/);
    expect(html).toContain('<p dir="rtl">הפגישה');
    expect(html).toContain('<bdi dir="ltr">03-5551234</bdi>');
    expect(html).toContain('<div class="table" dir="rtl"><table dir="rtl">');
    expect(html).toContain('<td><bdi dir="ltr">-426.00</bdi></td>');
    expect(html).toContain('<td><bdi dir="ltr">Desk lamp</bdi></td>');
    expect(html).toContain('<ul dir="rtl">\n<li dir="rtl">בדיקת המנוע</li>');
    // A date is whole in any line, and is not wrapped.
    expect(html).toContain("ליום 15/01/2027 בשעה");
  });

  it("PDF to EPUB: the same, and pages that turn the other way", async () => {
    const { file } = await pdfToEpub(
      pdf.slice(),
      {
        sourceName: "a.pdf",
        title: "חשבונית",
        author: "",
        language: "",
        pictures: false,
        removeRepeatedLines: true,
      },
      legacy,
    );
    const zip = await JSZip.loadAsync(await file!.arrayBuffer());
    const read = (name: string) => zip.file(`EPUB/${name}`)!.async("string");
    const opf = await read("package.opf");
    expect(opf).toContain("<dc:language>he</dc:language>");
    expect(opf).toContain('<spine page-progression-direction="rtl">');
    expect(await read("nav.xhtml")).toContain('<ol dir="rtl">');
    expect(await read("chapter-001.xhtml")).toContain('<table dir="rtl">');
  });
});

describe("what stays as it was", () => {
  it("a language that the person picked, and a page from the left", async () => {
    const zipOf = async (pdf: Uint8Array, language: string) => {
      const { file } = await pdfToEpub(
        pdf,
        {
          sourceName: "a.pdf",
          title: "x",
          author: "",
          language,
          pictures: false,
          removeRepeatedLines: true,
        },
        legacy,
      );
      return (await JSZip.loadAsync(await file!.arrayBuffer()))
        .file("EPUB/package.opf")!
        .async("string");
    };
    expect(await zipOf(await invoice(), "yi")).toContain(
      "<dc:language>yi</dc:language>",
    );
    const english = await rightToLeftPdf([
      [{ text: "An English page.", right: 50, y: 700, fromLeft: true }],
    ]);
    const opf = await zipOf(english, "");
    expect(opf).toContain("<dc:language>und</dc:language>");
    expect(opf).toContain("<spine>");
  });
});

describe("lines that run the other way than their page", () => {
  it("English paragraphs that are marked by an indent stay two", async () => {
    // Set to both edges, as a book is: the indent alone parts them. ("the "
    // is 20 points wide, so a line without it ends where the others do.)
    const line = "the tenant pays the rent on the first day of each month";
    const english: [string, number][] = [
      [line.slice(4), 80],
      [line, 60],
      [line, 60],
      [line.slice(4), 80],
      [line, 60],
      [line, 60],
    ];
    const { markdown } = await pdfToMarkdown(
      await rightToLeftPdf([
        [
          ...linesFromRight(Array.from({ length: 6 }, () => PROSE[0]!)),
          ...english.map(([text, right], i) => ({
            text,
            right,
            y: 640 - i * 16,
            fromLeft: true,
          })),
        ],
      ]),
      { sourceName: "a.pdf" },
      legacy,
    );
    const lines = english.map(([text]) => text);
    expect(markdown).toContain(
      `${lines.slice(0, 3).join(" ")}\n\n${lines.slice(3).join(" ")}`,
    );
  });

  it("a Hebrew name in an English table does not turn the table", async () => {
    const row = (cells: string[], y: number): RightCell[] =>
      cells.map((text, i) =>
        /[a-z0-9]/i.test(text)
          ? { text, right: 60 + i * 150, y, fromLeft: true }
          : { text, right: 100 + i * 150, y },
      );
    const { preview } = await pdfToHtml(
      await rightToLeftPdf([
        [
          ...row(["Name", "Town", "Amount"], 700),
          ...row(["Mary", "Leeds", "120.50"], 678),
          ...row(["משה", "Haifa", "75.00"], 656),
          ...row(["John", "York", "19.90"], 634),
        ],
      ]),
      {
        sourceName: "a.pdf",
        pictures: false,
        pageMarks: false,
        removeRepeatedLines: true,
      },
      legacy,
    );
    const html = preview!;
    expect(html).toMatch(/<table>/);
    expect(html).not.toMatch(/<table[^>]*dir="rtl"/);
    expect(html.indexOf("Name</")).toBeLessThan(html.indexOf("Amount</"));
  });
});

describe("a link on such a page", () => {
  it("has the words that stand under it on the page", async () => {
    const doc = await PDFDocument.load(
      await rightToLeftPdf([
        linesFromRight(["נא לקרוא את התנאים לפני החתימה"], { y: 700 }),
      ]),
    );
    const { pages } = await import("./text").then(async (m) =>
      m.extractPdfTextItems(await doc.save(), legacy),
    );
    const word = pages[0]!.drawn.find((i) => i.str === "לקרוא")!;
    const [, , , , x, y] = word.transform as number[];
    doc.getPage(0).node.set(
      PDFName.of("Annots"),
      doc.context.obj([
        {
          Type: "Annot",
          Subtype: "Link",
          Rect: [x!, y! - 2, x! + Number(word.width), y! + 10],
          A: { S: "URI", URI: PDFString.of("https://example.org/terms") },
        },
      ]),
    );
    const { markdown } = await pdfToMarkdown(
      await doc.save(),
      { sourceName: "a.pdf" },
      legacy,
    );
    expect(markdown).toContain(
      "נא [לקרוא](https://example.org/terms) את התנאים לפני החתימה",
    );
  });
});

describe("Compare PDF's page view", () => {
  const LINES = [
    "ההסכם נחתם ביום 15/01/2027 בעיר חיפה.",
    "המחיר הוא 850.00 שקלים לכל חודש.",
    "ההסכם בתוקף לשנה אחת בלבד.",
  ];
  const pair = async (left: string[], right: string[]) =>
    runCompareViewChain(
      await rightToLeftPdf([linesFromRight(left)]),
      await rightToLeftPdf([linesFromRight(right)]),
    );

  // Before the lines were in reading order the two readings were one text.
  // Now a line is found by its letters: without that, no change of such a
  // page has a mark, and every one is "could not be placed".
  it("marks the changed number on both pages", async () => {
    const changed = LINES.map((l) => l.replace("850.00", "975.25"));
    const { pages } = await pair(LINES, changed);
    const marks = pages.map(({ side, text, placement }) => ({
      side,
      flagged: placement.flagged.length,
      changed: placement.lines
        .flatMap((l) => l.segments)
        .filter((s) => s.kind !== "line")
        .map((s) => rangeText(text, s.ranges)),
      line: placement.lines
        .flatMap((l) => l.segments)
        .map((s) => rangeText(text, s.ranges))
        .join(""),
    }));
    // CHANGED 2026-12-28 (history kept): "850" and "00" were two marks, with
    // the dot between them as an unchanged part. A number is one word now.
    expect(marks.map(({ changed }) => changed)).toEqual([
      ["850.00"],
      ["975.25"],
    ]);
    expect(marks.every(({ flagged }) => flagged === 0)).toBe(true);
    // The rest of the line is outlined, and no other line is.
    expect(marks[0]!.line).toContain("שקלים");
    expect(marks[0]!.line).not.toContain("חיפה");
  });

  it("does not guess between two lines of the same letters", async () => {
    const twice = [LINES[0]!, LINES[1]!, LINES[1]!];
    const { pages } = await pair(twice, [LINES[0]!, LINES[1]!]);
    const left = pages.find(({ side }) => side === "left")!;
    expect(left.placement.lines).toEqual([]);
    expect(left.placement.flagged).toHaveLength(1);
  });
});
