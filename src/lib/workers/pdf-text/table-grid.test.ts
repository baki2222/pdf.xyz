import { describe, expect, it } from "vitest";
import { MAX_GRID_COLUMNS } from "@/lib/workers/pdf-office-export/docx-structure";
import { LONG_CELL_WORDS } from "./flow";
import {
  chainColumns,
  isNumberCell,
  MAX_TABLE_CELLS,
  MAX_TABLE_CELLS_PER_PAGE,
  MAX_TABLE_COLUMNS,
  MAX_TABLE_SLOTS_PER_PAGE,
  MAX_TEXT_TABLE_CELL_WIDTH,
  MAX_TEXT_TABLE_CELL_WORDS,
  MAX_TEXT_TABLE_LONG_CELL_WORDS,
  MIN_TEXT_TABLE_COLUMNS,
  MIN_TEXT_TABLE_ROWS,
  MIN_WORD_TABLE_ROWS,
  tableGrid,
  wordTableDoubt,
  type GridCellInput,
} from "./table-grid";
import { expectRatioBelow } from "@/tests/time-bound";

/**
 * #28 slice 2 (tables): the grid a recognised table is written on. Each
 * row's cells arrive in xMin order (flow.ts sorts them); the grid's spans are
 * `columns()`'s chained x-ranges, and `col[r][c]` is the span cell c of row r
 * falls in.
 */
const cell = (xMin: number, xMax: number): GridCellInput => ({ xMin, xMax });
/** A cell whose every read of its x-range is counted: work, not time. */
const countedCell = (
  xMin: number,
  xMax: number,
  read: () => void,
): GridCellInput => ({
  get xMin() {
    read();
    return xMin;
  },
  get xMax() {
    read();
    return xMax;
  },
});

/** One time-boxed sample lasts at least this long, so a timer tick is noise. */
const SAMPLE_MS = 100;

/**
 * Each function's best time per call over `reps` rounds, the functions
 * interleaved inside every round (so a load change reaches all sides), each
 * sample looping until SAMPLE_MS has passed. Each function runs once
 * before, to pay what a first call pays.
 */
function interleavedBest(fns: readonly (() => unknown)[], reps = 5): number[] {
  for (const fn of fns) fn();
  const best = fns.map(() => Infinity);
  for (let k = 0; k < reps; k++)
    fns.forEach((fn, i) => {
      let calls = 0;
      let spent = 0;
      const t0 = performance.now();
      do {
        fn();
        calls += 1;
        spent = performance.now() - t0;
      } while (spent < SAMPLE_MS);
      best[i] = Math.min(best[i]!, spent / calls);
    });
  return best;
}

const PAGE = {
  cells: MAX_TABLE_CELLS_PER_PAGE,
  slots: MAX_TABLE_SLOTS_PER_PAGE,
};

