import JSZip from "jszip";
import { describe, expect, it } from "vitest";
import {
  columnRef,
  mostFromRight,
  parseSheetNumber,
  SheetStyles,
  worksheetXml,
} from "./sheet-cells";
import { decodeCellRef, readXlsxSheet } from "./sheet-read";
import { buildWorkbook } from "./workbook-write";
import { serialDay, shownDate } from "@/tests/shown-date";

describe("columnRef", () => {
  it("matches the reader's independent decoding for every column Excel has", () => {
    // 16,384 columns (A…XFD). The reader decodes letters on its own, so a
    // writer that clamps (the old `Math.min(ci, 25)`) or skips cannot agree.
    const seen = new Set<string>();
    for (let i = 0; i < 16_384; i++) {
      const ref = columnRef(i);
      expect(decodeCellRef(`${ref}1`).column).toBe(i);
      seen.add(ref);
    }
    expect(seen.size).toBe(16_384);
    expect(columnRef(16_383)).toBe("XFD");
  });

  it("names the boundaries Excel users know", () => {
    expect([0, 25, 26, 27, 29, 51, 52, 701, 702].map(columnRef)).toEqual([
      "A",
      "Z",
      "AA",
      "AB",
      "AD",
      "AZ",
      "BA",
      "ZZ",
      "AAA",
    ]);
  });
});

