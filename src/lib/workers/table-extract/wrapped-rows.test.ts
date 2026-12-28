// @native-canvas
import { PDFDocument, StandardFonts } from "pdf-lib";
import { describe, expect, it } from "vitest";
import { pdfToMarkdown } from "@/lib/pdf/pdf-to-markdown-read";
import { legacyReader } from "@/tests/redact-page";
import {
  detectTablesOnPage,
  placeTablesOnPage,
  placeWholeTablesOnPage,
  type PdfLayoutPage,
} from "./detect";
import { columnsUnderWrapped } from "./wrapped-rows";

/**
 * A cell on two lines (sweep of 2026-12-28, reading-1). Until then a wrapped
 * cell in the FIRST column ended its table, and the rest of the row became the
 * heading row of a second one; two wrapped cells side by side made the whole
 * table prose. The shapes below are the ones Chrome prints: 14.7pt between two
 * lines of a cell and 23.7pt between two rows of one line, measured on an
 * ordinary quote (`font: 14px/1.4 Arial; padding: 6px`), and the cells beside
 * a wrapped one in its middle, which is where Chrome puts them by itself.
 */
const LINE = 14.7;
const ROW = 23.7;
const SIZE = 10.5;

/** One run of text: where it starts, its baseline, and what it says. */
type Run = [x: number, y: number, text: string];

/** The runs as pdftotext gives them, one box a word. */
const page = (runs: readonly Run[]): PdfLayoutPage => ({
  pageNumber: 1,
  width: 595,
  height: 842,
  items: runs.flatMap(([x, y, text]) => {
    let at = x;
    return text.split(" ").map((word) => {
      const width = word.length * SIZE * 0.5;
      const item = { text: word, x: at, y, width, height: SIZE };
      at += width + SIZE * 0.28;
      return item;
    });
  }),
});

/**
 * A table's runs, top to bottom from `y`. A cell is a list of lines. `side` is
 * where a short cell stands beside a tall one.
 */
function table(
  columns: readonly number[],
  rows: readonly (readonly (string | string[])[])[],
  { y = 700, side = "middle" as "middle" | "top", line = LINE, row = ROW } = {},
): Run[] {
  const runs: Run[] = [];
  let top = y;
  for (const cells of rows) {
    const lines = cells.map((c) => (Array.isArray(c) ? c : [c]));
    const most = Math.max(...lines.map((l) => l.length));
    lines.forEach((cell, c) => {
      const down = side === "top" ? 0 : ((most - cell.length) * line) / 2;
      cell.forEach((text, i) => {
        if (text) runs.push([columns[c]!, top - down - i * line, text]);
      });
    });
    top -= (most - 1) * line + row;
  }
  return runs;
}

const rowsOf = (runs: readonly Run[]) =>
  detectTablesOnPage(page(runs)).map((t) => t.rows);
const joined = (rows: readonly (readonly (string | string[])[])[]) =>
  rows.map((row) => row.map((c) => (Array.isArray(c) ? c.join(" ") : c)));

const QUOTE = [
  ["Item", "Quantity", "Price", "Amount"],
  ["Garden chairs, oak", "4", "85.00", "340.00"],
  ["Parasol, green", "1", "120.00", "120.00"],
  [
    [
      "Large folding table for the dining hall with",
      "waterproof top and a carrying bag",
    ],
    "2",
    "240.00",
    "480.00",
  ],
  ["Delivery", "1", "35.00", "35.00"],
];
const PLAN = [
  ["Job", "Who", "When", "Remarks"],
  [
    ["Book the", "van"],
    "Ana",
    "3 March",
    ["Ask for the long one, because the", "metres and will not fit"],
  ],
  ["Pack books", "Omar", "5 March", "None"],
  ["Read meters", "Lena", "8 March", "None"],
];
const FOUR = [57, 330, 400, 470];

