// @vitest-environment node
/**
 * Where a statement's columns are (`./statement-grid`, 2026-12-26), read
 * through to the sheet: the shapes that broke the shared table finder on a
 * statement, and what each rule must not make of a page that proves less.
 */
import { describe, expect, it } from "vitest";
import { placeTablesOnPage, type PdfLayoutPage } from "./detect";
import { runTableExtract } from "./engine";
import { statementSheet } from "./statement";

const CHAR = 5;
const SPACE = 3;

/** One printed text: where it starts, or `[where it ends]`. */
type Printed = readonly [number | readonly [number], string];

/** Lines of text, `pitch` apart, or with `{ gap }` before one. */
function sheetOfPaper(
  lines: readonly (readonly Printed[] | { gap: number })[],
  { pageNumber = 1, pitch = 20 } = {},
): PdfLayoutPage {
  let y = 760;
  const items = lines.flatMap((line) => {
    if ("gap" in line) {
      y -= line.gap - pitch;
      return [];
    }
    const at = y;
    y -= pitch;
    return line.flatMap(([where, text]) => {
      const words = text.split(" ");
      const wide = text.replace(/ /g, "").length * CHAR;
      let x =
        typeof where === "number"
          ? where
          : where[0] - wide - (words.length - 1) * SPACE;
      return words.map((word) => {
        const item = {
          text: word,
          x,
          y: at,
          width: word.length * CHAR,
          height: 9,
        };
        x += item.width + SPACE;
        return item;
      });
    });
  });
  return { pageNumber, width: 612, height: 792, items };
}

const read = (...pages: PdfLayoutPage[]) =>
  statementSheet(pages.map(placeTablesOnPage));
const cells = (sheet: ReturnType<typeof read>) =>
  sheet!.rows.map((row) => row.map((cell) => cell.text));

const HEAD: readonly Printed[] = [
  [40, "Date"],
  [130, "Description"],
  [[380], "Debit"],
  [[460], "Credit"],
  [[560], "Balance"],
];
const row = (
  date: string,
  text: string,
  out: string,
  into: string,
  balance: string,
): Printed[] => [
  ...(date ? ([[40, date]] as Printed[]) : []),
  [130, text],
  ...(out ? ([[[380], out]] as Printed[]) : []),
  ...(into ? ([[[460], into]] as Printed[]) : []),
  ...(balance ? ([[[560], balance]] as Printed[]) : []),
];
const MONTH = [
  row("05/01/2026", "CARD SHOP", "10.00", "", "90.00"),
  row("06/01/2026", "TRANSFER", "", "25.00", "115.00"),
  row("07/01/2026", "RENT", "40.00", "", "75.00"),
];
// The first has no balance before it to follow from.
const MATCHES = { payments: 3, balanceChecked: 2, balanceWrong: 0 };