describe("parseSheetNumber — a number only when the WHOLE text is one", () => {
  // Both directions of the corpus: every shape that must become a number, and
  // every near-miss that must stay text exactly as printed.
  const NUMBERS: [string, string, string][] = [
    ["0", "0", "0"],
    ["7", "7", "0"],
    ["2026", "2026", "0"],
    ["0.5", "0.5", "0.0"],
    ["980.25", "980.25", "0.00"],
    ["1,250.00", "1250.00", "#,##0.00"],
    ["1,234,567", "1234567", "#,##0"],
    ["-42", "-42", "0"],
    ["−3.5", "-3.5", "0.0"],
    ["$3,400.50", "3400.50", '"$"#,##0.00'],
    ["-$3.00", "-3.00", '"$"0.00'],
    ["$-3.00", "-3.00", '"$"0.00'],
    ["£12", "12", '"£"0'],
    ["€1,000", "1000", '"€"#,##0'],
    ["৳500", "500", '"৳"0'],
    ["12.5%", "0.125", "0.0%"],
    ["100%", "1", "0%"],
    ["0.5%", "0.005", "0.0%"],
    ["-7%", "-0.07", "0%"],
    ["123456789012345", "123456789012345", "0"],
    // Audit pdf-to-excel#4 (2026-11-08): lakh grouping, accounting negatives
    // and real dates. Each was in TEXTS below until then.
    ["₹1,25,000.00", "125000.00", LAKH('"₹"', ".00")],
    ["৳12,50,000", "1250000", LAKH('"৳"', "")],
    ["12,34,567", "1234567", LAKH("", "")],
    ["1,23,45,678", "12345678", LAKH("", "")],
    ["-1,25,000", "-125000", "#,##0"],
    ["(1,250.00)", "-1250.00", "#,##0.00;(#,##0.00)"],
    ["(1,250)", "-1250", "#,##0;(#,##0)"],
    ["(12.50)", "-12.50", "0.00;(0.00)"],
    ["($3,400.50)", "-3400.50", '"$"#,##0.00;("$"#,##0.00)'],
    ["(₹1,25,000)", "-125000", '"₹"#,##0;("₹"#,##0)'],
    ["1,250.00-", "-1250.00", "#,##0.00;#,##0.00-"],
    ["980.25-", "-980.25", "0.00;0.00-"],
  ];
  /** The display format of a lakh-grouped amount: 1,25,000 and 1,00,00,000. */
  function LAKH(currency: string, fraction: string): string {
    return `[>=10000000]${currency}##\\,##\\,##\\,##0${fraction};[>=100000]${currency}##\\,##\\,##0${fraction};${currency}##,##0${fraction}`;
  }
  const DATES: [string, string, string][] = [
    ["2026-01-05", "46027", "yyyy-mm-dd"],
    ["1900-03-01", "61", "yyyy-mm-dd"],
    ["2024-02-29", "45351", "yyyy-mm-dd"],
    ["12 March 2024", "45363", "d mmmm yyyy"],
    ["05 Jan 2026", "46027", "dd mmm yyyy"],
    // 2026-12-23: the spellings bank statements print. Until then only the
    // single-space, title-case ones above were dates; "Jan 5, 2026",
    // "5 Sept 2026" and "5 march 2026" were pinned in TEXTS below.
    ["2026/01/05", "46027", "yyyy\\/mm\\/dd"],
    ["05-Jan-2026", "46027", "dd-mmm-yyyy"],
    ["5-January-2026", "46027", "d-mmmm-yyyy"],
    ["05/Jan/2026", "46027", "dd\\/mmm\\/yyyy"],
    ["05 JAN 2026", "46027", "dd mmm yyyy"],
    ["Jan 05, 2026", "46027", "mmm dd, yyyy"],
    ["Jan 5, 2026", "46027", "mmm d, yyyy"],
    ["January 5, 2026", "46027", "mmmm d, yyyy"],
    ["January 5 2026", "46027", "mmmm d yyyy"],
    ["5 march 2026", "46086", "d mmmm yyyy"],
    ["5 Sept 2026", "46270", "d mmm yyyy"],
    // A leap day by name, and years outside this decade.
    ["29-Feb-2024", "45351", "d-mmm-yyyy"],
    ["Feb 29, 2024", "45351", "mmm d, yyyy"],
    ["05-Jan-1998", "35800", "dd-mmm-yyyy"],
    // A no-break space or a typographic hyphen looks like the plain one.
    ["05\u00A0Jan\u00A02026", "46027", "dd mmm yyyy"],
    ["05\u202FJan\u202F2026", "46027", "dd mmm yyyy"],
    ["05\u2010Jan\u20102026", "46027", "dd-mmm-yyyy"],
    ["2026\u201101\u201105", "46027", "yyyy-mm-dd"],
  ];
  const TEXTS = [
    "",
    "00123",
    "0012",
    "0,123",
    "1,25",
    "1.250,00",
    "1 250",
    "01/05/2026",
    // Grouping that is neither thousands nor lakh, consistently, stays text.
    "1,23,4567",
    "12,345,67",
    "1,2,345",
    "1,234,56,789",
    "123,45,678",
    // A bracket or a trailing minus only around an amount: a bare (3) is a
    // note mark, and signs never double up.
    "(3)",
    "(12)",
    "(abc)",
    "((1.00))",
    "(-1.00)",
    "-(1.00)",
    "(1.00)-",
    "-1.00-",
    "1.00--",
    "5-",
    "(12.5%)",
    "(1.250,00)",
    // Dates only when unambiguous and real.
    "2026-02-30",
    "2026-13-01",
    "2025-02-29",
    "1899-12-31",
    "1900-02-28",
    "2026-1-5",
    "31 April 2026",
    "31-Feb-2026",
    "Feb 29, 2026",
    "2026/02/30",
    "28-Feb-1900",
    "Feb 28, 1900",
    "05/01/2026",
    "05-01-2026",
    "05.01.2026",
    "05-Jan-26",
    "05 JAN 26",
    "Jan 05, 26",
    "26/01/05",
    // Mixed separators, dots, and orders nobody was promised.
    "05-Jan 2026",
    "05-Jan/2026",
    "05 Jan-2026",
    "2026-01/05",
    "2026/01-05",
    "05.Jan.2026",
    "05-Jan, 2026",
    "Jan-05-2026",
    "Jan/05/2026",
    "Jan 05,2026",
    "Jan 05 , 2026",
    "2026-Jan-05",
    "2026 Jan 05",
    "2026/1/5",
    "05  Jan  2026",
    "05Jan2026",
    // Text around a date, ordinals, other languages, no such month.
    "5th Jan 2026",
    "Jan 5th, 2026",
    "Mon 05 Jan 2026",
    "05-Jan-2026 10:30",
    "on 05-Jan-2026",
    "05-Jan-2026.",
    "05-Janvier-2026",
    "05-Ene-2026",
    "5 Mai 2026",
    "05-Janu-2026",
    "005-Jan-2026",
    "Jan 2026",
    "--5",
    "-$-5",
    "$12%",
    "12.",
    ".5",
    "1e5",
    "0x1F",
    "12 USD",
    "1234567890123456",
    "Widgets, blue",
    "Q1",
  ];

  it.each(NUMBERS)("%s → %s shown as %s", (text, value, format) => {
    expect(parseSheetNumber(text)).toEqual({ value, format });
  });

  it.each(DATES)(
    "%s is the date serial %s shown as %s",
    (text, value, format) => {
      expect(parseSheetNumber(text)).toEqual({ value, format });
    },
  );

  it("every accepted spelling, for every month and in four decades, reads back from the workbook as its own day and shows as printed", async () => {
    // Built from the parts of the rule, with the day kept beside each
    // spelling, so nothing here asks the writer what the date is.
    const MONTHS = [
      "January",
      "February",
      "March",
      "April",
      "May",
      "June",
      "July",
      "August",
      "September",
      "October",
      "November",
      "December",
    ];
    const title = (s: string) => s[0]!.toUpperCase() + s.slice(1).toLowerCase();
    const YEARS = [1998, 2019, 2026, 2031];
    const cells: { text: string; shown: string; date: number[] }[] = [];
    const everyMonth = (year: number) => (full: string, i: number) => {
      const month = i + 1;
      const mm = String(month).padStart(2, "0");
      const spelled = [full, full.slice(0, 3)];
      if (month === 9) spelled.push("Sept");
      const names = spelled.flatMap((n) => [
        n,
        n.toUpperCase(),
        n.toLowerCase(),
      ]);
      for (const day of ["5", "05", "28"]) {
        const date = [year, month, Number(day)];
        const add = (text: string, shown = text) =>
          cells.push({ text, shown, date });
        if (day.length === 2) {
          add(`${year}-${mm}-${day}`);
          add(`${year}/${mm}/${day}`);
        }
        for (const name of names) {
          // Excel has no code for a month in capitals, nor for "Sept".
          const as = title(name) === "Sept" ? "Sep" : title(name);
          for (const sep of [" ", "-", "/"])
            add([day, name, year].join(sep), [day, as, year].join(sep));
          add(`${name} ${day}, ${year}`, `${as} ${day}, ${year}`);
          add(`${name} ${day} ${year}`, `${as} ${day} ${year}`);
        }
      }
    };
    for (const year of YEARS) MONTHS.forEach(everyMonth(year));
    // Health: 12 months x 3 days x 6 names x 5 shapes, Sept, and the figures.
    expect(cells.length).toBe(
      YEARS.length * (12 * 3 * 6 * 5 + 3 * 3 * 5 + 12 * 2 * 2),
    );
    const sheet = await readXlsxSheet(
      await buildWorkbook([{ name: "S", rows: cells.map((c) => [c.text]) }]),
    );
    const problems = cells.flatMap(({ text, shown, date }, i) => {
      const cell = sheet.rows[i]!.cells[0]!;
      if (cell.type !== "number") return [`${text} is text`];
      const { year, month, day } = serialDay(cell.value);
      const got = shownDate(cell.value, cell.format);
      return [year, month, day].join() === date.join() && got === shown
        ? []
        : [`${text} is ${year}-${month}-${day}, shown as ${got}`];
    });
    expect(problems).toEqual([]);
  });

  it("every spelling that stays text reads back from the workbook byte for byte", async () => {
    const texts = TEXTS.filter((t) => t !== "");
    const sheet = await readXlsxSheet(
      await buildWorkbook([{ name: "S", rows: texts.map((t) => [t]) }]),
    );
    expect(
      sheet.rows.map((r) => [r.cells[0]?.type, r.cells[0]?.value]),
    ).toEqual(texts.map((t) => ["text", t]));
  });

  it("HEALTH: the date serials are Excel's own (1900 system, 1899-12-30 epoch)", () => {
    // Independent of the parser: days since Excel's day 0, by Date.UTC.
    const serial = (iso: string) =>
      (Date.parse(`${iso}T00:00:00Z`) - Date.UTC(1899, 11, 30)) / 86_400_000;
    for (const [text, value] of DATES.filter(([t]) => /^\d{4}-/.test(t)))
      expect(String(serial(text)), text).toBe(value);
    expect(serial("2024-03-12")).toBe(45363);
  });

  it.each(TEXTS)("%j stays text", (text) => {
    expect(parseSheetNumber(text)).toBeNull();
  });

  it("writes numbers as <v> with their format, and text as inline strings", () => {
    const styles = new SheetStyles();
    const xml = worksheetXml([["1,250.00", "00123", null, "x < y"]], styles);
    expect(xml).toContain('<c r="A1" s="1"><v>1250.00</v></c>');
    expect(xml).toContain(
      '<c r="B1" t="inlineStr"><is><t xml:space="preserve">00123</t></is></c>',
    );
    expect(xml).not.toContain('r="C1"');
    expect(xml).toContain("x &lt; y");
    // Built-in #,##0.00 is id 4: nothing custom to declare.
    expect(styles.xml()).toContain('<xf numFmtId="4"');
    expect(styles.xml()).not.toContain("<numFmts");
  });

  it("declares every custom format it hands out, once", () => {
    const styles = new SheetStyles();
    worksheetXml([["$1.00", "$2.00", "12.5%"]], styles);
    const xml = styles.xml();
    expect(xml).toContain('<numFmts count="2">');
    expect(xml).toContain('formatCode="&quot;$&quot;0.00"');
    expect(xml).toContain('formatCode="0.0%"');
    expect(xml).toContain('<cellXfs count="3">');
  });

  /**
   * Excel clips text that is wider than its column; a number or a date that
   * is wider is replaced by ########. A new column is 8.43 characters wide.
   * Until 2026-12-23 the writer named no widths, so a file opened with every
   * date, `1,234,567.89`, `₹1,25,000.00` and `(1,250.00)` as hashes.
   *
   * `needs` was MEASURED in desktop Excel (Calibri 11, 2026-12-23): the
   * narrowest column, in steps of 0.25, at which the cell shows its value.
   * The last two are the same dates in a Greek and a French Excel, whose
   * month names are longer than the printed English ones.
   */
  const NEEDS: readonly (readonly [string, number])[] = [
    ["2026-01-05", 9.5],
    ["05-Jan-2026", 10.25],
    ["05/Jan/2026", 10.5],
    ["28-May-2026", 11.25],
    ["Jan 05, 2026", 10.25],
    ["12 March 2024", 12.25],
    ["28 September 2026", 16.75],
    ["1,234,567.89", 10.75],
    ["₹1,25,000.00", 11],
    ["(1,250.00)", 8.5],
    ["123456789012345", 15],
    ["05 February 2026", 19],
    ["05-Feb-2026", 11.5],
  ];
  /** The width each column gets, by its 1-based number. */
  const widthsOf = (xml: string) =>
    new Map(
      [
        ...xml.matchAll(
          /<col min="(\d+)" max="(\d+)" width="([\d.]+)" customWidth="1"\/>/g,
        ),
      ].map((m) => {
        expect(m[1]).toBe(m[2]);
        return [Number(m[1]), Number(m[3])] as const;
      }),
    );

  it("a column with a number or a date is as wide as Excel needs to show it", () => {
    const xml = worksheetXml([NEEDS.map(([text]) => text)], new SheetStyles());
    const widths = widthsOf(xml);
    const tooNarrow = NEEDS.flatMap(([text, needs], i) => {
      expect(parseSheetNumber(text), text).not.toBeNull();
      const width = widths.get(i + 1) ?? 8.43;
      return width >= needs ? [] : [`${text}: ${width}, needs ${needs}`];
    });
    expect(tooNarrow).toEqual([]);
    // The schema's order: the widths come before the cells.
    expect(xml).toMatch(
      /<worksheet [^>]*><cols><col [\s\S]*<\/cols><sheetData>/,
    );
  });

  it("the widest number of a column decides, wherever it stands; text columns and short numbers keep Excel's own width", () => {
    const xml = worksheetXml(
      [
        ["Date", "Description of the payment", "Qty", null, "Amount"],
        ["05-Jan-2026", "Rent for the month of January", "2", null, "980.25"],
        ["28 September 2026", "x", "13", null, "1,234,567.89"],
        ["05-Jan-2026", "x", "4", null, "7"],
      ],
      new SheetStyles(),
    );
    const widths = widthsOf(xml);
    expect([...widths.keys()]).toEqual([1, 5]);
    expect(widths.get(1)).toBeGreaterThanOrEqual(16.75);
    expect(widths.get(5)).toBeGreaterThanOrEqual(10.75);
    expect(worksheetXml([["only text", "3"]], new SheetStyles())).not.toContain(
      "<col",
    );
  });

  it("a cell its caller has read keeps that reading, text included (2026-12-26)", () => {
    const styles = new SheetStyles();
    const xml = worksheetXml(
      [
        [
          { text: "1.234,56-", number: { value: "-1234.56", format: "0.00" } },
          { text: "771204", number: null },
          "771204",
        ],
      ],
      styles,
    );
    expect(xml).toContain("<v>-1234.56</v>");
    // The same digits: text where the caller says so, a number where the
    // shared reader decides.
    expect(xml.match(/771204/g)).toHaveLength(2);
    expect(xml.match(/<v>771204<\/v>/g)).toHaveLength(1);
  });

  it("widens a column for its text only when asked (2026-12-26)", () => {
    const rows = [["a".repeat(40), "b"], ["x".repeat(200), "b"], ["title"]];
    const widths = (fitText: boolean) =>
      worksheetXml(rows, new SheetStyles(), { fitText }).match(
        /width="[\d.]+"/g,
      );
    expect(widths(false)).toBeNull();
    // Up to a bound: one long line does not push the amounts off the screen.
    expect(widths(true)).toContain('width="60"');
  });

  it("drops characters XML cannot carry instead of writing a file Excel refuses", () => {
    const xml = worksheetXml([["a\u0001b\u000Cc"]], new SheetStyles());
    expect(xml).toContain(">abc<");
  });
});

