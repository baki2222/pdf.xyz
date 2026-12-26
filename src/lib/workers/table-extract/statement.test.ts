// @native-canvas
// @vitest-environment node
/**
 * A bank statement as one sheet (`./statement`, audit
 * catalogue-missing-tools#11). Six layouts of whole pages
 * (`@/tests/fixtures/statement-layouts`) and, below them, the small cases
 * where a statement proves too little: there the cell must keep its text.
 */
import { createHash } from "node:crypto";
import JSZip from "jszip";
import { describe, expect, it } from "vitest";
import { readXlsxSheet } from "@/lib/workers/ooxml/sheet-read";
import { readWorkbookSheets } from "@/lib/workers/ooxml/workbook-read";
import {
  capturedHtmlSha256,
  STATEMENT_DRAWN,
  STATEMENT_HTML,
  type StatementLayout,
  statementPages,
} from "@/tests/fixtures/statement-layouts";
import { shownDate } from "@/tests/shown-date";
import { placeTablesOnPage, type PdfLayoutPage } from "./detect";
import { runTableExtract, combineTables } from "./engine";
import { parseCsvGrid } from "./options-proof";
import { statementSheet, type StatementSheet } from "./statement";

const LAYOUTS = [
  ...Object.keys(STATEMENT_HTML),
  ...Object.keys(STATEMENT_DRAWN),
] as StatementLayout[];

const read = (pages: readonly PdfLayoutPage[]) =>
  statementSheet(pages.map(placeTablesOnPage));
const layout = async (name: StatementLayout): Promise<StatementSheet> =>
  read(await statementPages(name))!;
const texts = (sheet: StatementSheet) =>
  sheet.rows.map((row) => row.map((cell) => cell.text));
/** The stored value of each cell that has this printed text. */
const value = (sheet: StatementSheet | null, text: string) => {
  const cells = sheet!.rows.flat().filter((cell) => cell.text === text);
  expect(cells.length, `"${text}" is a cell`).toBeGreaterThan(0);
  return cells[0]!.number?.value ?? "text";
};

const CHAR = 5;
/**
 * A page of rows printed on a grid: a column starting with `>` in `heads` is
 * set flush right. A row of one string is a line at the left edge.
 */
function page(
  rows: readonly (readonly string[] | string)[],
  { pageNumber = 1, right = [2, 3, 4], edges = [40, 130, 380, 460, 560] } = {},
): PdfLayoutPage {
  const items = rows.flatMap((row, r) =>
    (typeof row === "string" ? [row] : row).flatMap((text, c) => {
      const flush = typeof row !== "string" && right.includes(c);
      let x = flush ? edges[c]! - text.length * CHAR : edges[c]!;
      return text.split(" ").flatMap((word) => {
        const item = {
          text: word,
          x,
          y: 760 - 14 * r,
          width: word.length * CHAR,
          height: 9,
        };
        x += (word.length + 0.6) * CHAR;
        return word ? [item] : [];
      });
    }),
  );
  return { pageNumber, width: 612, height: 792, items };
}
const HEAD = ["Date", "Description", "Debit", "Credit", "Balance"];
const one = (...rows: (readonly string[] | string)[]) =>
  read([page([HEAD, ...rows])]);

