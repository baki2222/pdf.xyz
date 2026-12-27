// @vitest-environment node
// @native-canvas
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  linesFromRight,
  rightToLeftPdf,
  tableFromRight,
  type DrawnAs,
  type RightCell,
} from "@/tests/right-to-left-page";
import { LINE_LETTERS, readingItems } from "./right-to-left";
import { inReadingOrder } from "./shaped-text";
import {
  extractPdfText,
  extractPdfTextItems,
  textItemsToPlainText,
  type PdfTextReader,
  type TextItemLike,
} from "./text";

/**
 * Pages that are read from the right, in the order they were typed
 * (`./right-to-left`). Until 2026-12-27 each tool wrote the pieces of a line
 * as the file draws them: "35.50426.00" for two cells, and a sentence with a
 * number in it in three parts.
 */
const legacy = (() =>
  import("pdfjs-dist/legacy/build/pdf.mjs")) as unknown as PdfTextReader;
const read = async (pdf: Uint8Array) =>
  (await extractPdfText(pdf, legacy)).text;
const linesOf = async (cells: readonly RightCell[], as?: DrawnAs) =>
  (await read(await rightToLeftPdf([cells], as)))
    .split("\n")
    .map((l) => l.trim());
const flat = (text: string) => text.normalize("NFC").replace(/\s+/g, " ");

describe("pages that real programs made", () => {
  const DIR = "src/tests/fixtures/right-to-left-items";
  type Recorded = [string, string, number[], number, number, string, 0 | 1];
  const pages = readdirSync(DIR)
    .filter((file) => file.endsWith(".jsonl"))
    .map((file) => {
      const [page, ...items] = readFileSync(path.join(DIR, file), "utf8")
        .trim()
        .split("\n")
        .map((line) => JSON.parse(line) as unknown);
      const { from, named, typed } = page as {
        from: string;
        named: boolean;
        typed: string[];
      };
      return {
        file,
        from,
        named,
        typed: typed.map(flat),
        items: (items as Recorded[]).map(
          ([
            str,
            dir,
            transform,
            width,
            height,
            fontName,
            end,
          ]): TextItemLike => ({
            str,
            dir,
            transform,
            width,
            height,
            fontName,
            hasEOL: end === 1,
          }),
        ),
      };
    });

  it("are of three programs, and most were wrong as drawn", () => {
    expect(pages.length).toBeGreaterThanOrEqual(12);
    expect(new Set(pages.map(({ from }) => from.split(/[ ,]/)[0]))).toEqual(
      new Set(["Chrome", "Word", "pdf-lib"]),
    );
    const all = pages.flatMap(({ typed }) => typed).length;
    const before = pages.flatMap(({ items, typed }) => {
      const text = flat(textItemsToPlainText(items));
      return typed.filter((paragraph) => text.includes(paragraph));
    }).length;
    expect(all).toBeGreaterThan(60);
    expect(before).toBeLessThan(all / 4);
  });

  it.each(pages.map((page) => [page.file, page] as const))(
    "%s: every paragraph and row as it was typed, in order",
    (_, { items, named, typed }) => {
      const text = flat(textItemsToPlainText(readingItems(items, named)));
      let at = 0;
      for (const paragraph of typed) {
        const found = text.indexOf(paragraph, at);
        expect(
          found,
          `${paragraph}\nafter ${at} in\n${text}`,
        ).toBeGreaterThanOrEqual(at);
        at = found + paragraph.length;
      }
    },
  );
});

describe.each(["words", "letters", "line"] as const)(
  "a line drawn by %s",
  (as) => {
    it.each([
      "הפגישה עם הלקוח נקבעה ליום 15/01/2027 בשעה 10:30 בבוקר.",
      "سعر الورقة 1,250.00 ريالا (مع الضريبة 15%) قبل 2026.",
      "טלפון: 03-5551234, או info@example.org בכל שעה.",
      "اشترينا جهاز Dell Latitude 5540 من المتجر اليوم.",
      "سنة ۱۴۰۵ كانت أطول من سنة ۱۴۰۴ بيوم.",
      "קראנו את העמוד, סגרנו (כמעט) הכול; ומה עכשיו?",
    ])("%s", async (typed) => {
      expect(await linesOf(linesFromRight([typed]), as)).toEqual([typed]);
    });

    it("a table has the rightmost cell first, and each amount alone", async () => {
      const rows = [
        ["פריט", "כמות", "מחיר"],
        ["שולחן", "3", "35.50"],
        ["כיסא נוח", "12", "-426.00"],
        ["מדף", "7", "1,200.00"],
      ];
      expect(await linesOf(tableFromRight(rows), as)).toEqual(
        rows.map((row) => row.join(" ")),
      );
    });
  },
);