describe("Arabic and Persian digits (2026-12-27)", () => {
  const ARABIC = "[$-2000000]";
  const PERSIAN = "[$-3000000]";
  it.each([
    ["٩٨٠٫٧٥", "980.75", `${ARABIC}0.00`],
    ["١٬٥٠٠", "1500", `${ARABIC}#,##0`],
    ["۱٬۵۰۰", "1500", `${PERSIAN}#,##0`],
    ["۹٪", "0.09", `${PERSIAN}0%`],
    ["-٥", "-5", `${ARABIC}0`],
    ["٠", "0", `${ARABIC}0`],
    ["$٥", "5", `${ARABIC}"$"0`],
    // Every part of a format of several says which digits it shows.
    ["(١٬٥٠٠)", "-1500", `${ARABIC}#,##0;${ARABIC}(#,##0)`],
    ["١٬٢٣٤٫٥٠-", "-1234.50", `${ARABIC}#,##0.00;${ARABIC}#,##0.00-`],
    // The Arabic separators between other digits.
    ["1٬500٫25", "1500.25", "#,##0.00"],
  ])("%s is the number %s", (text, value, format) => {
    expect(parseSheetNumber(text)).toEqual({ value, format });
  });

  it.each([
    ["a leading zero: a code or a phone number", "٠١٢٣"],
    ["a phone number", "+٩٦٦ ١١ ٢٣٤ ٥٦٧٨"],
    ["more digits than Excel keeps", "١٢٣٤٥٦٧٨٩٠١٢٣٤٥٦"],
    ["digits of two kinds", "١2"],
    ["digits of two kinds, both of these", "١۲"],
    ["the Arabic comma: a decimal point or thousands", "٣،٥"],
    ["a Persian date", "۱۴۰۵/۱۰/۲۵"],
    ["a date with the year first", "٢٠٢٦-٠١-٠٥"],
    ["a mark in brackets", "(٣)"],
    ["no digit at all", "٪"],
  ])("%s stays text: %s", (_, text) => {
    expect(parseSheetNumber(text)).toBeNull();
  });
});

