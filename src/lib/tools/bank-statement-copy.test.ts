// @native-canvas
// @vitest-environment node
/**
 * Bank Statement to Excel's page says what the engine does with a statement
 * (audit catalogue-missing-tools#11, 2026-12-26). Each claim is a sentence of
 * the page and a run of the REAL engine that makes it true: the pages of the
 * six layouts, or rows holding the very cells the sentence names. A claim the
 * page stops making is red too, so none of the runs is about nothing.
 */
import JSZip from "jszip";
import { describe, expect, it } from "vitest";
import {
  STATEMENT_OTHER_SHEET_NAME,
  STATEMENT_SHEET_NAME,
} from "@/lib/jobs/extract-tables-options";
import { getToolContent } from "@/lib/tools/content";
import { readWorkbookSheets } from "@/lib/workers/ooxml/workbook-read";
import {
  placeTablesOnPage,
  type PdfLayoutPage,
} from "@/lib/workers/table-extract/detect";
import { runTableExtract } from "@/lib/workers/table-extract/engine";
import {
  statementSheet,
  type StatementSheet,
} from "@/lib/workers/table-extract/statement";
import { gridPage, statementPages } from "@/tests/fixtures/statement-layouts";

const content = getToolContent("bank-statement-to-excel")!;
/** Every string of the page, in order. */
function strings(value: unknown): string[] {
  if (typeof value === "string") return [value];
  if (value && typeof value === "object")
    return Object.values(value).flatMap(strings);
  return [];
}
const PAGE = strings(content).join("\n");

const HEAD = ["Date", "Description", "Debit", "Credit", "Balance"];
const read = (pages: readonly PdfLayoutPage[]) =>
  statementSheet(pages.map(placeTablesOnPage))!;
/** One page of payments under Date, Description, Debit, Credit, Balance. */
const one = (...rows: string[][]) => read([gridPage([HEAD, ...rows])]);
const value = (sheet: StatementSheet, text: string) => {
  const cells = sheet.rows.flat().filter((cell) => cell.text === text);
  expect(cells.length, `"${text}" is a cell`).toBeGreaterThan(0);
  return cells[0]!.number?.value ?? "text";
};
/** `text` as a debit beside a plain second payment. */
const debit = (text: string, beside = "13.75") =>
  value(
    one(
      ["01 Jan 2026", "SHOP", text],
      ["02 Jan 2026", "CAFE", beside],
      ["03 Jan 2026", "KIOSK", beside],
    ),
    text,
  );
/** Dates of three payments, as stored. */
const dates = (...list: string[]) => {
  const sheet = one(...list.map((d) => [d, "SHOP", "10.00"]));
  return list.map((d) => value(sheet, d));
};