describe("one page", () => {
  it("control: a plain statement", () => {
    expect(read(sheetOfPaper([HEAD, ...MONTH]))!.found).toMatchObject(MATCHES);
  });

  it("the list of sums right above the payments is not part of them", () => {
    const sheet = read(
      sheetOfPaper([
        [
          [40, "Opening balance"],
          [[300], "100.00"],
        ],
        [
          [40, "Paid out"],
          [[300], "50.00"],
        ],
        [
          [40, "Paid in"],
          [[300], "25.00"],
        ],
        HEAD,
        ...MONTH,
      ]),
    );
    expect(sheet!.found).toMatchObject({ ...MATCHES, amountsAsText: 0 });
    expect(cells(sheet)[0]).toEqual([
      "Date",
      "Description",
      "Debit",
      "Credit",
      "Balance",
    ]);
    // Not in the sheet, and not lost: they are among the other tables.
    expect(JSON.stringify(sheet!.other)).toContain("Opening balance");
  });

  it("columns one space apart are still columns", () => {
    const tight = (date: string, balance: string, text: string, out: string) =>
      [
        [40, date],
        [[137], balance],
        [140, text],
        [[460], out],
      ] satisfies Printed[];
    const sheet = read(
      sheetOfPaper([
        [
          [40, "Date"],
          [[137], "Balance"],
          [140, "Description"],
          [[460], "Amount"],
        ],
        tight("05/01/2026", "48,977.60", "CARD SHOP", "-10.00"),
        tight("06/01/2026", "49,002.60", "TRANSFER", "25.00"),
        tight("07/01/2026", "48,962.60", "RENT", "-40.00"),
      ]),
    );
    expect(cells(sheet)[1]).toEqual([
      "05/01/2026",
      "48,977.60",
      "CARD SHOP",
      "-10.00",
    ]);
    expect(sheet!.found).toMatchObject({
      payments: 3,
      balanceChecked: 2,
      balanceWrong: 0,
    });
  });

  it("a space that a few short descriptions share is no column", () => {
    const wide = (n: number, a: string, b: string) =>
      [
        [40, `0${n}/01/2026`],
        [130, a],
        [165, b],
        [[460], "-10.00"],
        [[560], `${100 - 10 * n}.00`],
      ] satisfies Printed[];
    const sheet = read(
      sheetOfPaper([
        [
          [40, "Date"],
          [130, "Description"],
          [[460], "Amount"],
          [[560], "Balance"],
        ],
        wide(1, "RENT", "MAY"),
        wide(2, "CARD", "SHOP"),
        wide(3, "FEE", "BANK"),
        [
          [40, "04/01/2026"],
          [130, "TRANSFER TO SAVINGS"],
          [[460], "-10.00"],
          [[560], "60.00"],
        ],
      ]),
    );
    expect(cells(sheet)[1]).toEqual([
      "01/01/2026",
      "RENT MAY",
      "-10.00",
      "90.00",
    ]);
    expect(sheet!.found).toMatchObject({ payments: 4, balanceWrong: 0 });
  });

  it("a heading names a column that no payment fills", () => {
    const sheet = read(
      sheetOfPaper([
        HEAD,
        row("05/01/2026", "CARD SHOP", "10.00", "", "90.00"),
        row("07/01/2026", "RENT", "40.00", "", "50.00"),
      ]),
    );
    expect(cells(sheet)).toEqual([
      ["Date", "Description", "Debit", "Credit", "Balance"],
      ["05/01/2026", "CARD SHOP", "10.00", "", "90.00"],
      ["07/01/2026", "RENT", "40.00", "", "50.00"],
    ]);
  });

  it("two headings over two lines: one payment stands under its own", () => {
    const sheet = read(
      sheetOfPaper([
        [
          [40, "Date"],
          [130, "Description"],
          [340, "Money"],
          [430, "Money"],
          [[560], "Balance"],
        ],
        { gap: 10 },
        [
          [340, "out"],
          [430, "in"],
        ],
        row("05/01/2026", "TRANSFER", "", "25.00", "115.00"),
        row("06/01/2026", "TRANSFER", "", "5.00", "120.00"),
      ]),
    );
    expect(cells(sheet).slice(0, 2)).toEqual([
      ["Date", "Description", "Money out", "Money in", "Balance"],
      ["05/01/2026", "TRANSFER", "", "25.00", "115.00"],
    ]);
  });

  it("a letter with one date beside one amount is no statement", () => {
    expect(
      read(
        sheetOfPaper([
          [[40, "Dear customer"]],
          [
            [40, "05/01/2026"],
            [300, "your fee is"],
            [[460], "10.00"],
          ],
          [[40, "Kind regards"]],
        ]),
      ),
    ).toBeNull();
  });

  it("a table of rates under the payments changes none of them", () => {
    const comma = (text: string) => text.replace(".00", ",00");
    const sheet = read(
      sheetOfPaper([
        HEAD,
        ...MONTH.map((line) =>
          line.map(([x, t], i): Printed => [x, i > 1 ? comma(t) : t]),
        ),
        { gap: 30 },
        [
          [40, "Balance"],
          [130, "Rate from"],
          [[380], "Gross rate"],
        ],
        [
          [40, "Up to 1,000"],
          [130, "01/01/2026"],
          [[380], "1.50"],
        ],
        [
          [40, "Above"],
          [130, "01/02/2026"],
          [[380], "2.25"],
        ],
      ]),
    );
    expect(sheet!.found).toMatchObject({
      payments: 3,
      amountsAsText: 0,
      otherTables: 1,
    });
    expect(cells(sheet).flat()).not.toContain("1.50");
  });

  it("a statement is found where the shared finder sees no table", async () => {
    const layout = sheetOfPaper([
      [
        [40, "05/01/2026"],
        [93, "CARD SHOP"],
        [[165], "10.00"],
      ],
      [
        [40, "06/01/2026"],
        [93, "TRANSFER"],
        [[165], "25.00"],
      ],
    ]);
    expect(placeTablesOnPage(layout).tables).toEqual([]);
    const run = (statement: boolean) =>
      runTableExtract(
        new Uint8Array(1),
        {
          extractLayout: async () => ({ pageCount: 1, pages: [layout] }),
          tesseractPages: async () => new Set<number>(),
        },
        undefined,
        { statement },
      );
    expect(await run(true)).toMatchObject({
      ok: true,
      findings: { tableCount: 1, statement: { payments: 2 } },
    });
    expect(await run(false)).toMatchObject({ ok: false, kind: "no_tables" });
  });
});