describe("six statements, printed and read", () => {
  it("the captured words are of today's HTML", () => {
    for (const name of Object.keys(
      STATEMENT_HTML,
    ) as (keyof typeof STATEMENT_HTML)[])
      expect(
        createHash("sha256").update(STATEMENT_HTML[name]()).digest("hex"),
        name,
      ).toBe(capturedHtmlSha256(name));
  });

  it("three pages, wrapped descriptions: one row a payment, one heading row", async () => {
    const sheet = await layout("wrapped");
    expect(texts(sheet)).toEqual([
      ["Date", "Description", "Money out", "Money in", "Balance"],
      ["01 Jan 2026", "Balance brought forward", "", "", "2,410.17"],
      [
        "02 Jan 2026",
        "ACME TRADING LTD SALARY JAN",
        "",
        "1,950.00",
        "4,360.17",
      ],
      [
        "",
        "CARD PAYMENT TO CITY SUPERSTORE 4417 LEEDS GB ON 31 DEC",
        "86.40",
        "",
        "4,273.77",
      ],
      [
        "",
        "DIRECT DEBIT TO GREEN ENERGY REFERENCE 00412-77 FIRST PAYMENT",
        "112.00",
        "",
        "4,161.77",
      ],
      ["05 Jan 2026", "RENT 14 MILL LANE", "1,150.00", "", "3,011.77"],
      [
        "07 Jan 2026",
        "TRANSFER FROM S AHMED MOBILE 07700 900123",
        "",
        "45.00",
        "3,056.77",
      ],
      ["", "Balance carried forward", "", "", "3,056.77"],
      ["", "Balance brought forward", "", "", "3,056.77"],
      ["09 Jan 2026", "CASH MACHINE 0417 HIGH STREET", "60.00", "", "2,996.77"],
      ["12 Jan 2026", "REFUND ONLINE BOOKSHOP", "", "6.99", "3,003.76"],
      ["15 Jan 2026", "INTEREST", "", "1.12", "3,004.88"],
      [
        "",
        "CARD PAYMENT TO PHARMACY PLUS 4417 LEEDS GB ON 14 JAN",
        "18.75",
        "",
        "2,986.13",
      ],
      ["", "Balance carried forward", "", "", "2,986.13"],
      ["", "Balance brought forward", "", "", "2,986.13"],
      [
        "22 Jan 2026",
        "INSURANCE PREMIUM POLICY 88-1204",
        "42.00",
        "",
        "2,944.13",
      ],
      ["28 Jan 2026", "RESTAURANT THE OLD MILL", "23.40", "", "2,920.73"],
      ["31 Jan 2026", "Closing balance", "", "", "2,920.73"],
    ]);
    expect(sheet.found).toMatchObject({ payments: 11, balanceChecked: 11 });
  });

  it("a decimal comma, a minus after the amount, dates with no year", async () => {
    const sheet = await layout("german");
    expect(value(sheet, "1.234,56-")).toBe("-1234.56");
    expect(value(sheet, "2.950,00")).toBe("2950.00");
    expect(value(sheet, "19,99")).toBe("19.99");
    // No year is printed on the row, so none is made up.
    expect(value(sheet, "03.01.")).toBe("text");
    expect(sheet.found).toMatchObject({ amountsAsText: 0, datesAsText: 14 });
    expect(texts(sheet)[3]).toEqual([
      "03.01.",
      "03.01.",
      "MIETE HAUSVERWALTUNG NORD OBJEKT 14",
      "1.234,56-",
    ]);
  });

  it("headings over two lines, Cr and Dr, lakh amounts, day before month", async () => {
    const sheet = await layout("lakh");
    expect(texts(sheet)[0]).toEqual([
      "Date",
      "Narration",
      "Chq/Ref Number",
      "Withdrawal Amount",
      "Deposit Amount",
      "Closing Balance",
    ]);
    expect(
      sheet.rows.filter((r) => /Number/.test(r[2]?.text ?? "")),
    ).toHaveLength(1);
    expect(value(sheet, "1,25,000.00 Cr")).toBe("125000.00");
    expect(value(sheet, "8,482.50 Dr")).toBe("-8482.50");
    // A reference is not an amount, whatever it is made of.
    expect(value(sheet, "771204")).toBe("text");
    const date = sheet.rows[2]![0]!;
    expect(shownDate(date.number!.value, date.number!.format)).toBe(
      "05/01/2026",
    );
    expect(sheet.found).toMatchObject({ balanceChecked: 5, balanceWrong: 0 });
  });

  it("sections keep their names, and the heading row printed over a name is found", async () => {
    const sheet = await layout("card");
    const rows = texts(sheet);
    expect(rows[0]).toEqual(["Payments and credits"]);
    expect(rows[1]).toEqual(["Date", "Description", "Amount"]);
    expect(rows.filter((r) => r.length === 1).flat()).toEqual([
      "Payments and credits",
      "Purchases",
      "Fees",
    ]);
    // Page 2 goes on under Purchases, with no heading row of its own.
    const at = rows.findIndex((r) => r[1]?.startsWith("RESTAURANT"));
    expect(rows[at - 1]?.[1]).toBe("PHARMACY PLUS");
    expect(value(sheet, "(450.00)")).toBe("-450.00");
  });

  it("CR and DR in every row of a column give the sign", async () => {
    const sheet = await layout("suffix");
    expect(value(sheet, "1,950.00 CR")).toBe("1950.00");
    expect(value(sheet, "350.00 DR")).toBe("-350.00");
    expect(value(sheet, "114.90 DR")).toBe("-114.90");
    expect(sheet.found).toMatchObject({ balanceChecked: 5, balanceWrong: 0 });
  });

  it("amounts beside the last line of a description", async () => {
    const sheet = await layout("lastline");
    expect(texts(sheet)[3]).toEqual([
      "04 Jan 2026",
      "Card purchase City Superstore card 4417",
      "35.20",
      "",
      "984.80",
    ]);
    // Another heading row is another table: nothing says they are one.
    expect(texts(sheet)[5]).toEqual([]);
    expect(texts(sheet)[6]).toEqual([
      ...HEAD.slice(0, 1),
      "Details",
      ...HEAD.slice(2, 4),
      "Balance GBP",
    ]);
  });

  it.each(LAYOUTS)(
    "%s: every printed word of its tables is in the sheet",
    async (name) => {
      const pages = await statementPages(name);
      const words = (rows: readonly (readonly string[])[]) =>
        rows.flat().join(" ").split(/\s+/).filter(Boolean).sort();
      const sheet = read(pages)!;
      const had = words(
        combineTables(pages.flatMap((p) => placeTablesOnPage(p).tables)),
      );
      const has = words([...texts(sheet)]);
      // Only repeated headings may go, and they are still there once.
      const left = [...has];
      const gone = had.filter((w) => {
        const i = left.indexOf(w);
        if (i >= 0) left.splice(i, 1);
        return i < 0;
      });
      expect(had.length).toBeGreaterThan(20);
      expect(gone.filter((w) => /\d/.test(w))).toEqual([]);
      expect(gone.filter((w) => !has.includes(w))).toEqual([]);
    },
  );
});