describe("a wrapped cell is one cell of its row", () => {
  for (const side of ["middle", "top"] as const) {
    it(`in the first column, the others at the ${side}`, () => {
      expect(rowsOf(table(FOUR, QUOTE, { side }))).toEqual([joined(QUOTE)]);
    });

    it(`in two columns of one row, the others at the ${side}`, () => {
      expect(rowsOf(table([57, 130, 180, 250], PLAN, { side }))).toEqual([
        joined(PLAN),
      ]);
    });
  }

  it("in a later column", () => {
    const rows = QUOTE.map(([item, n, ...rest]) => [n!, item!, ...rest]);
    expect(rowsOf(table([57, 110, 400, 470], rows))).toEqual([joined(rows)]);
  });

  it("on three lines, and on a heading of two", () => {
    const rows = [
      ["Item", ["Price without", "tax"], "Amount"],
      [["Oak table with", "two drawers and", "a lamp"], "85.00", "340.00"],
      ["Parasol", "120.00", "120.00"],
      ["Delivery", "35.00", "35.00"],
    ];
    expect(rowsOf(table([57, 250, 400], rows))).toEqual([joined(rows)]);
  });

  it("in every row, with no heading: the second page of a long table", () => {
    const rows = [
      [["Garden chairs, oak,", "with arms"], "85.00", "340.00"],
      [["Parasol, green and", "white stripes"], "120.00", "120.00"],
      [["Wood for the steps", "of the terrace"], "35.00", "35.00"],
    ];
    expect(rowsOf(table([57, 250, 400], rows))).toEqual([joined(rows)]);
  });

  it("with text around the table left out of it", () => {
    const runs: Run[] = [
      [57, 740, "The prices below are valid for thirty days after the date."],
      ...table(FOUR, QUOTE),
      [57, 555, "Please confirm the order by letter or by email before the"],
      [57, 555 - LINE, "end of the month."],
    ];
    expect(rowsOf(runs)).toEqual([joined(QUOTE)]);
  });

  it("with a line over it whose word spaces lie over the table's gaps", () => {
    // The second page of a statement, measured: 8pt letters, and the line
    // stands as near to the table as its rows to one another.
    const at = [48, 145, 325, 490];
    const entry = (y: number, ...cells: string[]): Run[] =>
      cells.map((text, c) => [at[c]!, y, text]);
    const small = (runs: readonly Run[]): PdfLayoutPage => ({
      ...page([]),
      items: runs.flatMap(([x, y, text]) => {
        let from = x;
        return text.split(" ").map((word) => {
          const item = { text: word, x: from, y, width: 0, height: 8 };
          item.width = word.length * 4.3;
          from += item.width + 2.2;
          return item;
        });
      }),
    });
    const { lines, tables } = placeWholeTablesOnPage(
      small([
        [43, 792, "Statement of"],
        [98, 792, "account"],
        [134, 792, "0012 3456, continued"],
        ...entry(768, "2026-01-18", "Closing Down Sale", "64.40", "899.74"),
        [145, 757.5, "Order Q54"],
        ...entry(738, "2026-01-20", "Transfer to Rahman", "304.81", "594.93"),
        ...entry(718.5, "2026-01-22", "Mobile Topup", "121.56", "716.49"),
        [145, 708, "Invoice 4,500"],
        ...entry(688.5, "2026-01-23", "New shoes", "76.02", "640.47"),
      ]),
    );
    expect(lines).toHaveLength(7);
    expect(tables.map((t) => [t.from, t.to, t.rows[0]])).toEqual([
      [1, 6, ["2026-01-18", "Closing Down Sale Order Q54", "64.40", "899.74"]],
    ]);
  });

  it("after a hyphen without a space, and between two Chinese lines", () => {
    const rows = [
      ["Item", "Price"],
      [["Wood for the anti-", "slip steps"], "20.00"],
      [["木制花园椅子带", "扶手"], "85.00"],
      ["Parasol", "120.00"],
      ["Delivery", "35.00"],
    ];
    const [found] = rowsOf(table([57, 330], rows));
    expect(found?.[1]).toEqual(["Wood for the anti-slip steps", "20.00"]);
    expect(found?.[2]).toEqual(["木制花园椅子带扶手", "85.00"]);
  });
});

/**
 * Chrome sets a heading in the MIDDLE of its column by itself, and breaks a
 * date at its hyphen. Both lost the table (attack of 2026-12-28: 800 made
 * tables, and only the wrapped ones of these two shapes).
 */