describe("a page that goes on without a heading", () => {
  const first = sheetOfPaper([HEAD, ...MONTH]);
  /** Its columns stand elsewhere, and it has no money in. */
  const next = (balances: readonly string[]) =>
    sheetOfPaper(
      [
        [
          [40, "08/01/2026"],
          [150, "FEE"],
          [[440], "5.00"],
          [[560], balances[0]!],
        ],
        [
          [40, "09/01/2026"],
          [150, "CARD SHOP"],
          [[440], "7.00"],
          [[560], balances[1]!],
        ],
      ],
      { pageNumber: 2 },
    );

  it("the balances say which column its amounts are in", () => {
    // Its amounts end nearer to the place of Credit, and are debits.
    const out = read(first, next(["70.00", "63.00"]));
    expect(out!.found).toMatchObject({
      payments: 5,
      balanceChecked: 4,
      balanceWrong: 0,
      linesLeftOut: 0,
    });
    expect(cells(out).at(-1)).toEqual([
      "09/01/2026",
      "CARD SHOP",
      "7.00",
      "",
      "63.00",
    ]);
    const into = read(first, next(["80.00", "87.00"]));
    expect(cells(into).at(-1)).toEqual([
      "09/01/2026",
      "CARD SHOP",
      "",
      "7.00",
      "87.00",
    ]);
  });

  it("balances that fit neither way: its payments are counted, not placed", () => {
    const sheet = read(first, next(["71.00", "99.00"]));
    expect(sheet!.found).toMatchObject({ payments: 3, linesLeftOut: 2 });
  });

  it("no balance at all, and a page set anew: counted, not guessed", () => {
    const bare = (page: PdfLayoutPage) => ({
      ...page,
      items: page.items.filter((i) => i.x < 480),
    });
    const sheet = read(bare(first), bare(next(["", ""])));
    expect(sheet!.found).toMatchObject({ payments: 3, linesLeftOut: 2 });
    // Control: printed where the page before printed its debits, it is one.
    // (Its page has three words, too few for the shared finder.)
    const same = sheetOfPaper([row("08/01/2026", "FEE", "5.00", "", "")], {
      pageNumber: 2,
    });
    expect(read(bare(first), same)!.found).toMatchObject({
      payments: 4,
      linesLeftOut: 0,
    });
  });

  it("it may begin with a payment of the day before, undated", () => {
    const sheet = read(
      first,
      sheetOfPaper(
        [
          row("", "FEE", "5.00", "", "70.00"),
          row("", "GIFT", "", "7.00", "77.00"),
          row("09/01/2026", "CARD SHOP", "7.00", "", "70.00"),
        ],
        { pageNumber: 2 },
      ),
    );
    expect(sheet!.found).toMatchObject({
      payments: 6,
      balanceChecked: 5,
      balanceWrong: 0,
      linesLeftOut: 0,
    });
  });

  it("nor by where they end, on a page whose text moved", () => {
    const bare = (page: PdfLayoutPage) => ({
      ...page,
      items: page.items.filter((i) => i.x < 480),
    });
    const line = (x: number) =>
      sheetOfPaper(
        [
          [
            [40, "08/01/2026"],
            [x, "FEE"],
            [[460], "5.00"],
          ],
        ],
        { pageNumber: 2 },
      );
    // The one amount column of a page set anew can end anywhere.
    expect(read(bare(first), line(160))!.found).toMatchObject({
      payments: 3,
      linesLeftOut: 1,
    });
    expect(read(bare(first), line(130))!.found).toMatchObject({
      payments: 4,
      linesLeftOut: 0,
    });
  });

  it("one undated payment alone on a page follows the balance, or is counted", () => {
    const last = (balance: string, name = "FEE") =>
      read(
        first,
        sheetOfPaper(
          [
            row("", name, "5.00", "", balance),
            [
              [40, "Lake Bank registered office"],
              [230, "Page 2"],
            ],
          ],
          { pageNumber: 2 },
        ),
      )!.found;
    expect(last("70.00")).toMatchObject({
      payments: 4,
      balanceChecked: 3,
      linesLeftOut: 0,
    });
    // The control: a sum is no payment that is left out.
    expect(last("99.00", "Total")).toMatchObject({
      payments: 3,
      linesLeftOut: 0,
    });
    // A payment before it is missing: nothing says that all was added up.
    expect(last("60.00")).toMatchObject({ payments: 3, linesLeftOut: 1 });
    // One amount, in a column that moved.
    const fee: Printed[] = [
      [130, "FEE"],
      [[345], "5.00"],
    ];
    expect(
      read(first, sheetOfPaper([fee], { pageNumber: 2 }))!.found,
    ).toMatchObject({ payments: 3, linesLeftOut: 1 });
  });

  it("a page with the closing balance alone keeps the rates under it apart", () => {
    const sheet = read(
      first,
      sheetOfPaper(
        [
          HEAD,
          row("", "Closing balance", "", "", "75.00"),
          { gap: 25 },
          [
            [40, "Balance"],
            [130, "Rate from"],
            [[380], "Gross rate"],
          ],
          [
            [40, "Up to 1,000"],
            [130, "01/01/2026"],
            [[380], "1.50"],
          ],
          [
            [40, "Above"],
            [130, "01/02/2026"],
            [[380], "2.25"],
          ],
        ],
        { pageNumber: 2 },
      ),
    )!;
    expect(sheet.found).toMatchObject({
      payments: 3,
      balanceChecked: 2,
      otherTables: 1,
      linesLeftOut: 0,
    });
  });

  it("an undated first payment shows a column that no other row fills", () => {
    const moved = (
      date: string,
      out: string,
      into: string,
      balance: string,
    ): Printed[] => [
      ...(date ? ([[40, date]] as Printed[]) : []),
      [130, "PAYMENT"],
      ...(out ? ([[[345], out]] as Printed[]) : []),
      ...(into ? ([[[430], into]] as Printed[]) : []),
      [[560], balance],
    ];
    const sheet = read(
      first,
      sheetOfPaper(
        [
          moved("", "5.00", "", "70.00"),
          moved("09/01/2026", "", "7.00", "77.00"),
          moved("10/01/2026", "", "3.00", "80.00"),
        ],
        { pageNumber: 2 },
      ),
    );
    expect(sheet!.found).toMatchObject({
      payments: 6,
      balanceChecked: 5,
      balanceWrong: 0,
      linesLeftOut: 0,
    });
  });
});