describe("what one statement cannot prove stays text", () => {
  const row = (date: string, debit: string, balance = "") => [
    date,
    "SHOP",
    debit,
    "",
    balance,
  ];

  it("a comma before two figures beside a point before two figures", () => {
    const mixed = one(row("01 Jan 2026", "12,50"), row("02 Jan 2026", "13.75"));
    expect(value(mixed, "12,50")).toBe("text");
    expect(value(mixed, "13.75")).toBe("13.75");
    // The control: with nothing against it, the comma is the decimal mark.
    const comma = one(row("01 Jan 2026", "12,50"), row("02 Jan 2026", "13,75"));
    expect(value(comma, "12,50")).toBe("12.50");
  });

  it("three figures after the only mark", () => {
    const sheet = one(row("01 Jan 2026", "1.234"), row("02 Jan 2026", "1.500"));
    expect(value(sheet, "1.234")).toBe("text");
    const beside = one(
      row("01 Jan 2026", "1.234"),
      row("02 Jan 2026", "13,75"),
    );
    expect(value(beside, "1.234")).toBe("text");
    const point = one(row("01 Jan 2026", "1,234"), row("02 Jan 2026", "13.75"));
    expect(value(point, "1,234")).toBe("1234");
    expect(sheet!.found.amountsAsText).toBe(2);
  });

  it("a column where only some amounts say Cr", () => {
    const some = one(
      row("01 Jan 2026", "", "100.00"),
      row("02 Jan 2026", "", "45.00 Cr"),
      row("03 Jan 2026", "", "20.00"),
    );
    expect(value(some, "45.00 Cr")).toBe("text");
    const all = one(
      row("01 Jan 2026", "", "100.00 Cr"),
      row("02 Jan 2026", "", "45.00 Dr"),
      row("03 Jan 2026", "", "0.00"),
    );
    expect(value(all, "45.00 Dr")).toBe("-45.00");
    expect(value(all, "100.00 Cr")).toBe("100.00");
  });

  it("a Dr in a column headed Debit, which already says it", () => {
    const sheet = one(
      row("01 Jan 2026", "10.00 Dr"),
      row("02 Jan 2026", "11.00 Dr"),
    );
    expect(value(sheet, "10.00 Dr")).toBe("text");
  });

  it("the order of day and month, unless a date of the document settles it", () => {
    const dates = (...list: string[]) =>
      one(...list.map((d) => row(d, "10.00")));
    const open = dates("05/01/2026", "06/02/2026");
    expect(value(open, "05/01/2026")).toBe("text");
    const day = dates("05/01/2026", "16/01/2026");
    const month = dates("05/01/2026", "05/16/2026");
    expect(value(day, "05/01/2026")).toBe("46027"); // 5 January
    expect(value(month, "05/01/2026")).toBe("46143"); // 1 May
    const both = dates("16/01/2026", "05/16/2026");
    expect(value(both, "16/01/2026")).toBe("text");
  });

  it.each(["05/01/26", "05-Jan-26", "05 JAN", "05.01."])(
    "a year not printed in full: %s",
    (date) => {
      const sheet = one(row(date, "10.00"), row(date, "11.00"));
      expect(value(sheet, date)).toBe("text");
      expect(sheet!.found.datesAsText).toBe(2);
    },
  );
});