describe("a wrapped cell in the shapes Chrome makes by itself", () => {
  const LONG = [
    "Book the van and ask for the long one, because",
    "the poles are three metres",
  ];
  /** "Task" stands in the middle of its column, clear of "Support" under it. */
  const runs = (rows: (string | string[])[][]) =>
    table([57, 150, 330, 400], [["", "Task", "Who", "Paid"], ...rows]);

  it("under a heading that stands clear of the short cells", () => {
    expect(
      rowsOf(
        runs([
          [LONG, "", "Omar", "Yes"],
          ["Support", "", "Lena", "No"],
          ["Flyers", "", "Ana", "Yes"],
        ]),
      ),
    ).toEqual([
      [
        ["Task", "Who", "Paid"],
        [LONG.join(" "), "Omar", "Yes"],
        ["Support", "Lena", "No"],
        ["Flyers", "Ana", "Yes"],
      ],
    ]);
  });

  it("but two columns that a row fills both of are never one", () => {
    // The heading lies over two columns of amounts, on two lines.
    const rows = [
      ["Item", ["Price in euro with", "the tax and without"], "", "Sold"],
      ["Support", "85.00", "70.00", "4"],
      ["Flyers", "35.00", "29.00", "9"],
      ["Parasol", "12.00", "10.00", "2"],
    ];
    const all = rowsOf(table([57, 330, 400, 470], rows)).flat(2);
    expect(all).toContain("70.00");
    expect(all).not.toContain("85.00 70.00");
    // `placeWholeTablesOnPage` would refuse such a table as well; the rule by
    // itself: one row with something in each, and they stay two.
    const phrase = (x0: number, x1: number, last?: string) => ({
      ...{ text: "a", words: 1, x0, x1 },
      ...(last && { last }),
    });
    const columns = [
      { start: 0, end: 40 },
      { start: 60, end: 90 },
    ];
    const wrapped = { y: 90, phrases: [phrase(0, 90, "a")] };
    const left = { y: 70, phrases: [phrase(0, 40)] };
    const both = { y: 50, phrases: [phrase(0, 40), phrase(60, 90)] };
    expect(columnsUnderWrapped([wrapped, left], columns)).toEqual([
      { start: 0, end: 90 },
    ]);
    expect(columnsUnderWrapped([wrapped, both], columns)).toEqual(columns);
    // A line of its own over both, a title, says nothing of the columns.
    const title = { y: 90, phrases: [phrase(0, 90)] };
    expect(columnsUnderWrapped([title, left], columns)).toEqual(columns);
  });

  it("with a date cut at its hyphen, alone and beside another", () => {
    const rows = [
      ["Job", "When", "Who"],
      ["Support", ["2026-03-", "08"], "Omar"],
      ["Flyers", ["2026-03-", "09"], ["Anna", "Berg"]],
      ["Delivery", "Monday", "Lena"],
      ["Zelt", "Friday", "Lena"],
    ];
    expect(rowsOf(table([57, 200, 330], rows))).toEqual([
      [
        ["Job", "When", "Who"],
        ["Support", "2026-03-08", "Omar"],
        ["Flyers", "2026-03-09", "Anna Berg"],
        ["Delivery", "Monday", "Lena"],
        ["Zelt", "Friday", "Lena"],
      ],
    ]);
  });
});

