// @native-canvas
import { describe, expect, it } from "vitest";
import {
  INDIC_FILES,
  INDIC_LINES,
  indicFile,
  type IndicFile,
} from "@/tests/indic-lines";
import { moved } from "@/tests/named-letters-page";
import { legacyReader } from "@/tests/redact-page";
import { isMarkerList, tablesOfPage } from "./pdf-to-markdown-tables";
import { pdfToMarkdown } from "./pdf-to-markdown-read";
import { extractPdfText, extractPdfTextItems, type TextItemLike } from "./text";

const table = (...rows: string[][]) => ({ rows });

describe("isMarkerList: a list the detector read as two columns", () => {
  it("is a list when the first column holds only markers (and hanging-line blanks)", () => {
    // The shape PR #287's CI caught on the e2e proof's notes.pdf.
    expect(
      isMarkerList(
        table(
          ["•", "First bullet item"],
          ["•", "Second bullet item wraps onto a"],
          ["", "hanging line."],
        ),
      ),
    ).toBe(true);
    for (const markers of [
      ["1.", "2.", "3."],
      ["1)", "2)"],
      ["(a)", "(b)"],
      ["a.", "b."],
      ["i.", "ii.", "iv."],
      ["–", "–"],
      ["-", "*", "+"],
      ["◦", "▪"],
    ]) {
      expect(
        isMarkerList(table(...markers.map((m) => [m, "text"]))),
        markers.join(" "),
      ).toBe(true);
    }
  });

  it("keeps a real table: a first column of words, plain numbers, or mixed cells", () => {
    expect(
      isMarkerList(table(["Ref", "Payee"], ["A-1", "Acme"], ["A-2", "Beta"])),
    ).toBe(false);
    // Rank numbers without a dot or bracket are data, not list markers.
    expect(isMarkerList(table(["1", "Dhaka"], ["2", "Chattogram"]))).toBe(
      false,
    );
    // One marker-looking cell among data does not make a list.
    expect(isMarkerList(table(["•", "x"], ["Total", "9"]))).toBe(false);
    // An empty first column is not a list either (nothing marks an item).
    expect(isMarkerList(table(["", "a"], ["", "b"]))).toBe(false);
  });
});

/** Three columns on three lines; the first cell is one word in two parts. */
describe("a word in two parts, with a letter that was called a space between", () => {
  const item = (str: string, x: number, width: number, y: number) => ({
    str,
    width,
    height: str ? 10 : 0,
    transform: [10, 0, 0, 10, x, y],
  });
  /** The end of a line, which has no width in pdf.js and is on the next one. */
  const end = (y: number) => ({ ...item("", 50, 0, y - 20), hasEOL: true });
  const page = (bridge: string) =>
    [700, 680, 660].flatMap((y) => [
      item("ক", 50, 5, y),
      item(bridge, 55, 14, y),
      item("োন", 69, 10, y),
      item(" ", 79, 121, y),
      item("নাম", 200, 20, y),
      item(" ", 220, 130, y),
      item("মোট", 350, 20, y),
      end(y),
    ]);
  const rows = (items: TextItemLike[]) =>
    tablesOfPage(items, 1).map((table) => table.rows);

  it("is one word in one cell", () => {
    const row = ["কোন", "নাম", "মোট"];
    expect(rows(page(""))).toEqual([[row, row, row]]);
  });

  it("but a space is a space", () => {
    expect(rows(page(" "))[0]![0]!.join("|")).not.toContain("কোন");
  });

  it("and the last letter of a line is not joined to the next line", () => {
    const items = [700, 680, 660].flatMap((y) => [
      item("নাম", 50, 20, y),
      item(" ", 70, 130, y),
      item("মোট", 200, 20, y),
      item("", 220, 5, y),
      end(y),
    ]);
    const row = ["নাম", "মোট"];
    expect(rows(items)).toEqual([[row, row, row]]);
  });

  it("and a letter without a width goes with the piece beside it", () => {
    const items = [700, 680, 660].flatMap((y) => [
      item("ক", 50, 9, y),
      item("ো", 59, 0, y),
      item(" ", 59, 141, y),
      item("ন", 200, 0, y),
      item(" ", 200, 150, y),
      item("মোট", 350, 20, y),
      end(y),
    ]);
    const row = ["কো", "ন", "মোট"];
    expect(rows(items)).toEqual([[row, row, row]]);
  });

  it("nor to a column on its left that is drawn after it", () => {
    const items = [700, 680, 660].flatMap((y) => [
      item("মোট", 350, 20, y),
      item("", 370, 9, y),
      item(" ", 379, 5, y),
      item("কোন", 50, 20, y),
      item(" ", 70, 130, y),
      item("নাম", 200, 20, y),
      end(y),
    ]);
    const row = ["কোন", "নাম", "মোট"];
    expect(rows(items)).toEqual([[row, row, row]]);
  });

  const tablesIn = async (name: IndicFile) => {
    const { pages } = await extractPdfTextItems(indicFile(name), legacyReader);
    return tablesOfPage(pages[0]!.named?.items ?? pages[0]!.drawn, 1);
  };

  it("lines of Telugu are no table", async () => {
    expect(await tablesIn("word-telugu")).toEqual([]);
  });

  it.each(["word-table-hindi", "word-table-sinhala"] as const)(
    "%s: a table from Word has its words in its cells",
    async (name) => {
      const [table, ...more] = await tablesIn(name);
      expect(more).toEqual([]);
      expect(table!.rows).toEqual(
        INDIC_LINES[name].map((line) => line.split(" ")),
      );
    },
  );
});