describe("which rows are one payment", () => {
  const pay = (date: string, what: string, debit = "10.00") => [
    date,
    what,
    debit,
  ];
  const label = (sheet: StatementSheet | null) =>
    texts(sheet!)
      .slice(1)
      .map((r) => r[1]);

  it("text at the top of a page, or under a balance, stays a row", () => {
    const sheet = read([
      page([
        HEAD,
        pay("01 Jan 2026", "SHOP"),
        ["", "LEEDS"],
        ["", "Balance carried forward", "", "", "90.00"],
      ]),
      page(
        [
          HEAD,
          ["", "a note of the bank"],
          pay("02 Jan 2026", "CAFE"),
          pay("03 Jan 2026", "BUS"),
        ],
        { pageNumber: 2 },
      ),
    ]);
    expect(label(sheet)).toEqual([
      "SHOP LEEDS",
      "Balance carried forward",
      "a note of the bank",
      "CAFE",
      "BUS",
    ]);
  });

  it("a line of text under a balance is not part of the balance line", () => {
    const sheet = one(
      ["01 Jan 2026", "Opening balance", "", "", "100.00"],
      ["", "a note of the bank"],
      pay("02 Jan 2026", "CAFE"),
      ["", "LEEDS"],
    );
    expect(label(sheet)).toEqual([
      "Opening balance",
      "a note of the bank",
      "CAFE LEEDS",
    ]);
  });

  it("a payment line under none of the columns is counted, not guessed into one", () => {
    const stray = page([
      HEAD,
      pay("01 Jan 2026", "SHOP"),
      pay("02 Jan 2026", "CAFE"),
      "Fees",
    ]);
    // Its amount stands between Debit and Credit, under neither.
    const y = 760 - 14 * 4;
    const word = (text: string, x: number) => ({
      text,
      x,
      y,
      width: text.length * CHAR,
      height: 9,
    });
    const line = (amountX: number) => [
      word("03/01/2026", 40),
      word("FEE", 130),
      word("25.00", amountX),
    ];
    const lost = read([{ ...stray, items: [...stray.items, ...line(388)] }]);
    expect(lost!.found.linesLeftOut).toBe(1);
    // The control: under Debit it is a payment like the others.
    const kept = read([{ ...stray, items: [...stray.items, ...line(355)] }]);
    expect(kept!.found).toMatchObject({ linesLeftOut: 0, payments: 3 });
  });

  it("a document that shows both ways round is left as printed", () => {
    const rows = [
      pay("01 Jan 2026", "SHOP"),
      ["", "LEEDS"],
      ["02 Jan 2026", "CARD PAYMENT"],
      ["", "CAFE", "4.00"],
    ];
    expect(label(one(...rows))).toEqual([
      "SHOP",
      "LEEDS",
      "CARD PAYMENT",
      "CAFE",
    ]);
    // The control: without the first way round, the second is read.
    expect(label(one(pay("01 Jan 2026", "SHOP"), ...rows.slice(2)))).toEqual([
      "SHOP",
      "CARD PAYMENT CAFE",
    ]);
  });

  it("a payment alone between two section names is not lost", () => {
    const sheet = one(
      pay("01 Jan 2026", "SHOP"),
      pay("02 Jan 2026", "CAFE"),
      "Fees",
      pay("03 Jan 2026", "LATE FEE", "25.00"),
      ["", "FOR JANUARY"],
      "Interest",
      pay("04 Jan 2026", "INTEREST", "1.10"),
      pay("05 Jan 2026", "MORE INTEREST", "1.20"),
    );
    expect(texts(sheet!)).toEqual([
      HEAD,
      ["01 Jan 2026", "SHOP", "10.00", "", ""],
      ["02 Jan 2026", "CAFE", "10.00", "", ""],
      [],
      ["Fees"],
      HEAD,
      ["03 Jan 2026", "LATE FEE FOR JANUARY", "25.00", "", ""],
      [],
      ["Interest"],
      HEAD,
      ["04 Jan 2026", "INTEREST", "1.10", "", ""],
      ["05 Jan 2026", "MORE INTEREST", "1.20", "", ""],
    ]);
  });
});