const CLAIMS: readonly {
  says: string;
  holds: () => void | Promise<void>;
}[] = [
  {
    says: "It joins the pages and prints the headings once.",
    holds: async () => {
      const sheet = read(await statementPages("wrapped"));
      const heads = sheet.rows.filter((row) => row[0]?.text === "Date");
      expect(heads).toHaveLength(1);
      expect(sheet.found.payments).toBe(11);
    },
  },
  {
    says: "It puts a description of several lines back in one cell.",
    holds: async () => {
      const cells = read(await statementPages("wrapped")).rows.flat();
      expect(cells.map((c) => c.text)).toContain(
        "CARD PAYMENT TO CITY SUPERSTORE 4417 LEEDS GB ON 31 DEC",
      );
    },
  },
  {
    says: "It reads amounts such as 1.234,56-, (45.00) and 1,234.56 CR as numbers.",
    holds: () => {
      expect(debit("1.234,56-", "13,75")).toBe("-1234.56");
      expect(debit("(45.00)")).toBe("-45.00");
      const balances = one(
        ["01 Jan 2026", "SHOP", "", "", "1,234.56 CR"],
        ["02 Jan 2026", "CAFE", "", "", "10.00 DR"],
      );
      expect(value(balances, "1,234.56 CR")).toBe("1234.56");
      expect(value(balances, "10.00 DR")).toBe("-10.00");
    },
  },
  {
    says: "it adds up the payments and tells you which rows do not match.",
    holds: () => {
      const sheet = one(
        ["01 Jan 2026", "OPENING", "", "", "100.00"],
        ["02 Jan 2026", "SHOP", "10.00", "", "90.00"],
        ["03 Jan 2026", "CAFE", "10.00", "", "79.00"],
      );
      expect(sheet.found.balanceWrongRows).toEqual([4]);
    },
  },
  {
    says: "Sections such as Purchases, Payments and Fees keep their names, each above its own payments.",
    holds: async () => {
      const first = read(await statementPages("card")).rows.map(
        (row) => row[0]?.text ?? "",
      );
      const at = ["Payments", "Purchases", "Fees"].map((name) =>
        first.findIndex((text) => text.startsWith(name)),
      );
      expect(at.every((i) => i >= 0)).toBe(true);
    },
  },
  {
    says: "Amounts written as 2.310,45 or 1,25,000.00 become numbers too.",
    holds: () => {
      expect(debit("2.310,45", "13,75")).toBe("2310.45");
      expect(debit("1,25,000.00")).toBe("125000.00");
    },
  },
  {
    says: "A date with no year or a year of two figures, such as 03.01. or 05/01/26, stays text.",
    holds: () => {
      expect(dates("03.01.", "04.01.")).toEqual(["text", "text"]);
      expect(dates("05/01/26", "16/01/26")).toEqual(["text", "text"]);
    },
  },
  {
    says: "So does 05/01/2026, unless another date in the statement shows if the day or the month comes first.",
    holds: () => {
      expect(dates("05/01/2026", "06/01/2026")).toEqual(["text", "text"]);
      expect(dates("05/01/2026", "16/01/2026")).toEqual(["46027", "46038"]);
      expect(dates("05/01/2026", "05/16/2026")).toEqual(["46143", "46158"]);
    },
  },
  {
    says: "An amount stays text when the statement writes amounts in two ways that do not fit together, or when only some amounts in a column carry CR or DR.",
    holds: () => {
      expect(debit("12,50")).toBe("text");
      const some = one(
        ["01 Jan 2026", "SHOP", "", "", "100.00"],
        ["02 Jan 2026", "CAFE", "", "", "45.00 CR"],
        ["03 Jan 2026", "KIOSK", "", "", "20.00"],
      );
      expect(value(some, "45.00 CR")).toBe("text");
    },
  },
  {
    says: "the CSV file holds them as printed, such as 1.234,56- or 1,234.56 CR.",
    holds: async () => {
      const csv = async (amount: string, balance: string) => {
        const run = await runTableExtract(
          new Uint8Array([1]),
          {
            extractLayout: async () => ({
              pageCount: 1,
              pages: [
                gridPage([
                  HEAD,
                  ["01 Jan 2026", "SHOP", amount, "", balance],
                  ["02 Jan 2026", "CAFE", amount, "", balance],
                ]),
              ],
            }),
            tesseractPages: async () => new Set<number>(),
          },
          undefined,
          { statement: true },
        );
        if (!run.ok) throw new Error(run.kind);
        const zip = await JSZip.loadAsync(run.output);
        return zip.file("tables.csv")!.async("string");
      };
      expect(await csv("1.234,56-", "10,00")).toContain('"1.234,56-"');
      expect(await csv("1.00", "1,234.56 CR")).toContain('"1,234.56 CR"');
    },
  },
  {
    says: "and a line of text printed under a payment can join its description.",
    holds: () => {
      const sheet = one(
        ["01 Jan 2026", "SHOP", "10.00", "", "90.00"],
        ["", "Direct debits"],
        ["02 Jan 2026", "GYM", "5.00", "", "85.00"],
      );
      expect(sheet.rows[1]![1]!.text).toBe("SHOP Direct debits");
    },
  },
  {
    says: "In a debit or credit column the heading already says which way the money went, so a marked amount there stays text.",
    holds: () => {
      expect(debit("10.00 DR", "11.00 DR")).toBe("text");
    },
  },
  {
    says: "Without those, the result says that the payments could not be checked.",
    holds: async () => {
      const card = read(await statementPages("card"));
      expect(card.found.balanceChecked).toBe(0);
      const with_ = read(await statementPages("wrapped"));
      expect(with_.found.balanceChecked).toBe(with_.found.payments);
    },
  },
  {
    says: `A table without a date beside each amount goes on a second sheet, “${STATEMENT_OTHER_SHEET_NAME}”, unless it clearly goes on from the payments before it; the payments are on “${STATEMENT_SHEET_NAME}”.`,
    holds: async () => {
      const pages = [
        gridPage([
          HEAD,
          ["01 Jan 2026", "SHOP", "10.00", "", "90.00"],
          ["02 Jan 2026", "CAFE", "4.00", "", "86.00"],
        ]),
        gridPage(
          [
            ["Account", "Interest rate"],
            ["Current", "0.10%"],
            ["Savings", "2.40%"],
          ],
          { pageNumber: 2 },
        ),
      ];
      const run = await runTableExtract(
        new Uint8Array([1]),
        {
          extractLayout: async () => ({ pageCount: 2, pages }),
          tesseractPages: async () => new Set<number>(),
        },
        undefined,
        { statement: true },
      );
      if (!run.ok) throw new Error(run.kind);
      const zip = await JSZip.loadAsync(run.output);
      const book = await zip.file("tables.xlsx")!.async("uint8array");
      expect((await readWorkbookSheets(book)).map((s) => s.name)).toEqual([
        STATEMENT_SHEET_NAME,
        STATEMENT_OTHER_SHEET_NAME,
      ]);
      const on = read([
        pages[0]!,
        gridPage(
          [
            ["", "BUS", "5.00", "", "81.00"],
            ["", "TRAM", "5.00", "", "76.00"],
          ],
          { pageNumber: 2 },
        ),
      ]);
      expect(on.found).toMatchObject({ payments: 4, otherTables: 0 });
    },
  },
];

describe("Bank Statement to Excel's page", () => {
  it.each(CLAIMS.map((c) => [c.says, c] as const))(
    "%s",
    async (says, claim) => {
      expect(PAGE).toContain(says);
      await claim.holds();
    },
  );

  it("every amount and date the page shows as an example is in a claim", () => {
    // The other direction: an example nobody runs could be wrong for ever.
    const example =
      /\(\d[\d.,]*\)|\d[\d.,]*[.,]\d\d(?:-| [CD]R)?|\d\d\/\d\d\/(?:\d{4}|\d\d)|\d\d\.\d\d\.|\d\d JAN/g;
    const shown = [...PAGE.matchAll(example)].map((m) => m[0]);
    expect(new Set(shown).size).toBeGreaterThanOrEqual(8);
    const run = CLAIMS.map((c) => c.says).join("\n");
    expect(shown.filter((text) => !run.includes(text))).toEqual([]);
  });
});