describe("tableGrid", () => {
  it("chains overlapping x-ranges into spans and puts each cell in its own", () => {
    const grid = tableGrid(
      [
        [cell(50, 85), cell(160, 175), cell(270, 285)],
        [cell(50, 77), cell(160, 184), cell(270, 294)],
      ],
      PAGE,
    );
    expect(grid).toEqual({
      spans: [
        [50, 85],
        [160, 184],
        [270, 294],
      ],
      col: [
        [0, 1, 2],
        [0, 1, 2],
      ],
    });
  });

  it("an empty column in a row keeps the next value in ITS column, not shifted left", () => {
    const grid = tableGrid(
      [
        [cell(72, 100), cell(300, 320), cell(420, 450)],
        [cell(72, 110), cell(420, 452)],
      ],
      PAGE,
    );
    if (typeof grid === "string") throw new Error(grid);
    expect(grid.col[1]).toEqual([0, 2]);
  });

  it("two cells of one row that chain into one span share it, in xMin order", () => {
    // SPANNING_TABLE's shape: a header cell over two sub-columns.
    const grid = tableGrid(
      [
        [cell(60, 95), cell(200, 314)],
        [cell(200, 215), cell(280, 295), cell(360, 375)],
        [cell(60, 87), cell(200, 224), cell(280, 304), cell(360, 384)],
      ],
      PAGE,
    );
    if (typeof grid === "string") throw new Error(grid);
    expect(grid.spans).toEqual([
      [60, 95],
      [200, 314],
      [360, 384],
    ]);
    expect(grid.col).toEqual([
      [0, 1],
      [1, 1, 2],
      [0, 1, 1, 2],
    ]);
  });

  it("refuses a grid of one column, and one of more than Word's 63", () => {
    expect(tableGrid([[cell(0, 10)], [cell(5, 20)]], PAGE)).toBe("one-column");
    const wide = (n: number) =>
      Array.from({ length: n }, (_, k) => cell(k * 10, k * 10 + 5));
    const at = tableGrid([wide(63), wide(63)], PAGE);
    expect(typeof at === "string" ? at : at.spans.length).toBe(63);
    expect(tableGrid([wide(64), wide(64)], PAGE)).toBe("columns");
  });

  it("refuses a table over the cell cap, or over what the page has left, before chaining", () => {
    const row = [cell(0, 5), cell(10, 15)];
    const rows = Array.from({ length: MAX_TABLE_CELLS / 2 + 1 }, () => row);
    expect(tableGrid(rows, PAGE)).toBe("cells");
    expect(tableGrid([row, row], { cells: 3, slots: 100 })).toBe("cells");
    // Slots count the empties: 2 rows x 3 spans = 6 slots.
    expect(
      tableGrid(
        [
          [cell(0, 5), cell(10, 15)],
          [cell(0, 5), cell(20, 25)],
        ],
        { cells: 100, slots: 5 },
      ),
    ).toBe("cells");
  });

  it('refuses ("order") rather than throws when a row is not in xMin order', () => {
    expect(
      tableGrid(
        [
          [cell(100, 120), cell(0, 10)],
          [cell(0, 10), cell(100, 120)],
        ],
        PAGE,
      ),
    ).toBe("order");
  });

  /**
   * WAS `ms < 50 * max(control, 1)`: one cold tableGrid sample against one
   * warm chainColumns sample of the same cells (ci-flake audit 2026-11-19,
   * table-grid.test.ts:136). It passed both O(n^2) mutants the audit built —
   * a column lookup by scan in tableGrid (ratio 7.7-9.4 against 50) and a
   * copying push in chainColumns (1.1-1.2: the control slows down with the
   * subject) — and its 50 ms floor sat under a stall CI had already shown.
   *
   * Now, speed-independent first: the work counted as reads of the cells'
   * x-ranges, at 10,000 cells against 1,250. The sort and the chaining read
   * them a near-linear number of times (8.06x for the 8x step, counted on
   * this input); an insertion sort reads them per pair, about 64x. 23 is the
   * geometric mean, so either side has about 2.8x before it crosses, at any
   * runner speed. The count cannot see work that never reads a cell (the
   * scan mutant compares identities); the chainColumns test below and the
   * chunked ratio here carry that. The chunked ratio ASSERTS since the
   * 2026-11-29 calibration (10 CI runs, 4 on slow runners, CI max 1.37
   * against 3); chainColumns stays measure mode (pending: its bound 4 is
   * under 2x its CI max 2.14).
   */
  it("a 10,000-cell table is gridded in bounded time", () => {
    const rowsOf = (n: number, read: () => void = () => {}) =>
      Array.from({ length: n }, () => [
        countedCell(0, 5, read),
        countedCell(10, 15, read),
      ]);
    const readsAt = (n: number) => {
      let reads = 0;
      const grid = tableGrid(
        rowsOf(n, () => (reads += 1)),
        PAGE,
      );
      return { reads, grid };
    };
    const full = readsAt(5_000);
    const eighth = readsAt(625);
    const columns =
      typeof full.grid === "string" ? full.grid : full.grid.col.length;
    expect(columns).toBe(5_000);
    // Health: the counter saw the work (a dead getter reads 0, ratio NaN).
    expect(eighth.reads).toBeGreaterThan(625 * 2);
    const readGrowth = full.reads / eighth.reads;
    const nearLinear = readGrowth < 23;
    expect(nearLinear, `reads ${full.reads} / ${eighth.reads}`).toBe(true);

    // The time: the whole table against the same cells in 16 chunks of a
    // sixteenth, interleaved, time-boxed samples, best per call. Same
    // volume, so a uniform slowdown cancels; at the cap the separation is
    // capped near 12x (fixed 1.13-1.35, scan mutant 6.5-7.3 on the dev
    // host), which is why it only records until CI shows its spread.
    const rows = rowsOf(16 * 312);
    const chunks = Array.from({ length: 16 }, (_, i) =>
      rows.slice(i * 312, (i + 1) * 312),
    );
    const [whole, parts] = interleavedBest([
      () => tableGrid(rows, PAGE),
      () => {
        for (const part of chunks) tableGrid(part, PAGE);
      },
    ]);
    expectRatioBelow("table-grid-whole-vs-chunked", whole!, parts!, 3, {});
  });

  /**
   * chainColumns has no cell cap, so its cost shape is timed beyond the
   * table's: 40,000 cells in one call against the same 40,000 in 16 calls of
   * 2,500. Dev host (busy): fixed 1.16-1.30; a copying push (`[...group,
   * c]`) 7.0-9.0 at 10-20k and 33 at 40k. Bound 4: measure mode until CI
   * prints its own spread (rule: bound >= 2x the CI max). The 30 s timeout
   * is for a quadratic mutant (about 1.4 s a call) to end on this ratio,
   * not on the 5 s default.
   */
  it("chainColumns stays near-linear past the table cap", () => {
    const cellsOf = (n: number) =>
      Array.from({ length: n }, (_, i) => (i % 2 ? cell(10, 15) : cell(0, 5)));
    const large = cellsOf(40_000);
    const chunks = Array.from({ length: 16 }, () => cellsOf(2_500));
    const volume = chunks.reduce((k, c) => k + c.length, 0);
    expect(volume).toBe(large.length);
    const spans = chainColumns(large).spans.length;
    expect(spans).toBe(2);
    const [one, sixteen] = interleavedBest([
      () => chainColumns(large),
      () => {
        for (const c of chunks) chainColumns(c);
      },
    ]);
    expectRatioBelow("chain-columns-one-vs-chunked", one!, sixteen!, 4, {
      mode: "measure",
    });
  }, 30_000);

  it("holds Word's limit equal to the reader's", () => {
    expect(MAX_TABLE_COLUMNS).toBe(MAX_GRID_COLUMNS);
  });
});