describe("which lines are one payment, by the space between them", () => {
  /** A description over two lines, its amounts beside the second. */
  const split = (gap: number) =>
    sheetOfPaper([
      HEAD,
      [
        [40, "05/01/2026"],
        [130, "CARD SHOP"],
      ],
      { gap: 11 },
      row("", "REF 1", "10.00", "", "90.00"),
      { gap },
      [
        [40, "06/01/2026"],
        [130, "TRANSFER"],
        [[460], "25.00"],
        [[560], "115.00"],
      ],
      { gap: 11 },
      [[130, "REF 2"]],
      { gap },
      row("07/01/2026", "RENT", "40.00", "", "75.00"),
    ]);

  it("text above the amounts and text below them, each to its own", () => {
    const sheet = read(split(20));
    expect(cells(sheet).slice(1)).toEqual([
      ["05/01/2026", "CARD SHOP REF 1", "10.00", "", "90.00"],
      ["06/01/2026", "TRANSFER REF 2", "", "25.00", "115.00"],
      ["07/01/2026", "RENT", "40.00", "", "75.00"],
    ]);
    expect(sheet!.found).toMatchObject(MATCHES);
  });

  it("control: lines equally far apart show nothing, and stay as printed", () => {
    expect(cells(read(split(11)))).toContainEqual(["", "REF 2", "", "", ""]);
  });

  it("a value date that wraps begins no payment", () => {
    const sheet = read(
      sheetOfPaper([
        [
          [40, "Date"],
          [130, "Description"],
          [250, "Value date"],
          [[460], "Amount"],
          [[560], "Balance"],
        ],
        ...["-10.00 90.00", "-20.00 70.00", "-30.00 40.00"].flatMap((t, i) => [
          [
            [40, `0${i + 1} JAN 2026`],
            [130, "RENT"],
            [250, `0${i + 1} JAN`],
            [[460], t.split(" ")[0]!],
            [[560], t.split(" ")[1]!],
          ] satisfies Printed[],
          { gap: 11 },
          [[250, "2026"]] satisfies Printed[],
        ]),
      ]),
    );
    expect(cells(sheet)[1]).toEqual([
      "01 JAN 2026",
      "RENT",
      "01 JAN 2026",
      "-10.00",
      "90.00",
    ]);
    expect(sheet!.found).toMatchObject({ payments: 3, balanceWrong: 0 });
  });
});