describe("what is no wrapped cell stays as it was printed", () => {
  it("rows of figures in groups with white space between", () => {
    const rows: Run[] = [
      ...table([57, 200, 330], [["Kind", "Name", "Sold"]], { y: 700 }),
      ...["Fruit,Apple,12", ",Pear,20", ",Plum,31"].flatMap((r, i) =>
        table([57, 200, 330], [r.split(",")], { y: 676 - i * LINE }),
      ),
      ...["Greens,Leek,44", ",Kale,50"].flatMap((r, i) =>
        table([57, 200, 330], [r.split(",")], { y: 622 - i * LINE }),
      ),
    ];
    expect(rowsOf(rows).flat()).toEqual([
      ["Kind", "Name", "Sold"],
      ["Fruit", "Apple", "12"],
      ["", "Pear", "20"],
      ["", "Plum", "31"],
      ["Greens", "Leek", "44"],
      ["", "Kale", "50"],
    ]);
  });

  it("a cell whose second text stands two lines down", () => {
    const rows = [
      ["Item", "Price", "Amount"],
      [
        ["Oak table with", "two drawers and", "a lamp"],
        ["85.00", "", "for each one"],
        "340.00",
      ],
      ["Parasol", "120.00", "120.00"],
      ["Delivery", "35.00", "35.00"],
    ];
    const runs = table([57, 250, 400], rows);
    // The control: with its second line right under the first, it is a cell.
    expect(rowsOf(runs).flat(2)).not.toContain("85.00 for each one");
    rows[1]![1] = ["85.00", "for each one"];
    expect(rowsOf(table([57, 250, 400], rows)).flat(2)).toContain(
      "85.00 for each one",
    );
  });

  it("two lines that both have every cell, though they read on", () => {
    const rows = [
      [
        ["chairs, oak", "benches"],
        ["dry", "wet"],
        ["hall", "yard"],
      ],
      ["Parasol", "dry", "hall"],
      ["Delivery", "wet", "yard"],
      ["Lamps", "dry", "hall"],
    ];
    const texts = rowsOf(table([57, 250, 400], rows)).flat(2);
    expect(texts).toContain("benches");
    expect(texts).not.toContain("chairs, oak benches");
  });

  it("a heading near its first row, with a figure in it", () => {
    const rows = [
      [
        ["Goods", "chairs"],
        ["Pieces", "4"],
        ["", "oak"],
      ],
      ["Parasol", "1", "green"],
      ["Tables", "2", "pine"],
      ["Lamps", "9", "brass"],
    ];
    const runs = table([57, 250, 400], rows, { side: "top" });
    const texts = rowsOf(runs).flat(2);
    expect(texts).toContain("4");
    expect(texts).not.toContain("Goods chairs");
  });

  it("amounts under one another", () => {
    const runs = table(
      [57, 330],
      [
        ["Year", "Sold"],
        ["2024", ["100", "200"]],
        ["2025", "300"],
        ["2026", "400"],
      ],
      { side: "top" },
    );
    expect(rowsOf(runs).flat().flat()).not.toContain("100 200");
  });

  it("a column of names: the days of an empty time sheet", () => {
    const days = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday"];
    const runs = table(
      [57, 200, 330],
      [
        ["Day", "Start", "Hours"],
        [days, "", "Eight a day"],
        ["Total", "", "40"],
        ["Overtime", "", "2"],
      ],
      { side: "top" },
    );
    // Said by the names themselves: four of them are not, three lines are one.
    expect(rowsOf(runs).flat().flat()).not.toContain(days.join(" "));
    const three = rowsOf(
      table(
        [57, 200, 330],
        [
          ["Name", "Start", "Hours"],
          [["Night shift", "at the", "harbour"], "", "Eight a day"],
          ["Total", "9.00", "40"],
          ["Overtime", "", "2"],
        ],
        { side: "top" },
      ),
    );
    expect(three.flat().flat()).toContain("Night shift at the harbour");
  });

  it("a paragraph beside a list, and two columns of paragraphs", () => {
    const words = "the club met in the hall and spoke of the new roof";
    const beside = table(
      [57, 330],
      Array.from({ length: 3 }, (_, i) => [
        [words, words, `and so on until ${i}`],
        [words, words, `and so on until ${i}`],
      ]),
    );
    expect(rowsOf(beside)).toEqual([]);
    const list = Array.from({ length: 6 }, (_, i): Run[] => [
      [57, 700 - i * LINE, words],
      ...(i % 2 ? [] : [[400, 700 - i * LINE, "New roof"] as Run]),
    ]).flat();
    expect(rowsOf(list)).toEqual([]);
  });

  it("a letterhead: an address beside a date is no table", () => {
    const runs: Run[] = [
      ...table(
        [57, 400],
        [
          [["Hill Street School", "12 Hill Street", "Leeds"], "3 March 2026"],
          [["Harbour Foods", "4 Quay Road", "Hull"], "Your letter"],
        ],
        { side: "top" },
      ),
    ];
    expect(rowsOf(runs)).toEqual([]);
  });

  it("and the bank statement reader still gets the rows as printed", () => {
    const given = page(table(FOUR, QUOTE, { side: "top" }));
    const printed = placeTablesOnPage(given).tables.map((t) => t.rows);
    expect(printed.flat().flat()).not.toContain(joined(QUOTE)[3]![0]);
    const [whole] = placeWholeTablesOnPage(given).tables;
    expect(whole?.rows).toEqual(joined(QUOTE));
    // Five rows on six lines, and the places are those of the lines.
    expect([whole?.from, whole?.to]).toEqual([0, 5]);
  });
});