describe("what a line is", () => {
  const HEBREW = "המחיר של כל שולחן הוא לפי הרשימה";

  it("an English line on such a page stays as it is, and its name in Hebrew too", async () => {
    const page = await rightToLeftPdf([
      [
        ...linesFromRight([HEBREW, HEBREW]),
        {
          text: "The meeting starts at 9:15 on Monday.",
          right: 50,
          y: 700,
          fromLeft: true,
        },
        // "The report by חברת אופק is ready", with the name as it is drawn.
        {
          text: "The report by קפוא תרבח is ready",
          right: 50,
          y: 660,
          fromLeft: true,
        },
      ],
    ]);
    expect((await read(page)).split("\n").slice(2)).toEqual([
      "The meeting starts at 9:15 on Monday.",
      "The report by חברת אופק is ready",
    ]);
  });

  it("an Arabic name in an English document does not turn the page", async () => {
    const page = await rightToLeftPdf([
      [
        { text: "Invoice for the office", right: 50, y: 780, fromLeft: true },
        { text: "Name", right: 50, y: 740, fromLeft: true },
        { text: "Total", right: 300, y: 740, fromLeft: true },
        { text: "רוא", right: 50, y: 720, fromLeft: true },
        { text: "12.50", right: 300, y: 720, fromLeft: true },
      ],
    ]);
    const { pages } = await extractPdfTextItems(page, legacy);
    expect(
      textItemsToPlainText(readingItems([...pages[0]!.drawn])).split("\n"),
    ).toEqual(["Invoice for the office", "Name Total", "אור 12.50"]);
  });

  // A program draws the column that is read first first, in any language, and
  // `./text` goes by that. This holds that a line is not read across both.
  it("two columns of prose stay two, the right one first", async () => {
    const column = (name: string, right: number) =>
      linesFromRight(
        Array.from(
          { length: 8 },
          (_, i) => `${name} שורה מספר ${i + 1} של הטור הארוך`,
        ),
        { right },
      );
    const text = await read(
      await rightToLeftPdf([[...column("ימין", 545), ...column("שמאל", 270)]]),
    );
    const lines = text.split("\n");
    expect(lines.slice(0, 8).every((l) => l.startsWith("ימין"))).toBe(true);
    expect(lines.slice(8, 16).every((l) => l.startsWith("שמאל"))).toBe(true);
  });

  it("a date that a program drew in parts from the right keeps its order", () => {
    // Word: "15" at the right, and the rest to its left.
    const item = (str: string, x: number, width: number, dir = "ltr") => ({
      str,
      dir,
      transform: [12, 0, 0, 12, x, 700],
      width,
      height: 12,
      fontName: "F",
      hasEOL: false,
    });
    const items = [
      item("تاريخ الدفع", 440, 60, "rtl"),
      item(" ", 436, 4),
      item("15", 422, 13),
      item("/", 418, 4),
      item("01", 404, 13),
      item("/", 400, 4),
      item("2027", 374, 26),
    ];
    expect(textItemsToPlainText(readingItems(items))).toBe(
      "تاريخ الدفع 15/01/2027",
    );
    // The same date in one piece is as it stands.
    expect(
      textItemsToPlainText(
        readingItems([...items.slice(0, 2), item("15/01/2027", 374, 60)]),
      ),
    ).toBe("تاريخ الدفع 15/01/2027");
  });

  it("text drawn twice for bold is there once", async () => {
    // Each word, and then the same a hair to its left.
    const word = (text: string, right: number) =>
      [right, right - 0.4].map((at) => ({ text, right: at, y: 780 }));
    expect(
      await linesOf([...word("כותרת", 545), ...word("מודגשת", 500)]),
    ).toEqual(["כותרת מודגשת"]);
  });
});

describe("where a letter is", () => {
  it("an item says where it was drawn, and stands where it is read", async () => {
    const pdf = await rightToLeftPdf([
      tableFromRight([
        ["פריט", "מחיר"],
        ["שולחן", "35.50"],
      ]),
    ]);
    const { pages } = await extractPdfTextItems(pdf, legacy);
    const items = await inReadingOrder([...pages[0]!.drawn], false);
    const of = (str: string) => items.find((i) => i.str === str)!;
    const [name, price] = [of("שולחן"), of("35.50")];
    // Mirrored: the first column has the smaller x.
    expect(Number((name.transform as number[])[4])).toBeLessThan(
      Number((price.transform as number[])[4]),
    );
    // On the page it is the other way round.
    expect(name.place!.left).toBeGreaterThan(price.place!.left);
    expect(name.place!.centers).toHaveLength(5);
    // From the right: the first letter read has the greatest x.
    expect(name.place!.centers[0]!).toBeGreaterThan(name.place!.centers[4]!);
  });
});

describe("a page without a letter from the right", () => {
  const files = ["src", "e2e"].flatMap((root) =>
    readdirSync(root, { recursive: true, encoding: "utf8" })
      .filter((f) => f.endsWith(".pdf"))
      .map((f) => path.join(root, f)),
  );

  it("is not touched, in any PDF of the repository", async () => {
    let same = 0;
    const read = new Set<string>();
    for (const file of files) {
      const found = await extractPdfTextItems(
        new Uint8Array(readFileSync(file)),
        legacy,
      ).catch(() => null);
      for (const page of found?.pages ?? []) {
        const items = page.named?.items ?? page.drawn;
        let loaded = false;
        const out = await inReadingOrder(items, false, () => {
          loaded = true;
          return import("./right-to-left");
        });
        // The very same list, and the code for it is not even fetched.
        if (out === items) {
          same += 1;
          expect(loaded).toBe(false);
        } else read.add(path.basename(file));
      }
    }
    expect(files.length).toBeGreaterThan(150);
    expect(same).toBeGreaterThan(200);
    expect([...read].sort()).toEqual(["chrome-mixed.pdf", "hebrew.pdf"]);
  }, 120_000);

  it("nor is turned text, or a line that is too long to be one", () => {
    const item = (str: string, transform: number[]) => ({
      str,
      dir: "rtl",
      transform,
      width: 50,
      height: 12,
      fontName: "F",
      hasEOL: true,
    });
    const turned = [item("שלום לכם", [0, 12, -12, 0, 100, 100])];
    expect(readingItems(turned)).toBe(turned);
    const long = [item("א".repeat(LINE_LETTERS + 1), [12, 0, 0, 12, 50, 700])];
    expect(readingItems(long).map((i) => i.str)).toEqual(
      long.map((i) => i.str),
    );
  });
});
