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

  it("several undated payments on a page set anew follow the balance, or are a table", () => {
    // The page before printed the day once; this one has no room for a date.
    const anew = (balances: readonly string[]) =>
      sheetOfPaper(
        balances.map((balance, i) => [
          [70, `${["FEE", "GIFT", "RENT"][i]} LAKE`],
          [[350], "5.00"],
          [[560], balance],
        ]),
        { pageNumber: 2 },
      );
    const sheet = read(first, anew(["70.00", "65.00", "60.00"]))!;
    expect(sheet.found).toMatchObject({
      payments: 6,
      balanceChecked: 5,
      balanceWrong: 0,
      linesLeftOut: 0,
      otherTables: 0,
    });
    expect(cells(sheet).slice(-3)).toEqual([
      ["", "FEE LAKE", "5.00", "", "70.00"],
      ["", "GIFT LAKE", "5.00", "", "65.00"],
      ["", "RENT LAKE", "5.00", "", "60.00"],
    ]);
    // The control: one balance does not follow, so nothing says what they are.
    const apart = read(first, anew(["70.00", "61.00", "60.00"]))!;
    expect(apart.found).toMatchObject({ payments: 3, otherTables: 1 });
    expect(JSON.stringify(apart.other)).toContain("GIFT LAKE");
    // Not even where every amount column of the page before is there.
    const full = (balance: string) =>
      read(
        first,
        sheetOfPaper(
          [
            [
              [70, "FEE LAKE"],
              [[380], "5.00"],
              [[560], "70.00"],
            ],
            [
              [70, "GIFT LAKE"],
              [[460], "7.00"],
              [[560], balance],
            ],
          ],
          { pageNumber: 2 },
        ),
      )!.found;
    expect(full("77.00")).toMatchObject({ payments: 5, balanceChecked: 4 });
    expect(full("99.00")).toMatchObject({ payments: 3, otherTables: 1 });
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

// Until 2026-12-26 a line that did not fit the columns was left out, and it was
// counted only when its amount had the usual shape: "204" beside a date left
// the sheet, and the card said that all payments matched.
describe("a line that does not fit the columns is not lost", () => {
  /** Twelve payments; `odd` prints the amount of every fourth. */
  const payments = (odd: (amount: string) => string, balance = true) => {
    let left = 100000;
    return Array.from({ length: 12 }, (_, k) => {
      const cents = 1234 + 517 * k;
      left -= cents;
      const printed = (cents / 100).toFixed(2);
      return row(
        `${String(k + 1).padStart(2, "0")}/01/2026`,
        `SHOP${k}`,
        k % 4 === 2 ? odd(printed) : printed,
        "",
        balance ? (left / 100).toFixed(2) : "",
      );
    });
  };
  /** Each word printed from the first payment to the last is in the result. */
  const expectAllWords = (
    page: PdfLayoutPage,
    sheet: ReturnType<typeof read>,
  ) => {
    const have = JSON.stringify([cells(sheet), sheet!.other]);
    const words = page.items.map((item) => item.text);
    expect(words.length).toBeGreaterThan(20);
    expect(words.filter((word) => !have.includes(word))).toEqual([]);
  };

  it.each([
    ["whole", (a: string) => a.slice(0, -3), 0],
    ["one decimal", (a: string) => a.slice(0, -1), 3],
    ["a star", (a: string) => `${a}*`, 3],
    ["a dash", (a: string) => `${a}/-`, 3],
    ["a currency after it", (a: string) => `${a} GBP`, 3],
    ["a currency before it", (a: string) => `Rs.${a}`, 3],
    ["no charge", () => "N/C", 0],
  ])("an amount printed with %s stays in its column", (_, odd, asText) => {
    for (const balance of [true, false]) {
      const page = sheetOfPaper([HEAD, ...payments(odd, balance)]);
      const sheet = read(page);
      const rows = cells(sheet);
      expect(rows[0]).toEqual(HEAD.map(([, text]) => text));
      expect(rows).toHaveLength(13);
      expect(rows[3]![2]).toBe(odd("22.68"));
      expect(sheet!.found).toMatchObject({
        payments: 12,
        amountsAsText: asText,
        otherTables: 0,
      });
      expectAllWords(page, sheet);
    }
  });

  it("numbers that begin the statement keep its heading over them", () => {
    const sheet = read(
      sheetOfPaper([
        HEAD,
        row("01/01/2026", "Opening balance", "", "", "1000"),
        row("02/01/2026", "SHOP", "54", "", "946"),
        row("03/01/2026", "CAFE", "4.55", "", "941.45"),
        row("04/01/2026", "WAGES", "", "100", "1041.45"),
      ]),
    );
    expect(cells(sheet)[0]![4]).toBe("Balance");
    expect(sheet!.found).toMatchObject({
      payments: 3,
      balanceChecked: 3,
      balanceWrong: 0,
      otherTables: 0,
    });
  });

  it("the type of each payment under its date keeps the payments together", () => {
    const page = sheetOfPaper(
      [
        HEAD,
        ...payments((a) => a).flatMap((payment) => [
          payment,
          [
            [40, "Card"],
            [130, "Purchase"],
          ] satisfies Printed[],
        ]),
      ],
      { pitch: 14 },
    );
    const sheet = read(page);
    expect(sheet!.found).toMatchObject({ payments: 12, otherTables: 0 });
    expectAllWords(page, sheet);
  });

  it("a statement in whole amounts is read", () => {
    const sheet = read(
      sheetOfPaper([
        HEAD,
        row("01/01/2026", "Opening balance", "", "", "1,000"),
        ...Array.from({ length: 6 }, (_, k) =>
          row(`0${k + 1}/01/2026`, `SHOP${k}`, "11", "", String(989 - 11 * k)),
        ),
      ]),
    );
    expect(sheet?.found).toMatchObject({
      payments: 6,
      balanceChecked: 5,
      balanceWrong: 0,
      // "1,000" could be one, to a thousandth.
      amountsAsText: 1,
    });
  });

  it("a page number under the balances is no balance", () => {
    const sheet = read(sheetOfPaper([HEAD, ...MONTH, [[[560], "2"]]]));
    expect(sheet!.found).toMatchObject(MATCHES);
    expect(cells(sheet)).toHaveLength(4);
  });

  it("an overdrawn balance is below zero, among others without a mark", () => {
    const page = sheetOfPaper([
      HEAD,
      ...MONTH,
      row("08/01/2026", "GARAGE", "100.00", "", "25.00 OD"),
      row("09/01/2026", "CAFE", "5.00", "", "30.00 OD"),
      row("10/01/2026", "WAGES", "", "50.00", "20.00"),
    ]);
    const sheet = read(page);
    expect(sheet!.found).toMatchObject({
      payments: 6,
      balanceChecked: 5,
      balanceWrong: 0,
      amountsAsText: 0,
      otherTables: 0,
    });
    expect(sheet!.rows[4]![4]).toMatchObject({
      text: "25.00 OD",
      number: { value: "-25.00" },
    });
  });

  it.each([
    ["a time", "10:42 AM"],
    ["a weekday", "Mon"],
    ["a card", "Card 1234"],
  ])("%s under the date: the line joins its payment", (_, under) => {
    const page = sheetOfPaper(
      [
        HEAD,
        ...MONTH.flatMap((payment, i) => [
          payment,
          [[40, under] as Printed, [130, `REF ${i}77 flat rent`] as Printed],
        ]),
      ],
      { pitch: 14 },
    );
    const sheet = read(page);
    expect(cells(sheet).map((r) => r[1])).toEqual([
      "Description",
      `CARD SHOP ${under} REF 077 flat rent`,
      `TRANSFER ${under} REF 177 flat rent`,
      `RENT ${under} REF 277 flat rent`,
    ]);
    // The dates stay dates.
    expect(cells(sheet)[1]![0]).toBe("05/01/2026");
    expect(sheet!.found).toMatchObject(MATCHES);
    expectAllWords(page, sheet);
  });

  it("the year under a date is part of it", () => {
    const german = (date: string, who: string, what: string, out: string) => [
      [
        [40, date],
        [130, what],
        [[380], out],
      ] satisfies Printed[],
      [
        [40, "2026"],
        [130, who],
      ] satisfies Printed[],
    ];
    const sheet = read(
      sheetOfPaper(
        [
          [
            [40, "Buchung"],
            [130, "Vorgang"],
            [[380], "Betrag"],
          ],
          ...german("02.01.", "Stadtwerke", "Lastschrift", "-45,90"),
          ...german("15.01.", "Muster", "Gehalt", "2.100,00"),
        ],
        { pitch: 14 },
      ),
    );
    expect(cells(sheet).slice(1)).toEqual([
      ["02.01.2026", "Lastschrift Stadtwerke", "-45,90"],
      ["15.01.2026", "Gehalt Muster", "2.100,00"],
    ]);
    expect(sheet!.found.datesAsText).toBe(0);
  });

  it("two words under a payment do not end the statement", () => {
    const page = sheetOfPaper(
      [
        HEAD,
        ...payments((a) => a).flatMap((payment, k) =>
          k % 3 === 0
            ? [
                payment,
                [
                  [130, "CARD"],
                  [[380], "via app"],
                ] satisfies Printed[],
              ]
            : [payment],
        ),
      ],
      { pitch: 14 },
    );
    const sheet = read(page);
    expect(sheet!.found).toMatchObject({
      payments: 12,
      balanceChecked: 11,
      balanceWrong: 0,
      otherTables: 0,
    });
    expect(cells(sheet)[1]![1]).toBe("SHOP0 CARD via app");
  });

  it("the foot of the page does not join the last payment", () => {
    const sheet = read(
      sheetOfPaper([
        HEAD,
        ...MONTH,
        [
          [40, "Lake Bank"],
          [130, "Registered in Leeds"],
        ],
      ]),
    );
    expect(cells(sheet).at(-1)![1]).toBe("RENT");
  });

  it("a limit printed under the payments is counted, not paid", () => {
    const sheet = read(
      sheetOfPaper([
        HEAD,
        ...MONTH,
        { gap: 30 },
        [
          [40, "Overdraft limit"],
          [[380], "500.00"],
        ],
      ]),
    );
    expect(sheet!.found).toMatchObject({ ...MATCHES, linesLeftOut: 1 });
    expect(cells(sheet)).toHaveLength(4);
  });

  it("a dated line that fits no column is counted, whatever its amount", () => {
    // Two amounts in one column: which one is the payment?
    const twice: Printed[] = [
      [40, "08/01/2026"],
      [130, "SPLIT"],
      [[352], "20"],
      [[380], "30"],
    ];
    const sheet = read(sheetOfPaper([HEAD, ...MONTH, twice, ...MONTH]));
    const shown = JSON.stringify(cells(sheet)).includes("SPLIT");
    expect(shown || sheet!.found.linesLeftOut === 1).toBe(true);
  });
});

describe("what stands near a payment and is not one", () => {
  const under = (line: readonly Printed[]) =>
    MONTH.flatMap((payment) => [payment, line]);

  it("one phrase from the date to the text is cut and joins its payment", () => {
    // One space apart, so the page shows one phrase from the left edge on.
    const page = sheetOfPaper(
      [
        [[40, "Date"], [78, "Description"], ...HEAD.slice(2)],
        ...MONTH.flatMap(([, , ...amounts], i): Printed[][] => [
          [[40, `0${i + 5} Jan`], [78, `SHOP${i}`], ...amounts],
          [[50, `10:42 UTR ${i}7 rent`]],
        ]),
      ],
      { pitch: 14 },
    );
    expect(cells(read(page)).map((r) => r[1])).toEqual([
      "Description",
      "SHOP0 10:42 UTR 07 rent",
      "SHOP1 10:42 UTR 17 rent",
      "SHOP2 10:42 UTR 27 rent",
    ]);
  });

  it("a tight line at the foot of the page joins no payment", () => {
    const sheet = read(
      sheetOfPaper([HEAD, ...MONTH, [[40, "Call 0800 123 for help"]]], {
        pitch: 12,
      }),
    );
    expect(cells(sheet).at(-1)![1]).toBe("RENT");
  });

  it("a number under the balances, beside text alone, is no amount", () => {
    const sheet = read(
      sheetOfPaper(
        [
          HEAD,
          ...under([
            [130, "Branch"],
            [[560], "4455"],
          ]),
        ],
        { pitch: 14 },
      ),
    );
    expect(sheet!.found).toMatchObject(MATCHES);
    expect(cells(sheet)[1]![1]).toBe("CARD SHOP Branch 4455");
  });

  /** Six payments, each second one without its date. */
  const once = (odd: (amount: string) => string, third: readonly Printed[]) => {
    let left = 100000;
    return Array.from({ length: 6 }, (_, k): Printed[][] => {
      const cents = 1234 + 517 * k;
      left -= cents;
      const amount = (cents / 100).toFixed(2);
      return [
        row(
          k % 2 ? "" : `0${k + 1}/01/2026`,
          `SHOP${k}`,
          k === 3 ? odd(amount) : amount,
          "",
          (left / 100).toFixed(2),
        ),
        ...(k === 1 && third.length > 0 ? [[...third]] : []),
      ];
    }).flat();
  };

  it("where a date stands once for two payments, a whole amount is paid", () => {
    const sheet = read(
      sheetOfPaper([HEAD, ...once((a) => a.slice(0, -3), [])]),
    );
    expect(cells(sheet)[4]).toEqual(["", "SHOP3", "27", "", "919.62"]);
    expect(sheet!.found).toMatchObject({ payments: 6, amountsAsText: 0 });
  });

  it("a number alone under the balances is none, there too", () => {
    const sheet = read(
      sheetOfPaper([
        HEAD,
        ...once(
          (a) => a,
          [
            [130, "Branch"],
            [[560], "4455"],
          ],
        ),
      ]),
    );
    expect(cells(sheet)[2]![1]).toBe("SHOP1 Branch 4455");
    expect(sheet!.found).toMatchObject({ payments: 6, balanceWrong: 0 });
  });

  it("a payment whose date and text are one phrase is counted at least", () => {
    // The last page sets the columns anew, and two of its amounts touch.
    type Line = readonly [
      number,
      readonly (readonly [string, number, number])[],
    ];
    const page = (
      pageNumber: number,
      lines: readonly Line[],
    ): PdfLayoutPage => ({
      pageNumber,
      width: 612,
      height: 792,
      items: lines.flatMap(([y, words]) =>
        words.map(([text, x, width]) => ({ text, x, y, width, height: 10.3 })),
      ),
    });
    const sheet = read(
      page(1, [
        [
          596.4,
          [
            ["03.02.2026", 48.3, 49.4],
            ["PAYPAL", 108.4, 31.1],
            ["*BOOKSHOP", 142.5, 54.5],
            ["REF20", 199.9, 38.7],
            ["0,00", 414.6, 19.3],
            ["97,52", 463.8, 24.7],
            ["-26", 499.3, 14.7],
            ["564,26", 516.9, 30.1],
          ],
        ],
        [
          558.9,
          [
            ["Uber", 108.4, 20.2],
            ["Trip", 131.6, 15.7],
            ["Help.Uber.com", 150.2, 62],
            ["REF21", 215.2, 38.7],
            ["0,00", 414.6, 19.3],
            ["179,64", 458.4, 30.1],
            ["-26", 499.3, 14.7],
            ["743,90", 516.9, 30.1],
          ],
        ],
      ]),
      page(2, [
        [
          751.6,
          [
            ["AMZN", 109.9, 25.1],
            ["Mktp", 138, 20.8],
            ["DE", 161.8, 11.9],
            ["REF22", 176.7, 38.7],
            ["0,00", 425.9, 19.3],
            ["Rs.595,31", 441.9, 45.2],
            ["-27", 499.3, 14.7],
            ["339,21", 516.9, 30.1],
          ],
        ],
        [
          736.6,
          [
            ["06.02.2026", 48.3, 49.4],
            ["Mobile", 109.9, 27.3],
            ["Topup", 140.2, 25.4],
            ["01711", 168.6, 27],
            ["000000", 198.6, 32.4],
            ["REF23", 234, 38.7],
            ["50,06", 420.5, 24.7],
            ["0,00", 467.8, 19.3],
            ["-27", 499.3, 14.7],
            ["289,15", 516.9, 30.1],
          ],
        ],
      ]),
    );
    expect(JSON.stringify(cells(sheet))).not.toContain("REF23");
    expect(sheet!.found.linesLeftOut).toBe(1);
  });

  it("a whole balance carried forward is a balance", () => {
    const sheet = read(
      sheetOfPaper([HEAD, ...MONTH, row("", "Carried forward", "", "", "125")]),
    );
    expect(cells(sheet).at(-1)).toEqual(["", "Carried forward", "", "", "125"]);
    expect(sheet!.found).toMatchObject(MATCHES);
  });

  it("a table of rates dated like the payments is not paid", () => {
    const paid = Array.from({ length: 6 }, (_, k): Printed[] => [
      [40, `0${k + 1}/01/2026`],
      [130, `SHOP${k}`],
      [[460], `1${k}.50`],
      [[560], `9${k}0.00`],
    ]);
    const rate = (date: string, percent: string): Printed[] => [
      [40, date],
      [130, "Rate"],
      [[460], percent],
    ];
    const sheet = read(
      sheetOfPaper([
        [[40, "Date"], [130, "Description"], [[460], "Amount"], HEAD[4]!],
        ...paid,
        { gap: 40 },
        rate("01/01/2026", "4.50%"),
        rate("15/01/2026", "4.75%"),
      ]),
    );
    expect(cells(sheet)).toHaveLength(7);
    expect(sheet!.found).toMatchObject({ payments: 6, otherTables: 1 });
  });

  it("a year under a full date is a word, not a part of the date", () => {
    const sheet = read(
      sheetOfPaper(
        [
          HEAD,
          ...under([
            [40, "2026"],
            [130, "plan"],
          ]),
        ],
        { pitch: 14 },
      ),
    );
    expect(cells(sheet)[1]!.slice(0, 2)).toEqual([
      "05/01/2026",
      "CARD SHOP 2026 plan",
    ]);
  });
});

describe("sections and accounts under the same heading", () => {
  const LIST: readonly Printed[] = [
    [40, "DATE"],
    [130, "DESCRIPTION"],
    [[560], "AMOUNT"],
  ];
  const paid = (date: string, text: string, amount: string): Printed[] => [
    [40, date],
    [130, text],
    [[560], amount],
  ];

  it.each([false, true])(
    "each name stays over its own payments (totals: %s)",
    (totals) => {
      const section = (name: string, amounts: readonly string[]) => [
        [[40, name] as Printed],
        LIST,
        ...amounts.map((a, i) => paid(`0${i + 5}/01/2026`, "ACME CORP", a)),
        ...(totals
          ? [[[40, `Total ${name}`] as Printed, [[560], "9,999.00"] as Printed]]
          : []),
        { gap: 40 },
      ];
      const sheet = read(
        sheetOfPaper([
          ...section("Deposits", ["2,500.00", "300.00"]),
          ...section("Electronic Withdrawals", ["120.00", "75.00"]),
          ...section("Fees", ["12.00", "25.00"]),
        ]),
      );
      const rows = cells(sheet);
      const at = (text: string) => rows.findIndex((r) => r[0] === text);
      for (const [name, first] of [
        ["Deposits", "2,500.00"],
        ["Electronic Withdrawals", "120.00"],
        ["Fees", "12.00"],
      ] as const) {
        expect(at(name)).toBeGreaterThanOrEqual(0);
        expect(rows[at(name) + 1]).toEqual(LIST.map(([, text]) => text));
        expect(rows[at(name) + 2]![2]).toBe(first);
      }
      expect(sheet!.found.payments).toBe(6);
    },
  );

  it("a title set wide is one title, and a section may follow at once", () => {
    const sheet = read(
      sheetOfPaper([
        // The gap is wider than a space, and still within one title.
        [
          [40, "Direct"],
          [76, "Debits"],
        ],
        LIST,
        paid("05/01/2026", "RENT", "40.00"),
        paid("06/01/2026", "WATER", "12.00"),
        LIST,
        paid("07/01/2026", "CAFE", "5.00"),
        paid("08/01/2026", "SHOP", "6.00"),
      ]),
    );
    const heading = LIST.map(([, text]) => text);
    expect(cells(sheet)[0]).toEqual(["Direct Debits"]);
    expect(cells(sheet).filter((r) => r[0] === "DATE")).toEqual([
      heading,
      heading,
    ]);
    expect(sheet!.found.payments).toBe(4);
  });

  it("two accounts keep their names", () => {
    const sheet = read(
      sheetOfPaper([
        [[40, "Current account"]],
        HEAD,
        ...MONTH,
        { gap: 40 },
        [[40, "Savings account"]],
        HEAD,
        ...MONTH,
      ]),
    );
    const names = cells(sheet).filter((r) => r.length === 1);
    expect(names).toEqual([["Current account"], ["Savings account"]]);
    expect(sheet!.found).toMatchObject({ payments: 6, balanceWrong: 0 });
  });
});