describe("words and marks of other banks", () => {
  const named = (labels: readonly string[], total?: string) =>
    read(
      sheetOfPaper([
        HEAD.map(([x], i): Printed => [x, labels[i]!]),
        ...MONTH,
        ...(total ? [row("", total, "50.00", "25.00", "")] : []),
      ]),
    )!.found;

  it.each([
    [["Data", "Descrizione", "Addebiti", "Accrediti", "Saldo"], "Totale"],
    [["Datum", "Omschrijving", "Af", "Bij", "Saldo"], "Totaal"],
    // No word for it in any list: it is what the rows above add up to.
    [["Date", "Details", "Paid out", "Paid in", "Balance"], "Carried sums"],
  ])("%s, and the total under them is no payment", (labels, total) => {
    expect(named(labels)).toMatchObject(MATCHES);
    expect(named(labels, total)).toMatchObject(MATCHES);
  });

  it("control: a row under them that is no sum of them is a payment", () => {
    const sheet = read(
      sheetOfPaper([HEAD, ...MONTH, row("", "GIFT", "50.00", "24.00", "")]),
    );
    expect(sheet!.found.payments).toBe(4);
  });

  const sides = (last: string) =>
    read(
      sheetOfPaper([
        [
          [40, "Date"],
          [130, "Description"],
          [[380], "Amount"],
          [420, "Dr/Cr"],
          [[560], "Balance"],
        ],
        ...(
          [
            ["05/01/2026", "10.00", "Dr", "90.00"],
            ["06/01/2026", "25.00", "Cr", "115.00"],
            ["07/01/2026", "40.00", "Dr", last],
          ] as const
        ).map(([date, amount, side, balance]): Printed[] => [
          [40, date],
          [130, "PAYMENT"],
          [[380], amount],
          [420, side],
          [[560], balance],
        ]),
      ]),
    )!.found;

  it("a column of Dr and Cr says which way each amount goes", () => {
    expect(sides("75.00")).toMatchObject({
      payments: 3,
      balanceChecked: 2,
      balanceWrong: 0,
    });
    expect(sides("155.00")).toMatchObject({
      balanceWrong: 1,
      balanceWrongRows: [4],
    });
  });

  it("a total printed without the minus of its rows accuses nobody", () => {
    const minus = MONTH.map((line) =>
      line.map(([x, t]): Printed => [
        x,
        Array.isArray(x) && x[0] === 380 ? `-${t}` : t,
      ]),
    );
    const sheet = read(
      sheetOfPaper([HEAD, ...minus, row("", "Total", "50.00", "25.00", "")]),
    );
    expect(sheet!.found).toMatchObject(MATCHES);
  });

  it("an amount changed on any page is still named", () => {
    const wrong = MONTH.map((line) =>
      line.map(([x, t]): Printed => [x, t === "40.00" ? "41.00" : t]),
    );
    expect(read(sheetOfPaper([HEAD, ...wrong]))!.found).toMatchObject({
      balanceWrong: 1,
      balanceWrongRows: [4],
    });
  });
});