/**
 * The words of a table are those of the page's lines. Until 2026-12-27 a
 * table from Chrome had "श र्मा" in a cell, and "| మీ లే | ఖ |" was one too.
 */
describe("a table has the words that PDF to Text has", () => {
  const INDIC = /[\u0900-\u0dff]/u;
  /** The Markdown's rows as cells, without the line under the first. */
  const rowsOf = (markdown: string) =>
    markdown
      .split("\n")
      .filter((line) => line.startsWith("|") && !line.includes("---"))
      .map((line) =>
        line
          .slice(1, -1)
          .split("|")
          .map((cell) => cell.trim()),
      );
  const read = async (bytes: Uint8Array) => {
    // pdf.js takes the bytes it is given.
    const { text } = await extractPdfText(bytes.slice(), legacyReader);
    const { markdown } = await pdfToMarkdown(bytes.slice(), {}, legacyReader);
    return { text, markdown, rows: rowsOf(markdown) };
  };

  it("in every file, and most tables are found", async () => {
    const cut: string[] = [];
    const found: string[] = [];
    for (const name of INDIC_FILES) {
      const { text, rows } = await read(indicFile(name));
      const words = new Set(text.split(/\s+/));
      if (rows.length > 0) found.push(name);
      for (const word of rows.flat().flatMap((cell) => cell.split(/\s+/)))
        if (INDIC.test(word) && !words.has(word)) cut.push(`${name}: ${word}`);
    }
    expect(cut).toEqual([]);
    expect(found).toEqual(
      expect.arrayContaining([
        "word-table-hindi",
        "word-table-sinhala",
        "chrome-table-hindi",
        "chrome-table-kannada",
        "chrome-table-sinhala",
        "excel-c4",
      ]),
    );
  }, 60_000);

  it.each(["hindi", "kannada", "sinhala"] as const)(
    "chrome-table-%s: the table, and the prose under it as prose",
    async (language) => {
      const name = `chrome-table-${language}` as const;
      const { rows, markdown } = await read(indicFile(name));
      const lines = INDIC_LINES[name];
      expect(rows).toEqual(lines.slice(0, -2).map((line) => line.split(" ")));
      expect(markdown).toContain(lines.slice(-2).join(" "));
    },
  );

  it.each([
    "word-hindi",
    "word-tamil",
    "word-telugu",
    "word-bengali",
    // Earlier the lines of this one were three rows of four cells.
    "word-kannada-names",
    "chrome-hindi",
    "writer-tamil",
  ] as const)("%s: prose is no table", async (name) => {
    const { rows, markdown } = await read(indicFile(name));
    expect(rows).toEqual([]);
    expect(markdown).toMatch(INDIC);
  });

  it("and a page that is upside down is no table with its columns turned", async () => {
    const bytes = indicFile("chrome-table-hindi");
    const { rows, markdown } = await read(
      await moved(bytes, [-1, 0, 0, -1, 420, 300], [420, 300]),
    );
    expect(rows).toEqual([]);
    for (const line of INDIC_LINES["chrome-table-hindi"])
      for (const word of line.split(" ")) expect(markdown).toContain(word);
  });
});