describe("a sheet that opens from the right", () => {
  it("says so before its columns, in the order Excel wants, and names a window", async () => {
    const zip = await JSZip.loadAsync(
      await buildWorkbook([
        { name: "a", rows: [["1"]], rightToLeft: true },
        { name: "b", rows: [["1"]] },
      ]),
    );
    const part = (name: string) => zip.file(name)!.async("string");
    expect(await part("xl/worksheets/sheet1.xml")).toMatch(
      /<worksheet[^>]*><sheetViews><sheetView rightToLeft="1" workbookViewId="0"\/><\/sheetViews>(?:<cols>.*<\/cols>)?<sheetData>/,
    );
    expect(await part("xl/worksheets/sheet2.xml")).not.toContain("sheetView");
    expect(await part("xl/workbook.xml")).toContain(
      "<bookViews><workbookView/></bookViews><sheets>",
    );
  });

  it("one sheet of several parts takes the side of most rows, the left when equal", () => {
    const part = (rows: number, rightToLeft: boolean) => ({
      rows: [...Array.from({ length: rows }, () => ["x"]), [], [], []],
      rightToLeft,
    });
    expect(mostFromRight([part(3, true), part(2, false)])).toBe(true);
    expect(mostFromRight([part(2, true), part(3, false)])).toBe(false);
    expect(mostFromRight([part(2, true), part(2, false)])).toBe(false);
    expect(mostFromRight([])).toBe(false);
    // An empty row is no row of either.
    const blank = { rows: Array(9).fill([]), rightToLeft: false };
    expect(mostFromRight([part(2, true), blank])).toBe(true);
  });
});
