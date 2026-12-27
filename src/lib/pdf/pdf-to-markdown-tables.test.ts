// @native-canvas
import { describe, expect, it } from "vitest";
import { INDIC_LINES, indicFile, type IndicFile } from "@/tests/indic-lines";
import { legacyReader } from "@/tests/redact-page";
import { isMarkerList, tablesOfPage } from "./pdf-to-markdown-tables";
import { extractPdfTextItems } from "./text";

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
  const page = (bridge: string) =>
    [700, 680, 660].flatMap((y) => [
      item("ক", 50, 5, y),
      item(bridge, 55, 14, y),
      item("োন", 69, 10, y),
      item("নাম", 200, 20, y),
      item("মোট", 350, 20, y),
      // The end of the line, which has no width in pdf.js.
      item("", 50, 0, y - 20),
    ]);
  const rows = (items: ReturnType<typeof page>) =>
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
      item("মোট", 200, 20, y),
      item("", 220, 5, y),
    ]);
    const row = ["নাম", "মোট"];
    expect(rows(items)).toEqual([[row, row, row]]);
  });

  it("and a letter without a width goes with the piece beside it", () => {
    const items = [700, 680, 660].flatMap((y) => [
      item("ক", 50, 9, y),
      item("ো", 59, 0, y),
      item("ন", 200, 0, y),
      item("মোট", 350, 20, y),
    ]);
    const row = ["কো", "ন", "মোট"];
    expect(rows(items)).toEqual([[row, row, row]]);
  });

  it("nor to a column on its left that is drawn after it", () => {
    const items = [700, 680, 660].flatMap((y) => [
      item("মোট", 350, 20, y),
      item("", 370, 9, y),
      item("কোন", 50, 20, y),
      item("নাম", 200, 20, y),
    ]);
    const row = ["কোন", "নাম", "মোট"];
    expect(rows(items)).toEqual([[row, row, row]]);
  });

  const tablesIn = async (name: IndicFile) => {
    const { pages } = await extractPdfTextItems(indicFile(name), legacyReader);
    return tablesOfPage(pages[0]!.named?.items ?? pages[0]!.drawn, 1);
  };

  it("a word that is drawn in three parts from right to left is in its order", async () => {
    const cells = (await tablesIn("word-kannada-names")).flatMap((t) =>
      t.rows.flat(),
    );
    expect(cells).toContain("ವಿದ್ಯಾರ್ಥಿಗಳು");
  });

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