describe("a heading over the middle of a column, values at its left", () => {
  /** "Quantity" stands clear of every value under it (Word, centred). */
  const runs = (last: string[]) =>
    table(
      [57, 200, 235, 330],
      [
        ["Name of the item", "", "Quantity", "Price"],
        ["Chairs", "4", "", "85.00"],
        ["Parasol", "12", "", "120.00"],
        last,
      ],
    );

  it("is one column", () => {
    expect(rowsOf(runs(["Delivery", "1", "", "35.00"]))).toEqual([
      [
        ["Name of the item", "Quantity", "Price"],
        ["Chairs", "4", "85.00"],
        ["Parasol", "12", "120.00"],
        ["Delivery", "1", "35.00"],
      ],
    ]);
  });

  it("but not when a row has both, nor for names with no heading", () => {
    expect(rowsOf(runs(["Delivery", "1", "van", "35.00"]))[0]![0]).toHaveLength(
      4,
    );
    const names = table(
      [57, 200, 330],
      [
        ["", "Signature", "Room"],
        ["Ana", "", "A"],
        ["Omar", "", "B"],
      ],
    );
    expect(rowsOf(names)[0]![0]).toEqual(["", "Signature", "Room"]);
  });

  it("nor when the first row is another line of a form", () => {
    const form = table(
      [70, 164, 214, 274],
      [
        ["Registration:", "", "", "Mileage:"],
        ...["Brakes", "Tyres", "Lights"].map((n) => [n, "Pass", "Fail", ""]),
      ],
    );
    expect(rowsOf(form)[0]?.[1]).toEqual(["Brakes", "Pass", "Fail", ""]);
  });
});

describe("the same page through PDF to Markdown", () => {
  /** What the pages come out as, each given as its runs. */
  const markdownOf = async (pages: readonly (readonly Run[])[]) => {
    const doc = await PDFDocument.create();
    const font = await doc.embedFont(StandardFonts.Helvetica);
    for (const runs of pages) {
      const sheet = doc.addPage([595, 842]);
      for (const [x, y, text] of runs)
        sheet.drawText(text, { x, y, size: SIZE, font });
    }
    return pdfToMarkdown(
      await doc.save(),
      { sourceName: "quote.pdf" },
      legacyReader,
    );
  };

  it("is one table where a repeated line at its edge is left out", async () => {
    // "Quote 0012   Page 2" is as near to the table as its rows, and lines up.
    const pageOf = (n: number, item: string): Run[] => [
      ...table(FOUR, [
        ["Quote 0012", "", "", `Page ${n}`],
        [item, "4", "85.00", "340.00"],
        ...QUOTE.slice(2, 4),
        ["Delivery of", "1", "35.00", `${n}5.00`],
        [item.toUpperCase(), "4", "85.00", "340.00"],
      ]),
    ];
    const { markdown, tableCount, removedLineCount } = await markdownOf(
      ["Chairs", "Tables", "Lamps", "Rugs"].map((item, i) =>
        pageOf(i + 1, item),
      ),
    );
    expect(removedLineCount).toBe(4);
    expect(tableCount).toBe(4);
    expect(markdown).not.toContain("Quote 0012");
    expect(markdown).toContain(
      "| Large folding table for the dining hall with waterproof top and a carrying bag | 2 | 240.00 | 480.00 |",
    );
  });

  it("is one table with its text around it", async () => {
    const runs: Run[] = [
      [57, 740, "The prices below are valid for thirty days."],
      ...table(FOUR, QUOTE),
      [57, 540, "Please confirm the order by letter."],
    ];
    const { markdown, tableCount } = await markdownOf([runs]);
    expect(tableCount).toBe(1);
    expect(markdown).toBe(
      [
        "# quote",
        "The prices below are valid for thirty days.",
        [
          "| Item | Quantity | Price | Amount |",
          "| --- | --- | --- | --- |",
          "| Garden chairs, oak | 4 | 85.00 | 340.00 |",
          "| Parasol, green | 1 | 120.00 | 120.00 |",
          "| Large folding table for the dining hall with waterproof top and a carrying bag | 2 | 240.00 | 480.00 |",
          "| Delivery | 1 | 35.00 | 35.00 |",
        ].join("\n"),
        "Please confirm the order by letter.",
      ].join("\n\n"),
    );
  });
});