/**
 * Review round 2 (2026-11-15): a grid whose geometry is sound is still kept
 * as tabbed rows when the table is doubtful (`wordTableDoubt`). Each case is
 * one the review built as a FALSE Word table on the branch; each reason is
 * shown firing on its own, and a real table passing all of them.
 */
describe("wordTableDoubt", () => {
  /** Rows of [x, text] cells, gridded by the real tableGrid. */
  const doubt = (rows: [number, string][][]) => {
    const cells = rows.map((row) =>
      row.map(([x, text]) => ({ xMin: x, xMax: x + 6 * text.length, text })),
    );
    const grid = tableGrid(cells, PAGE);
    if (typeof grid === "string") throw new Error(grid);
    return wordTableDoubt(cells, grid);
  };

  it("POSITIVE CONTROL: an invoice table with a figure column is a Word table", () => {
    expect(
      doubt([
        [
          [72, "Item"],
          [300, "Qty"],
          [420, "Price"],
        ],
        [
          [72, "Widget"],
          [300, "2"],
          [420, "9.50"],
        ],
        [
          [72, "Gadget"],
          [420, "12.00"],
        ],
        [
          [72, "Gizmo"],
          [300, "5"],
          [420, "3.25"],
        ],
      ]),
    ).toBeNull();
  });

  it('"rows": a two-line running header is not a Word table', () => {
    expect(MIN_WORD_TABLE_ROWS).toBe(3);
    expect(
      doubt([
        [
          [50, "Annual Report 2026"],
          [470, "2026"],
        ],
        [
          [50, "Section 3 Results"],
          [470, "4"],
        ],
      ]),
    ).toBe("rows");
  });

  it('"numbers": a letterhead has no column of figures', () => {
    expect(
      doubt([
        [
          [50, "ACME Corporation"],
          [430, "Invoice 1042"],
        ],
        [
          [50, "12 Harbour Road"],
          [430, "Date 2026-11-15"],
        ],
        [
          [50, "Dhaka 1207"],
          [430, "Due 2026-12-15"],
        ],
      ]),
    ).toBe("numbers");
  });

  it('"numbers": a sidebar of names beside prose of a caseless script', () => {
    expect(
      doubt([
        [
          [50, "Rahim"],
          [200, "আমাদের প্রতিষ্ঠান গত বছর অনেক নতুন"],
        ],
        [
          [50, "Karim"],
          [200, "গ্রাহকের কাছে পৌঁছেছে এবং সেবার মান"],
        ],
        [
          [50, "Salma"],
          [200, "আরও উন্নত করেছে যা সবার কাছে"],
        ],
      ]),
    ).toBe("numbers");
  });

  it('"numbers": a list numbered "1." "2." "3." is not a figure column', () => {
    expect(
      doubt([
        [
          [50, "1."],
          [120, "Open the file"],
        ],
        [
          [50, "2."],
          [120, "Choose a page"],
        ],
        [
          [50, "3."],
          [120, "Press Save"],
        ],
      ]),
    ).toBe("numbers");
  });

  it('"prose": sentences set beside a table are not its third column', () => {
    expect(
      doubt([
        [
          [50, "Item"],
          [150, "Qty"],
          [330, "Sales rose sharply."],
        ],
        [
          [50, "Widget"],
          [150, "2"],
          [330, "Margins held firm."],
        ],
        [
          [50, "Gadget"],
          [150, "7"],
          [330, "Outlook remains good."],
        ],
      ]),
    ).toBe("prose");
  });

  it('"header": a heading that does not overlap its values heads no column alone', () => {
    // REPORT_TABLES_BBOX's second table, its words' x-ranges as captured.
    const cells = [
      [
        { xMin: 60, xMax: 90, text: "Office" },
        { xMin: 160, xMax: 184, text: "Staff" },
        { xMin: 240, xMax: 285, text: "Manager" },
      ],
      [
        { xMin: 60, xMax: 92, text: "London" },
        { xMin: 203, xMax: 215, text: "12" },
        { xMin: 240, xMax: 300, text: "Ada Lovelace" },
      ],
      [
        { xMin: 60, xMax: 100, text: "New York" },
        { xMin: 203, xMax: 215, text: "30" },
        { xMin: 240, xMax: 300, text: "Grace Hopper" },
      ],
    ];
    const grid = tableGrid(cells, PAGE);
    if (typeof grid === "string") throw new Error(grid);
    // The geometry alone puts "Staff" over an empty column of its own.
    expect(grid.spans).toHaveLength(4);
    expect(grid.col[0]).toEqual([0, 1, 3]);
    expect(grid.col[1]).toEqual([0, 2, 3]);
    expect(wordTableDoubt(cells, grid)).toBe("header");
  });

  it("isNumberCell: figures, dates, codes and amounts; not words, list numbers or labels", () => {
    const yes = [
      "12",
      "1,250.00",
      "$3,400.50",
      "41%",
      "2026-01-05",
      "A-100",
      "Q1",
      "(300)",
      "$ 4.50",
      "1 200",
      "১২৩",
    ];
    const no = [
      "Total",
      "Page 4",
      "Invoice 1042",
      "12 Harbour Road",
      "1.",
      "a)",
      "iv.",
      "Due 2026-12-15",
      "收入增长了20%左右",
    ];
    expect(yes.filter((t) => !isNumberCell(t))).toEqual([]);
    expect(no.filter((t) => isNumberCell(t))).toEqual([]);
  });
});