describe("the running balance", () => {
  const rows = [
    ["01 Jan 2026", "Opening balance", "", "", "100.00"],
    ["02 Jan 2026", "SHOP", "10.00", "", "90.00"],
    ["03 Jan 2026", "PAY", "", "50.00", "140.00"],
    ["04 Jan 2026", "CAFE", "4.00", "", "136.00"],
    ["05 Jan 2026", "BUS", "6.00", "", "130.00"],
  ];

  it("names the sheet row whose balance does not follow", () => {
    expect(one(...rows)!.found).toMatchObject({
      balanceChecked: 4,
      balanceWrong: 0,
    });
    // One amount misread: 10.00 for 19.00.
    const wrong = rows.map((r) =>
      r[1] === "SHOP" ? [r[0]!, r[1]!, "19.00", "", r[4]!] : r,
    );
    const sheet = one(...wrong)!;
    expect(sheet.found).toMatchObject({
      balanceChecked: 4,
      balanceWrong: 1,
      balanceWrongRows: [3],
    });
    expect(sheet.rows[3 - 1]![1]!.text).toBe("SHOP");
  });

  it("reads a statement printed newest first", () => {
    expect(one(...[...rows].reverse())!.found).toMatchObject({
      balanceChecked: 4,
      balanceWrong: 0,
    });
  });

  it("adds up the payments of a day when only the last has a balance", () => {
    const daily = rows.map((r) =>
      r[1] === "CAFE" ? [...r.slice(0, 4), ""] : r,
    );
    expect(one(...daily)!.found).toMatchObject({
      balanceChecked: 4,
      balanceWrong: 0,
    });
  });

  it("a line of totals moves nothing", () => {
    const totals = [
      ...rows,
      ["31 Jan 2026", "Total", "20.00", "50.00", "130.00"],
    ];
    const { found } = one(...totals)!;
    expect(found).toMatchObject({ payments: 4, balanceWrong: 0 });
  });

  it("says nothing when no column says which way a payment goes", () => {
    const heads = ["Date", "Description", "Amount", "", "Balance"];
    const plain = rows.map(([d, w, o, i, b]) => [d!, w!, o || i!, "", b!]);
    expect(read([page([heads, ...plain])])!.found).toMatchObject({
      balanceChecked: 0,
      balanceWrong: 0,
    });
  });
});

describe("the file", () => {
  const run = async (pages: PdfLayoutPage[], statement: boolean) =>
    runTableExtract(
      new Uint8Array([1]),
      {
        extractLayout: async () => ({ pageCount: pages.length, pages }),
        tesseractPages: async () => new Set<number>(),
      },
      undefined,
      { statement },
    );

  it("holds the transactions, and every other table on a second sheet", async () => {
    const summary = [
      ["Account", "Interest rate"],
      ["Current", "0.10%"],
      ["Savings", "2.40%"],
    ];
    const pages = [
      page([
        HEAD,
        ["01 Jan 2026", "SHOP", "10.00", "", "90.00"],
        ["02 Jan 2026", "CAFE", "4.00", "", "86.00"],
      ]),
      page(summary, { pageNumber: 2 }),
    ];
    const done = await run(pages, true);
    if (!done.ok) throw new Error(done.kind);
    const zip = await JSZip.loadAsync(done.output);
    expect(Object.keys(zip.files).sort()).toEqual([
      "tables.csv",
      "tables.xlsx",
    ]);
    const book = await zip.file("tables.xlsx")!.async("uint8array");
    const sheets = await readWorkbookSheets(book);
    expect(sheets.map((s) => s.name)).toEqual(["Transactions", "Other tables"]);
    expect(
      sheets[1]!.sheet.rows.map((r) => r.cells.map((c) => c.value)),
    ).toEqual(
      // The shared reader makes values of the rates, as in Extract Tables.
      [summary[0], ["Current", "0.001"], ["Savings", "0.024"]],
    );
    const first = await readXlsxSheet(book);
    expect(first.rows[1]!.cells.map((c) => [c.type, c.value])).toEqual([
      ["number", "46023"],
      ["text", "SHOP"],
      ["number", "10.00"],
      ["number", "90.00"],
    ]);
    const csv = parseCsvGrid(await zip.file("tables.csv")!.async("string"));
    expect(csv[1]).toEqual(["01 Jan 2026", "SHOP", "10.00", "", "90.00"]);
    expect(done.findings).toMatchObject({
      combined: true,
      statement: { payments: 2, otherTables: 1 },
    });
  });

  it("fails with its own reason when no table is a statement", async () => {
    const pages = [
      page([
        ["Account", "Interest rate"],
        ["Current", "0.10%"],
        ["Savings", "2.40%"],
      ]),
    ];
    expect(await run(pages, true)).toMatchObject({
      ok: false,
      kind: "no_statement",
    });
    // The control: the same pages without the setting give a file.
    expect(await run(pages, false)).toMatchObject({ ok: true });
  });
});
