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
import { flat, recordedPages } from "@/tests/right-to-left-items";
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

describe("pages that real programs made", () => {
  const pages = recordedPages();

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

/**
 * What pdf.js gives for shapes that programs draw, one rule at a time. An
 * item is its text, its left edge and its width, in letters of 12 points. Each
 * was cut out of a page that Word, LibreOffice or Chrome made.
 */
describe("the places of a line's pieces", () => {
  type Piece = [str: string, x: number, width: number, y?: number];
  const RIGHT = /[\u0590-\u08ff]/;
  const itemsOf = (pieces: readonly Piece[]): TextItemLike[] =>
    pieces.map(([str, x, width, y = 700]) => ({
      str,
      dir: RIGHT.test(str) ? "rtl" : "ltr",
      transform: [12, 0, 0, 12, x, y],
      width,
      height: 12,
      fontName: "F",
      hasEOL: str === "",
    }));
  const readAs = (pieces: readonly Piece[], named = false) =>
    textItemsToPlainText(readingItems(itemsOf(pieces), named));

  it("a vowel sign with a place of its own is in its letter", () => {
    expect(
      readAs([
        ["ב", 107, 6],
        ["\u05b8", 109, 0],
        ["א", 100, 6],
      ]).normalize("NFC"),
    ).toBe("ב\u05b8א");
  });

  it("a comma of another font goes into the gap that was left for it", () => {
    expect(
      readAs([
        ["שלום עולם", 100, 60],
        [",", 129, 3],
      ]),
    ).toBe("שלום, עולם");
  });

  it("the pieces of a line are read by place, not as they were drawn", () => {
    const drawn: Piece[] = [
      ["של כל", 100, 30],
      ["המחיר", 135, 30],
      ["שולחן", 60, 35],
    ];
    expect(readAs(drawn)).toBe("המחיר של כל שולחן");
  });

  it("a small gap is a space, unless the file names each letter", () => {
    const pieces: Piece[] = [
      ["שלום", 122, 20],
      ["לכם", 100, 20.2],
    ];
    expect(readAs(pieces)).toBe("שלום לכם");
    expect(readAs(pieces, true)).toBe("שלוםלכם");
  });

  it("a space of the file's own is one, however small its place", () => {
    const words = (between: Piece[]): Piece[] => [
      ["שלום", 121, 20],
      ...between,
      ["לכם", 100, 20.5],
    ];
    expect(readAs(words([[" ", 120.5, 0.5]]))).toBe("שלום לכם");
    expect(readAs(words([]))).toBe("שלוםלכם");
  });

  it("a space at the end of a piece counts where the pieces hold theirs", () => {
    const joined: Piece[] = [
      ["שלום ", 120, 20],
      ["לכם ", 100, 20],
    ];
    expect(readAs(joined)).toBe("שלום לכם");
    // Here each such piece has a gap after it as well, so one without a gap
    // is no end of a word.
    expect(
      readAs([
        ["שלום ", 180, 20],
        ["לכם ", 155, 20],
        ["יל ", 138, 12],
        ["דים ", 126, 12],
        ["טובים", 100, 21],
      ]),
    ).toBe("שלום לכם ילדים טובים");
  });

  it("the wide gaps of a justified line do not make cells of it", () => {
    const words = ["אחת", "שתיים", "שלוש", "ארבע", "חמש"];
    const line = (gap: number) =>
      readingItems(
        itemsOf(words.map((w, i) => [w, 500 - i * (30 + gap), 30] as Piece)),
      ).filter((item) => item.str === " ").length;
    // 1.5 em between all of them: one line, and no cell is parted.
    expect(line(18)).toBe(0);
    expect(line(30)).toBe(4);
  });

  it("a line of only an address reads as its paragraph does", () => {
    const lines: Piece[] = [
      ["אפשר לפנות אלינו בכל שעה של היום, לפי הכתובת", 100, 300],
      ["", 100, 0],
      ["www.example.org", 300, 100, 686],
      ["(", 294, 5, 686],
      ["", 100, 0, 686],
    ];
    // The bracket at the left end is the line's last sign, and opens nothing.
    expect(readAs(lines).trim().split("\n")[1]).toBe("www.example.org)");
  });

  it("a full stop that was drawn at the wrong end is at the end", () => {
    expect(
      readAs([
        ["המחיר סופי", 100, 60],
        [".", 160, 3],
      ]),
    ).toBe("המחיר סופי.");
  });

  it("two columns with lines at two heights are not one line", () => {
    const row = (right: string, left: string): Piece[] => [
      [right, 300, 200],
      [left, 60, 200, 692],
    ];
    expect(
      readAs(row("זה הטור הימני של העמוד", "וזה הטור השמאלי של העמוד")).split(
        "\n",
      ),
    ).toEqual(["זה הטור הימני של העמוד", "וזה הטור השמאלי של העמוד"]);
    // A row of a table may have a cell a little lower as well.
    expect(readAs(row("שולחן משרדי", "35.50"))).toBe("שולחן משרדי 35.50");
  });

  it("slanted text stays as it is", () => {
    const [item] = itemsOf([["שלום לכם", 100, 60]]);
    const slanted = [{ ...item!, transform: [10, 6, -6, 10, 100, 100] }];
    expect(readingItems(slanted)).toBe(slanted);
  });

  it("English lines on an English page with a name in Hebrew are the same items", () => {
    const items = itemsOf([
      ["Name of the person", 100, 90],
      ["", 100, 0],
      ["Mr", 100, 14, 680],
      ["כהן", 118, 20, 680],
      ["", 100, 0, 680],
    ]);
    const read = readingItems(items);
    expect(read[0]).toBe(items[0]);
    expect(read[1]).toBe(items[1]);
    expect(textItemsToPlainText(read).trim()).toBe(
      "Name of the person\nMr כהן",
    );
  });

  it("a sign that is drawn by itself, with a place, leaves no gap", () => {
    const pieces: Piece[] = [
      ["ול", 106, 12],
      ["של", 88, 12],
    ];
    const items = itemsOf(pieces);
    expect(textItemsToPlainText(readingItems(items))).toBe("ול של");
    const sign = { ...itemsOf([["", 100, 6]])[0]!, hasEOL: false };
    expect(
      textItemsToPlainText(readingItems([items[0]!, sign, items[1]!])),
    ).toBe("ולשל");
    // A file that names its letters has named that one with a letter beside
    // it: what is left of it is the space of the page.
    expect(
      textItemsToPlainText(readingItems([items[0]!, sign, items[1]!], true)),
    ).toBe("ול של");
  });

  // Two patterns took minutes for such lines. What holds this is the suite's
  // own time limit, not a number of its own.
  it.each([
    ["signs", "\u05b8"],
    ["spaces", " "],
    ["brackets", "("],
    ["digits and dashes", "1-"],
  ])("lines with as many %s as a line may have are read in time", (_, sign) => {
    const long = `ש${sign.repeat((LINE_LETTERS - 10) / sign.length)}ל`;
    const lines = Array.from({ length: 20 }, (__, i): Piece[] => [
      [long, 100, 400, 700 - i * 12],
      ["", 100, 0, 700 - i * 12],
    ]).flat();
    expect(readAs(lines).trim().split("\n")).toHaveLength(20);
  });

  it("a letter without a width is as wide as one", () => {
    const pieces: Piece[] = [
      ["ב", 105, 6],
      ["א", 100, 0],
    ];
    expect(readAs(pieces)).toBe("בא");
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