/**
 * Audit wave 2 pdf-to-word#2 (2026-11-28): a table with NO column of figures
 * — a staff list of names and roles — was
 * always tabbed rows ("numbers"). It is now a Word table when it is clearly
 * a table of short entries (`isTextTable`): at least MIN_TEXT_TABLE_ROWS
 * rows, every cell short, every row with an entry in the first column, and
 * no column that is only list numbering or bullets. Each false table the
 * round-2 review built stays refused, each on the leg named.
 */
describe("text-only tables (pdf-to-word#2)", () => {
  const doubt = (rows: [number, string][][]) => {
    const cells = rows.map((row) =>
      row.map(([x, text]) => ({ xMin: x, xMax: x + 6 * text.length, text })),
    );
    const grid = tableGrid(cells, PAGE);
    if (typeof grid === "string") throw new Error(grid);
    return wordTableDoubt(cells, grid);
  };
  const STAFF: [number, string][][] = [
    [
      [72, "Name"],
      [220, "City"],
      [380, "Role"],
    ],
    [
      [72, "Ada"],
      [220, "London"],
      [380, "Engineer"],
    ],
    [
      [72, "Grace"],
      [220, "Arlington"],
      [380, "Admiral"],
    ],
    [
      [72, "Jamal"],
      [220, "Dhaka"],
      [380, "Physicist"],
    ],
  ];

  it("a staff list of names, cities and roles (four rows, no figures) is a Word table", () => {
    expect(doubt(STAFF)).toBeNull();
  });

  // INVERTED 2026-11-28 (review of pdf-to-word#2): this held a two-column
  // form grid as a Word table (toBeNull). The same rule turned a four-line
  // letterhead and a signature block into bordered tables, so a table with
  // no figures now needs MIN_TEXT_TABLE_COLUMNS columns, and a form's
  // labels and values, two columns, stays tabbed rows.
  it('"numbers": a two-column form grid of labels and values stays tabbed', () => {
    expect(MIN_TEXT_TABLE_COLUMNS).toBe(3);
    expect(
      doubt([
        [
          [72, "Full name"],
          [240, "Rahim Uddin"],
        ],
        [
          [72, "Email"],
          [240, "rahim@example.com"],
        ],
        [
          [72, "Department"],
          [240, "Accounts"],
        ],
        [
          [72, "Manager"],
          [240, "Salma Begum"],
        ],
      ]),
    ).toBe("numbers");
  });

  it('"numbers": a two-column signature block of four lines stays tabbed', () => {
    expect(
      doubt(
        [
          ["Yours sincerely,", "Approved by"],
          ["Rahim Uddin", "Salma Begum"],
          ["Head of Accounts", "Managing Director"],
          ["Acme Trading Ltd", "Acme Trading Ltd"],
        ].map(([a, b]) => [
          [72, a!],
          [340, b!],
        ]),
      ),
    ).toBe("numbers");
  });

  // INVERTED 2026-11-29 (audit wave 2 pdf-to-word#2, second slice): this
  // read '"numbers": the same staff list with three rows stays tabbed' and
  // pinned MIN_TEXT_TABLE_ROWS at 4, a floor kept for the three-line
  // letterhead in two columns, which MIN_TEXT_TABLE_COLUMNS now refuses on
  // its own. A three-row table needs a first row without figures instead
  // (the three-column letterhead below).
  it("the same staff list with three rows is a Word table", () => {
    expect(MIN_TEXT_TABLE_ROWS).toBe(3);
    expect(doubt(STAFF.slice(0, 3))).toBeNull();
  });

  it('"numbers": a three-row table whose first row holds a figure stays tabbed (a three-column letterhead)', () => {
    expect(
      doubt(
        [
          ["ACME Corporation", "Phone 01711", "Invoice 1042"],
          ["12 Harbour Road", "Fax 0255", "Date 2026-11-15"],
          ["Dhaka 1207", "acme.example", "Due 2026-12-15"],
        ].map(([a, b, c]) => [
          [50, a!],
          [230, b!],
          [430, c!],
        ]),
      ),
    ).toBe("numbers");
    // The same first row is fine with a fourth row: the floor is for three.
  });

  it('"rows": two rows stay tabbed, however many columns (a running header)', () => {
    expect(
      doubt([
        [
          [50, "Acme Ltd"],
          [250, "Internal"],
          [450, "Confidential"],
          [520, "Draft"],
        ],
        [
          [50, "Section 3"],
          [250, "Results"],
          [450, "Page 4"],
          [520, "Final"],
        ],
      ]),
    ).toBe("rows");
  });

  const DESCRIBED: [number, string][][] = [
    [
      [50, "Lead"],
      [140, "Team"],
      [260, "What it does"],
    ],
    [
      [50, "Rahim"],
      [140, "Accounts"],
      [260, "Pays suppliers and sends every invoice"],
    ],
    [
      [50, "Salma"],
      [140, "Design"],
      [260, "Draws the packaging and the shop signs"],
    ],
    [
      [50, "Jamal"],
      [140, "Support"],
      [260, "Answers customer calls on weekdays"],
    ],
  ];

  it("a last column of longer descriptions (up to the long limit) is a Word table", () => {
    expect(MAX_TEXT_TABLE_LONG_CELL_WORDS).toBe(12);
    expect(doubt(DESCRIBED)).toBeNull();
  });

  it('"numbers": a long entry outside the last column stays tabbed', () => {
    const middle = DESCRIBED.map((r) => [...r]);
    middle[2]![1] = [140, "Design and print studio"];
    expect(doubt(middle)).toBe("numbers");
  });

  it('"numbers": a last-column entry past the long limit stays tabbed', () => {
    const over = DESCRIBED.map((r) => [...r]);
    over[1]![2] = [
      260,
      "Pays every supplier and sends each invoice on the first working day of the month",
    ];
    expect(over[1]![2]![1].split(" ").length).toBeGreaterThan(
      MAX_TEXT_TABLE_LONG_CELL_WORDS,
    );
    expect(doubt(over)).toBe("numbers");
  });

  it('"numbers": prose in a script without capitals beside names and roles stays tabbed', () => {
    expect(
      doubt(
        [
          ["Rahim", "Editor", "আমাদের প্রতিষ্ঠান গত বছর অনেক নতুন"],
          ["Karim", "Design", "গ্রাহকের কাছে পৌঁছেছে এবং সেবার মান"],
          ["Salma", "Sales", "আরও উন্নত করেছে যা সবার কাছে"],
          ["Nasrin", "Support", "প্রশংসিত হয়েছে এই বছরেও আমরা"],
        ].map(([a, b, c]) => [
          [50, a!],
          [140, b!],
          [260, c!],
        ]),
      ),
    ).toBe("numbers");
  });

  it('"numbers": a cell of four or more words outside the last column is text, not a table entry', () => {
    // CHANGED 2026-11-29: the long cell was in the LAST column (Role), which
    // may now hold a short description (MAX_TEXT_TABLE_LONG_CELL_WORDS); the
    // rule this pins is the one every other column keeps.
    const long = STAFF.map((r) => [...r]);
    long[2]![1] = [220, "Arlington in northern Virginia"];
    expect(MAX_TEXT_TABLE_CELL_WORDS).toBe(3);
    // One fewer than flow.ts's LONG_CELL_WORDS, as its docblock says.
    expect(MAX_TEXT_TABLE_CELL_WORDS).toBe(LONG_CELL_WORDS - 1);
    expect(doubt(long)).toBe("numbers");
  });

  it('"numbers": a cell wider than the character limit is text', () => {
    const wide = STAFF.map((r) => [...r]);
    wide[1]![1] = [220, "Llanfairpwllgwyngyllgogery"];
    expect([..."Llanfairpwllgwyngyllgogery"].length).toBeGreaterThan(
      MAX_TEXT_TABLE_CELL_WIDTH,
    );
    expect(doubt(wide)).toBe("numbers");
  });

  it('"numbers": two columns of Chinese prose, four lines each, stay tabbed', () => {
    expect(
      doubt(
        [
          ["我们公司去年取得了很好的成绩", "今年我们将继续扩大市场份额"],
          ["收入增长了百分之二十左右", "并在亚洲开设新的分公司"],
          ["成本也得到了有效的控制", "同时加强研发投入和人才"],
          ["员工人数也有所增加", "培养计划以支持长期发展"],
        ].map(([a, b]) => [
          [50, a!],
          [320, b!],
        ]),
      ),
    ).toBe("numbers");
  });

  // Three columns since 2026-11-28 (MIN_TEXT_TABLE_COLUMNS); the same two
  // columns alone are "numbers", the case below.
  it("POSITIVE CONTROL: short Chinese entries in a four-row, three-column grid are a Word table", () => {
    expect(
      doubt(
        [
          ["姓名", "部门", "职位"],
          ["王伟", "财务部", "经理"],
          ["李娜", "市场部", "主管"],
          ["张敏", "研发部", "工程师"],
        ].map(([a, b, c]) => [
          [50, a!],
          [220, b!],
          [400, c!],
        ]),
      ),
    ).toBeNull();
  });

  it('"numbers": the same Chinese entries in two columns stay tabbed', () => {
    expect(
      doubt(
        [
          ["姓名", "部门"],
          ["王伟", "财务部"],
          ["李娜", "市场部"],
          ["张敏", "研发部"],
        ].map(([a, b]) => [
          [50, a!],
          [320, b!],
        ]),
      ),
    ).toBe("numbers");
  });

  it('"numbers": a numbered list of four short steps stays tabbed', () => {
    expect(
      doubt(
        ["Open the file", "Choose a page", "Press Save", "Close it"].map(
          (t, k) => [
            [50, `${k + 1}.`],
            [120, t],
          ],
        ),
      ),
    ).toBe("numbers");
  });

  it('"numbers": a bulleted list of four short items stays tabbed', () => {
    expect(
      doubt(
        ["Milk", "Bread", "Eggs", "Rice"].map((t) => [
          [50, "•"],
          [70, t],
        ]),
      ),
    ).toBe("numbers");
  });

  it('"numbers": a row with nothing in the first column stays tabbed', () => {
    const gap: [number, string][][] = STAFF.map((r) => [...r]);
    gap[2] = gap[2]!.slice(1);
    expect(doubt(gap)).toBe("numbers");
  });

  it('"rows", "prose" and "header" still come first', () => {
    expect(doubt(STAFF.slice(0, 2))).toBe("rows");
    const prose = STAFF.map((r) => [...r]);
    prose[1]![2] = [380, "Sales rose."];
    prose[2]![2] = [380, "Costs fell."];
    expect(doubt(prose)).toBe("prose");
  });
});