/** Cells on three lines, each `[text, x, width]`. */
describe("a word whose parts the table has in another way than the line", () => {
  const LINES = [700, 680, 660];
  const read = (...cells: [string, number, number][]) =>
    tablesOfPage(
      LINES.flatMap((y) =>
        cells.map(([str, x, width], i) => ({
          str,
          width,
          height: str.trim() ? 10 : 0,
          transform: [10, 0, 0, 10, x, y],
          hasEOL: i === cells.length - 1,
        })),
      ),
      1,
    ).map((table) => table.rows[0]);

  it("is put together again when its parts are in one cell", () => {
    // They are from left to right here, and the line has them as they are read.
    expect(
      read(["কৃষ্ণ", 53, 20], ["ন", 50, 2], [" ", 73, 127], ["১২", 200, 10]),
    ).toEqual([["কৃষ্ণন", "১২"]]);
  });

  it("is one word where Chrome draws a letter of it by itself (since 2026-12-28)", () => {
    // Until then a cell had "\u0436 \u04d9 \u043d\u0435".
    const word: [string, number, number][] = [
      ["\u0436", 50, 6],
      ["\u04d9", 56, 5],
      ["\u043d\u0435", 61, 10],
    ];
    expect(read(...word, [" ", 71, 129], ["12", 200, 10])).toEqual([
      ["\u0436\u04d9\u043d\u0435", "12"],
    ]);
    expect(
      read(["Vi", 50, 10], ["\u1ec7", 60, 5], ["t", 65, 4], ["12", 200, 10]),
    ).toEqual([["Vi\u1ec7t", "12"]]);
    // CONTROL: beside a gap it is a word, of one letter or not.
    expect(
      read(["\u043d\u0435", 50, 10], ["\u04d9", 64, 5], ["12", 200, 10]),
    ).toEqual([["\u043d\u0435 \u04d9", "12"]]);
  });

  it("two words of the same letters stay what they are", () => {
    expect(
      read(
        ["নদী", 50, 15],
        [" ", 65, 85],
        ["দীন", 150, 15],
        [" ", 165, 85],
        ["১২", 250, 10],
      ),
    ).toEqual([["নদী", "দীন", "১২"]]);
  });

  it("is no table when its parts are in two cells", () => {
    expect(
      read(["কো", 50, 10], ["ন", 200, 10], [" ", 210, 90], ["১২", 300, 10]),
    ).toEqual([]);
    expect(
      read(
        ["কো", 50, 10],
        [" ", 60, 140],
        ["ন", 200, 10],
        [" ", 210, 90],
        ["১২", 300, 10],
      ),
    ).toEqual([["কো", "ন", "১২"]]);
  });

  it("also when that part is a word on another line of the page", () => {
    const line = (y: number, cells: [string, number, number][]) =>
      cells.map(([str, x, width], i) => ({
        str,
        width,
        height: 10,
        transform: [10, 0, 0, 10, x, y],
        hasEOL: i === cells.length - 1,
      }));
    const table = LINES.flatMap((y) =>
      line(y, [
        ["কো", 50, 10],
        ["ন", 200, 10],
        [" ", 210, 90],
        ["১২", 300, 10],
      ]),
    );
    const prose = line(300, [["কো ন", 50, 20]]);
    expect(tablesOfPage([...table, ...prose], 1)).toEqual([]);
  });

  it("a bracket between two words of a line parts them too", () => {
    expect(
      read(
        ["নাম", 50, 15],
        ["(কোন)", 200, 20],
        [" ", 220, 80],
        ["১২", 300, 10],
      ),
    ).toEqual([["নাম", "(কোন)", "১২"]]);
  });

  it("and a page in no such script is read as it was", () => {
    // Letters that touch are joined for the scripts above, not for others.
    expect(read(["א", 50, 10], ["ב", 60, 10], ["12", 200, 10])).toEqual([
      ["א ב", "12"],
    ]);
  });
});