describe("the copy's numbers are the rule's (pdf-to-word#2)", () => {
  it("PDF_TO_WORD_TEXT_TABLE names MIN_TEXT_TABLE_ROWS and MAX_TEXT_TABLE_CELL_WORDS", async () => {
    const { PDF_TO_WORD_TEXT_TABLE } = await import("@/lib/tools/tool-facts");
    const spelled = ["zero", "one", "two", "three", "four", "five", "six"];
    expect(PDF_TO_WORD_TEXT_TABLE).toContain(
      `at least ${spelled[MIN_TEXT_TABLE_ROWS]} rows`,
    );
    expect(PDF_TO_WORD_TEXT_TABLE).toContain(
      `up to ${spelled[MAX_TEXT_TABLE_CELL_WORDS]} words`,
    );
    expect(PDF_TO_WORD_TEXT_TABLE).toContain(
      `${spelled[MIN_TEXT_TABLE_ROWS]} rows and ${spelled[MIN_TEXT_TABLE_COLUMNS]} columns`,
    );
    // 2026-11-29: the last column's long limit, and the refusal list's.
    const long = [
      "zero",
      "one",
      "two",
      "three",
      "four",
      "five",
      "six",
      "seven",
      "eight",
      "nine",
      "ten",
      "eleven",
      "twelve",
      "thirteen",
      "fourteen",
    ][MAX_TEXT_TABLE_LONG_CELL_WORDS];
    expect(PDF_TO_WORD_TEXT_TABLE).toContain(
      `last column may also hold a short description of up to ${long} words`,
    );
    const { toolContent } = await import("@/lib/tools/content");
    const served = JSON.stringify(toolContent);
    expect(served).toContain(`(more than ${long} in its last column`);
    expect(served).toContain(
      `a figure in its first row when it has only ${spelled[MIN_TEXT_TABLE_ROWS]} rows`,
    );
    // Its own time limit, as the test below has: importing every tool
    // page's content cold runs past vitest's 5 s default under a
    // file-parallel run. A limit, not a timing check.
  }, 30_000);

  /**
   * Review of pdf-to-word#2 (2026-11-28): the tables FAQ's refusal list and
   * the guides' sentences were literals, held only by pinned constants, so a
   * constant changed with the derived phrase left them stale. This test
   * DISCOVERS every served sentence of each shape (every tool page and every
   * guide) and reads its numbers back against the rule's constants. A
   * "rows of short entries" with no column count is an over-claim since
   * MIN_TEXT_TABLE_COLUMNS, and is refused wherever it appears.
   */
  it("every served sentence of the rule's shapes states the rule's numbers", async () => {
    const { toolContent } = await import("@/lib/tools/content");
    const { guides } = await import("@/lib/guides");
    const corpus = JSON.stringify([toolContent, guides]);
    const spelled = ["zero", "one", "two", "three", "four", "five", "six"];
    const n = (word: string) => spelled.indexOf(word);
    const grid = [
      ...corpus.matchAll(
        /at least ([a-z]+) rows and ([a-z]+) columns of short entries/g,
      ),
    ];
    const refusals = [
      ...corpus.matchAll(
        /no column of figures that has fewer than ([a-z]+) rows or ([a-z]+) columns, an entry of more than ([a-z]+) words/g,
      ),
    ];
    const words = [
      ...corpus.matchAll(/short entries of up to ([a-z]+) words/g),
    ];
    // Health: the intro, the two FAQ answers, the keep answer and two
    // guides; the tables FAQ's refusal list; the long form's word limit.
    expect(grid.length).toBeGreaterThanOrEqual(5);
    expect(refusals.length).toBeGreaterThanOrEqual(1);
    expect(words.length).toBeGreaterThanOrEqual(1);
    expect(
      grid.filter(
        (m) =>
          n(m[1]!) !== MIN_TEXT_TABLE_ROWS ||
          n(m[2]!) !== MIN_TEXT_TABLE_COLUMNS,
      ),
    ).toEqual([]);
    expect(
      refusals.filter(
        (m) =>
          n(m[1]!) !== MIN_TEXT_TABLE_ROWS ||
          n(m[2]!) !== MIN_TEXT_TABLE_COLUMNS ||
          n(m[3]!) !== MAX_TEXT_TABLE_CELL_WORDS,
      ),
    ).toEqual([]);
    expect(words.filter((m) => n(m[1]!) !== MAX_TEXT_TABLE_CELL_WORDS)).toEqual(
      [],
    );
    expect(
      [...corpus.matchAll(/at least [a-z]+ rows of short entries/g)].map(
        (m) => m[0],
      ),
    ).toEqual([]);
    // Its own time limit: the two imports load every tool page and guide
    // cold, 1.2 s alone and past vitest's 5 s default under a file-parallel
    // run (verifier of lane w2r, 2026-11-28). A limit, not a timing check.
  }, 30_000);
});
