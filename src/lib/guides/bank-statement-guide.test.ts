// @vitest-environment node
/**
 * THE BANK-STATEMENT GUIDE SAYS ONLY WHAT EXTRACT TABLES DOES WITH A STATEMENT.
 *
 * Audit catalogue-missing-tools#11 (2026-11-06, re-measured 2026-12-06):
 * "bank statement to Excel" had no page. The guide that answers it walks
 * through Extract Tables, and every sentence it says about a statement's
 * columns, amounts, dates and pages is a CLAIM held here to the engine's own
 * output for a realistic statement — `bankStatementTwoPagePdf()`, two pages,
 * a letterhead and account block, Date / Description / Debit / Credit /
 * Balance, amounts like 1,250.00, Debit and Credit alternately empty.
 *
 * The word positions are the PRODUCTION WORKER IMAGE's poppler, captured
 * verbatim (`bank-statement-image-bbox.ts`), parsed by the parser the worker
 * runs, and pushed through `runTableExtract`, the ZIP writer and the XLSX
 * writer: the bytes a reader downloads, read back by readers that share no
 * code with those writers. Where a real poppler is installed it is run too
 * (skipping VISIBLY otherwise, as `engine.poppler.test.ts` does).
 *
 * The corpus runs in both directions (CLAUDE.md rule 1): every claim shape
 * must be stated by the guide, and every guide sentence about amounts,
 * columns, dates or pages must be one of the claims below.
 */
import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import JSZip from "jszip";
import { guides } from "./catalog";
import {
  STATEMENT_TEXT_CELLS,
  STATEMENT_TEXT_CODES,
  STATEMENT_TEXT_DATES,
  STATEMENT_TEXT_SUFFIXES,
} from "./statement-cells";
import { parseBboxLayout } from "@/lib/workers/pdf-text/parse";
import { nativeTableExtractDeps } from "@/lib/workers/pdf-text/native";
import { PdfTextExecError } from "@/lib/workers/pdf-text/errors";
import {
  buildTablesZip,
  runTableExtract,
  type TableExtractDeps,
} from "@/lib/workers/table-extract/engine";
import {
  readXlsxSheet,
  type SheetCellRead,
} from "@/lib/workers/ooxml/sheet-read";
import {
  SHEET_CAPITALS_DATE,
  SHEET_DATE_EXAMPLES,
} from "@/lib/jobs/sheet-number-examples";
import { serialDay, shownDate } from "@/tests/shown-date";
import { COMBINED_CSV_NAME } from "@/lib/jobs/extract-tables-options";
import { DEFAULT_RETENTION } from "@/lib/jobs/types";
import {
  findPopplerPdfToText,
  rc4EncryptedPdf,
} from "@/tests/pdf-office-fixtures";
import {
  parseCsv,
  readTablesZip,
  tablesMismatches,
} from "@/tests/table-extract-fixtures";
import {
  bankStatementTwoPagePdf,
  STATEMENT_AMOUNTS,
  STATEMENT_BANK,
  STATEMENT_COMBINED_TABLE,
  STATEMENT_DETAILS,
  STATEMENT_FOOTNOTE,
  STATEMENT_HEADER,
  STATEMENT_HEADING,
  STATEMENT_PAGE_TABLES,
} from "@/tests/fixtures/bank-statement";
import {
  IMAGE_BANK_STATEMENT_2P_BBOX,
  STATEMENT_CAPTURE_PDF_SHA256,
} from "@/tests/fixtures/bank-statement-image-bbox";

type Grid = readonly (readonly string[])[];

/** The guide, discovered: the one whose title names a bank statement. */
const subjects = guides.filter((g) => /bank statement/i.test(g.title));
const guide = subjects[0];

/** Every string anywhere in the guide, walked, split into sentences. */
function strings(value: unknown): string[] {
  if (typeof value === "string") return [value];
  if (Array.isArray(value)) return value.flatMap(strings);
  if (value && typeof value === "object")
    return Object.values(value).flatMap(strings);
  return [];
}
function sentencesOf(value: unknown): string[] {
  return strings(value).flatMap((s) =>
    s
      .split(/(?<=[.?!])\s+(?=[A-Z“"])/)
      .map((t) => t.trim())
      .filter(Boolean),
  );
}

const capturedDeps = (): TableExtractDeps => ({
  extractLayout: async () => parseBboxLayout(IMAGE_BANK_STATEMENT_2P_BBOX),
});

/** Every amount cell's CSV text, by the columns the statement prints them in. */
function amountCells(tables: readonly Grid[]): string[] {
  return tables.flatMap((rows) =>
    rows.slice(1).flatMap((row) => row.slice(2).filter(Boolean)),
  );
}

/**
 * Every cell that looks like a PIECE of an amount cut at its comma or point:
 * "85" next to "000.00", or "1," / ",250.00". Empty means none was cut.
 */
function splitAmountProblems(tables: readonly Grid[]): string[] {
  const whole = new Set(STATEMENT_AMOUNTS);
  return amountCells(tables)
    .filter((cell) => !whole.has(cell))
    .map((cell) => `"${cell}" is not an amount the statement prints`)
    .concat(
      STATEMENT_AMOUNTS.filter((a) => !amountCells(tables).includes(a)).map(
        (a) => `${a} is not a whole cell`,
      ),
    );
}

interface Downloaded {
  tables: string[][][];
  files: string[];
  sheet: Awaited<ReturnType<typeof readXlsxSheet>>;
}

async function download(
  combine: boolean,
  deps: TableExtractDeps = capturedDeps(),
): Promise<Downloaded> {
  const run = await runTableExtract(
    await bankStatementTwoPagePdf(),
    deps,
    undefined,
    { combine },
  );
  if (!run.ok) throw new Error(`extract-tables failed: ${run.kind}`);
  const zip = await JSZip.loadAsync(run.output);
  const files = Object.keys(zip.files).sort();
  const tables = combine
    ? [parseCsv(await zip.file(COMBINED_CSV_NAME)!.async("string"))]
    : (await readTablesZip(run.output)).tables;
  const sheet = await readXlsxSheet(
    await zip.file("tables.xlsx")!.async("uint8array"),
  );
  return { tables, files, sheet };
}

/**
 * The claims. Each: the shape of the guide sentence that states it, and the
 * property of the download that makes it true (empty = true).
 */
interface Claim {
  readonly id: string;
  readonly states: RegExp;
  readonly holds: (
    one: Downloaded,
    combined: Downloaded,
  ) => string[] | Promise<string[]>;
}

type Stored = "date" | "number" | "text";

/**
 * Each of `cells` as the tables.xlsx a reader downloads holds it: the ZIP
 * writer's workbook, read back by the separate reader.
 */
async function readBack(
  cells: readonly string[],
): Promise<Map<string, SheetCellRead | undefined>> {
  const zip = await JSZip.loadAsync(
    await buildTablesZip([
      { pageNumber: 1, rows: [["Value"], ...cells.map((c) => [c])] },
    ]),
  );
  const sheet = await readXlsxSheet(
    await zip.file("tables.xlsx")!.async("uint8array"),
  );
  return new Map(
    sheet.rows.slice(1).map((row, i) => [cells[i]!, row.cells[0]]),
  );
}

/** How each cell is stored: a number whose format shows a day or a year is a date. */
async function storedAs(
  cells: readonly string[],
): Promise<Map<string, Stored>> {
  return new Map(
    [...(await readBack(cells))].map(([text, cell]) => [
      text,
      !cell || cell.type === "text"
        ? "text"
        : /[dy]/.test(cell.format)
          ? "date"
          : "number",
    ]),
  );
}

/*
 * THE RULE THE GUIDE STATES, written from its words, sharing no code with
 * the writer (`parseSheetNumber`): a date is a real date only in figures
 * with the year first (2026-01-05, 2026/01/05), or with the month's English
 * name, in any letter case, and a four-digit year, in one of the shapes the
 * sentence shows; any letter beside an amount keeps it text.
 *
 * CHANGED 2026-12-23: the writer reads `05-Jan-2026`, `05/Jan/2026`,
 * `05 JAN 2026`, `Jan 05, 2026` and `2026/01/05` as dates. Until then the
 * rule here was ISO or day, title-case month and year between single spaces,
 * and those five spellings were text; that rule is kept below as a control
 * (`ruleBefore`).
 *
 * History (2026-12-06, verify of lane w5e): this file first held a 13-cell
 * corpus typed by hand, and a `dateShape` that only saw title-case months,
 * while the copy said "a date printed as 05 Jan 2026 becomes a real date"
 * and listed the shapes that stay text. The verifier added `05 JAN 2026`,
 * `05-Jan-26` and `Jan 05, 2026`: all three are text, none was named. A
 * typed corpus cannot see a spelling its author did not think of, so the
 * corpora below are GENERATED from the parts a statement date or amount is
 * spelled with, and the old hand-typed cells are kept as seeds.
 */
const MONTH_WORDS = [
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
interface PrintedDate {
  year: number;
  month: number;
  day: number;
  /** What Excel shows: the print, but with the month as Jan or January. */
  shown: string;
}
/** A month word as its number and the way Excel spells it, or null. */
function monthWord(word: string): { month: number; shown: string } | null {
  const at = MONTH_WORDS.findIndex((m) =>
    [m, m.slice(0, 3), ...(m === "September" ? ["Sept"] : [])]
      .map((s) => s.toLowerCase())
      .includes(word.toLowerCase()),
  );
  if (at < 0) return null;
  const full = MONTH_WORDS[at]!;
  return {
    month: at + 1,
    shown: word.length === full.length ? full : full.slice(0, 3),
  };
}
/** The date a cell is by the stated rule, or null when the rule says text. */
function ruleReads(cell: string): PrintedDate | null {
  for (const sep of ["-", "/"]) {
    const [y = "", m = "", d = "", ...rest] = cell.split(sep);
    if (
      rest.length === 0 &&
      [y, m, d].every((p) => /^\d+$/.test(p)) &&
      [y, m, d].map((p) => p.length).join() === "4,2,2"
    )
      return { year: +y, month: +m, day: +d, shown: cell };
  }
  const words = cell.split(/([ /-]|, )/);
  if (words.length !== 5) return null;
  const [a, sep1, b, sep2, year] = words as [
    string,
    string,
    string,
    string,
    string,
  ];
  if (!/^\d{4}$/.test(year)) return null;
  const isDay = (s: string) => /^\d{1,2}$/.test(s);
  if (isDay(a) && sep1 === sep2) {
    const month = monthWord(b);
    return (
      month && {
        year: +year,
        month: month.month,
        day: +a,
        shown: [a, sep1, month.shown, sep2, year].join(""),
      }
    );
  }
  if (isDay(b) && sep1 === " " && (sep2 === " " || sep2 === ", ")) {
    const month = monthWord(a);
    return (
      month && {
        year: +year,
        month: month.month,
        day: +b,
        shown: [month.shown, sep1, b, sep2, year].join(""),
      }
    );
  }
  return null;
}
const ruleSaysDate = (cell: string): boolean => ruleReads(cell) !== null;

/** The rule until 2026-12-23: ISO, or one space, title case, day first. */
const RULE_MONTH_BEFORE = new RegExp(
  `^(?:${MONTH_WORDS.join("|")}|${MONTH_WORDS.map((m) => m.slice(0, 3)).join("|")})$`,
);
function ruleBefore(cell: string): boolean {
  if (/^\d{4}-\d{2}-\d{2}$/.test(cell)) return true;
  const parts = /^(\d{1,2}) (\S+) (\d{4})$/.exec(cell);
  return !!parts && RULE_MONTH_BEFORE.test(parts[2]!);
}

/**
 * Cells stored as a date that is not the day printed, or that Excel shows
 * as something other than the print.
 */
function dateReadingProblems(
  read: Map<string, SheetCellRead | undefined>,
): string[] {
  return [...read].flatMap(([text, cell]) => {
    const want = ruleReads(text);
    if (!want || cell?.type !== "number") return [];
    const got = serialDay(cell.value);
    const shown = shownDate(cell.value, cell.format);
    return got.year === want.year &&
      got.month === want.month &&
      got.day === want.day &&
      shown === want.shown
      ? []
      : [`${text} is stored as ${JSON.stringify(got)}, shown as ${shown}`];
  });
}
const ruleSaysAmountIsText = (cell: string) => /\p{L}/u.test(cell);

/** The cells typed by hand on 2026-12-06, kept as seeds, and an example named. */
const HAND_TYPED_DATES = [
  "12 March 2024",
  "05-Jan-2026",
  "31-Dec-2025",
  "05-01-2026",
  "05.01.2026",
  "31.12.2025",
  "05/01/2026",
];
const HAND_TYPED_AMOUNTS = [
  "89,310.25 Cr",
  "89,310.25 Dr",
  "1,250.00 CR",
  "4,310.25 DR",
  "BDT 1,250.00",
  "Tk 1,250.00",
  "Tk 85,000.00",
];

/**
 * Every date spelling built from: a day (one or two digits), a month (three
 * months, each as Jan / January / JAN / JANUARY / jan, Sept, or its number),
 * a two- or four-digit year, in day-month-year, month-day-year and
 * year-month-day order, with each separator a statement uses, the same one
 * twice or two different ones; plus ordinals, a weekday before the date and
 * month names in other languages. Day 30 exists in every month used, so
 * every cell is a date that exists.
 */
function dateCorpus(): string[] {
  const months: { names: string[]; numbers: string[] }[] = [
    ["January", "01"],
    ["September", "09"],
    ["December", "12"],
  ].map(([full, num]) => {
    const abbr = full!.slice(0, 3);
    return {
      names: [
        abbr,
        full!,
        abbr.toUpperCase(),
        full!.toUpperCase(),
        abbr.toLowerCase(),
        ...(full === "September" ? ["Sept"] : []),
      ],
      numbers: [num!, String(Number(num))],
    };
  });
  const out = new Set<string>(HAND_TYPED_DATES);
  for (const day of ["5", "05", "30"])
    for (const { names, numbers } of months)
      for (const year of ["2026", "26"]) {
        for (const sep of [" ", "-", "/", "."]) {
          for (const m of [...names, ...numbers]) {
            out.add(`${day}${sep}${m}${sep}${year}`);
            out.add(`${year}${sep}${m}${sep}${day}`);
          }
        }
        for (const m of names) {
          out.add(`${m} ${day}, ${year}`);
          out.add(`${m} ${day} ${year}`);
          out.add(`${m}-${day}-${year}`);
          out.add(`${m} ${day},${year}`);
          out.add(`${day}-${m} ${year}`);
          out.add(`${day} ${m}-${year}`);
          out.add(`${day}/${m}-${year}`);
          out.add(`${day} ${m}, ${year}`);
          out.add(`${day}th ${m} ${year}`);
          out.add(`${m} ${day}th, ${year}`);
          out.add(`Mon ${day} ${m} ${year}`);
        }
        for (const m of ["Janvier", "Ene", "Dezember", "Dez"])
          for (const sep of [" ", "-", "/"])
            out.add(`${day}${sep}${m}${sep}${year}`);
      }
  return [...out];
}

/**
 * Every amount spelling built from four amounts (thousands and lakh
 * grouping) and the marks a statement prints beside them, before or after,
 * with and without a space; plus the letter-free spellings the writer
 * reads as numbers (a currency symbol, an accounting negative).
 */
function amountCorpus(): string[] {
  const amounts = ["1,250.00", "89,310.25", "1,25,000.00", "85,000.00"];
  const marks = ["Cr", "Dr", "CR", "DR", "cr", "BDT", "Tk", "Tk.", "Rs", "USD"];
  const out = new Set<string>(HAND_TYPED_AMOUNTS);
  for (const a of amounts) {
    for (const m of marks)
      for (const s of [" ", ""]) {
        out.add(`${a}${s}${m}`);
        out.add(`${m}${s}${a}`);
      }
    for (const plain of [a, `৳${a}`, `$${a}`, `(${a})`, `${a}-`])
      out.add(plain);
  }
  return [...out];
}

/** Cells where the stated rule and the downloaded workbook disagree. */
function dateDisagreements(
  cells: readonly string[],
  stored: Map<string, Stored>,
  rule: (cell: string) => boolean = ruleSaysDate,
): string[] {
  return cells
    .filter((c) => rule(c) !== (stored.get(c) === "date"))
    .map((c) => `${c} is stored as ${stored.get(c)}`);
}
function amountDisagreements(
  cells: readonly string[],
  stored: Map<string, Stored>,
  ruleIsText: (cell: string) => boolean = ruleSaysAmountIsText,
): string[] {
  return cells
    .filter((c) => ruleIsText(c) !== (stored.get(c) === "text"))
    .map((c) => `${c} is stored as ${stored.get(c)}`);
}

/** Every guide string that says the amounts are numbers, without the exceptions. */
function numbersWithoutExceptions(texts: readonly string[]): string[] {
  return texts.filter(
    (t) =>
      /\b(?:stored as numbers|are numbers)\b/i.test(t) &&
      !t.includes(STATEMENT_TEXT_CELLS),
  );
}

const CLAIMS: readonly Claim[] = [
  {
    id: "each page's part is a table of its own, header included, with the five columns",
    states: /\beach page\b[^.]*\btable of its own\b/i,
    holds: (one) => tablesMismatches(one.tables, STATEMENT_PAGE_TABLES),
  },
  {
    id: "the letterhead, account details, footnote and page footer are left out",
    states: /\b(?:bank's name|account details)\b[^.]*\bleft out\b/i,
    holds: (one, combined) => {
      const lines = [
        STATEMENT_BANK,
        STATEMENT_HEADING,
        ...STATEMENT_DETAILS,
        STATEMENT_FOOTNOTE,
        "Page 1 of 2",
      ];
      const cells = [...one.tables, ...combined.tables].flat(2).join("\n");
      return lines
        .flatMap((l) => l.split(" ").slice(0, 2).join(" "))
        .filter((start) => cells.includes(start))
        .map((start) => `a table holds "${start}…"`);
    },
  },
  {
    id: "an amount such as 1,250.00 stays whole in its own cell",
    states: /\b1,250\.00\b[^.]*\bwhole\b/i,
    holds: (one, combined) => [
      ...splitAmountProblems(one.tables),
      ...splitAmountProblems(combined.tables),
    ],
  },
  {
    id: "an empty Debit or Credit stays an empty cell in its own column",
    states: /\bempty (?:Debit|Credit)\b[^.]*\bempty\b[^.]*\bcolumn\b/i,
    holds: (one) =>
      one.tables.flatMap((rows, t) =>
        rows.slice(1).flatMap((row, r) => {
          const want = STATEMENT_PAGE_TABLES[t]![r + 1]!;
          return row.length === STATEMENT_HEADER.length &&
            [2, 3].every((c) => (row[c] === "") === (want[c] === ""))
            ? []
            : [`table ${t + 1} row ${r + 2}: ${JSON.stringify(row)}`];
        }),
      ),
  },
  {
    id: "in tables.xlsx the amounts are stored as numbers",
    states: /\btables\.xlsx\b[^.]*\bamounts are stored as numbers\b/i,
    holds: (one) => {
      const problems: string[] = [];
      for (const row of one.sheet.rows.slice(1)) {
        for (const cell of row.cells) {
          if (cell.column >= 2 && cell.type !== "number")
            problems.push(`${cell.ref} "${cell.value}" is ${cell.type}`);
        }
      }
      const amount = one.sheet.rows
        .flatMap((r) => r.cells)
        .find((c) => c.column === 2 && Number(c.value) === 1250);
      if (!amount) problems.push("1,250.00 is not the number 1250 in Debit");
      return problems;
    },
  },
  {
    id: "a date is a real date only in figures with the year first, or with the month's English name and a four-digit year",
    states:
      /\breal date only when\b[^.]*\bfigures with the year first\b[^.]*\b2026-01-05\b[^.]*\bEnglish name and a four-digit year\b[^.]*\b05-Jan-2026\b/i,
    holds: async (one) => {
      const problems: string[] = [];
      // The statement's own Date column (05 Jan 2026 and the like).
      for (const row of one.sheet.rows.slice(1))
        for (const cell of row.cells)
          if (cell.column === 0 && !/d/.test(cell.format))
            problems.push(`${cell.ref} "${cell.value}" is not a date`);
      const named = SHEET_DATE_EXAMPLES;
      const corpus = [...new Set([...dateCorpus(), ...named])];
      const stored = await storedAs(corpus);
      problems.push(
        ...dateReadingProblems(await readBack(corpus)),
        ...named
          .filter((d) => stored.get(d) !== "date")
          .map((d) => `the guide's example ${d} is stored as ${stored.get(d)}`),
        ...dateDisagreements(corpus, stored),
      );
      return problems;
    },
  },
  {
    id: "a month in capitals is a date too, shown by Excel as 05 Jan 2026",
    states:
      /\bcapitals\b[^.]*\b05 JAN 2026\b[^.]*\bshows\b[^.]*\b05 Jan 2026\b/,
    holds: async () => {
      const { printed, shown } = SHEET_CAPITALS_DATE;
      const cell = (await readBack([printed])).get(printed);
      if (cell?.type !== "number") return [`${printed} is stored as text`];
      const got = shownDate(cell.value, cell.format);
      return got === shown ? [] : [`${printed} is shown as ${got}`];
    },
  },
  {
    id: "any other date stays text",
    states: /\bany other date stays text\b/i,
    holds: async () => {
      const stored = await storedAs(STATEMENT_TEXT_DATES);
      return STATEMENT_TEXT_DATES.filter((d) => stored.get(d) !== "text").map(
        (d) => `"${d}" is stored as ${stored.get(d)}, yet the guide says text`,
      );
    },
  },
  {
    id: "an amount with letters next to it stays text, such as Cr or Dr after it or BDT or Tk before it",
    states: /\bamount with letters next to it stays text\b/i,
    holds: async () => {
      const named = [
        ...STATEMENT_TEXT_SUFFIXES.flatMap((s) => [
          `1,250.00 ${s}`,
          `89,310.25 ${s.toUpperCase()}`,
        ]),
        ...STATEMENT_TEXT_CODES.map((c) => `${c} 1,250.00`),
      ];
      const corpus = [...new Set([...amountCorpus(), ...named])];
      const stored = await storedAs(corpus);
      return [
        ...named
          .filter((c) => stored.get(c) !== "text")
          .map(
            (c) =>
              `"${c}" is stored as ${stored.get(c)}, yet the guide says text`,
          ),
        ...amountDisagreements(corpus, stored),
      ];
    },
  },
  {
    id: "Combine tables gives one table, page 2 joined under page 1 without its repeated header",
    states: /\bpage 2\b[^.]*\bjoined\b[^.]*\bheader\b/i,
    holds: (_one, combined) => [
      ...(combined.files.includes(COMBINED_CSV_NAME)
        ? []
        : [`no ${COMBINED_CSV_NAME}`]),
      ...tablesMismatches(combined.tables, [STATEMENT_COMBINED_TABLE]),
    ],
  },
  {
    // Added 2026-12-26, with the page. The same capture through the setting
    // that page sends; a wrong figure in the last row must be named.
    id: "Bank Statement to Excel adds up the payments against the printed balance",
    states:
      /\badds up the payments\b[^.]*\bnames the rows that do not match the balance\b/i,
    holds: async () => {
      const found = async (edit: (text: string) => string) => {
        const layout = parseBboxLayout(edit(IMAGE_BANK_STATEMENT_2P_BBOX));
        const run = await runTableExtract(
          await bankStatementTwoPagePdf(),
          { extractLayout: async () => layout },
          undefined,
          { combine: false, statement: true },
        );
        return run.ok ? run.findings.statement : undefined;
      };
      const right = await found((text) => text);
      const last = STATEMENT_AMOUNTS.at(-1)!;
      const wrong = await found((text) => text.replace(last, "1.11"));
      return [
        ...(right?.balanceChecked && right.balanceWrong === 0
          ? []
          : [`the statement gives ${JSON.stringify(right)}`]),
        ...(wrong && wrong.balanceWrong > 0
          ? []
          : [`a changed figure gives ${JSON.stringify(wrong)}`]),
      ];
    },
  },
];

/**
 * A guide sentence on these subjects is a claim about the statement, so it
 * must be one of CLAIMS (rule 1, the second direction). The subjects are
 * the words a statement-specific claim cannot avoid. A FAQ question asks
 * rather than claims; its answer is a sentence of its own and is checked.
 */
const STATEMENT_SUBJECT =
  /\b(?:Debit|Credit|Balance|amounts?|1,250\.00|05 Jan 2026|letterhead|account details|page 2)\b/i;

function uncovered(sentences: readonly string[]): string[] {
  return sentences.filter(
    (s) =>
      !s.endsWith("?") &&
      STATEMENT_SUBJECT.test(s) &&
      !CLAIMS.some((c) => c.states.test(s)),
  );
}

describe("the bank-statement guide's claims hold for a real statement", () => {
  it("finds exactly one guide, on Extract Tables (health check)", () => {
    expect(subjects.map((g) => g.slug)).toHaveLength(1);
    expect(guide!.tools[0]).toBe("extract-tables");
  });

  it("the capture is of the PDF the fixture builds today (health check)", async () => {
    const sha = createHash("sha256")
      .update(await bankStatementTwoPagePdf())
      .digest("hex");
    expect(sha).toBe(STATEMENT_CAPTURE_PDF_SHA256);
    expect(parseBboxLayout(IMAGE_BANK_STATEMENT_2P_BBOX).pages).toHaveLength(2);
  });

  it("every claim is stated by the guide, and holds for the download", async () => {
    const sentences = sentencesOf(guide);
    const one = await download(false);
    const combined = await download(true);
    // Health: a statement with every amount, on two pages.
    expect(STATEMENT_AMOUNTS.length).toBeGreaterThanOrEqual(40);
    expect(one.tables).toHaveLength(2);
    for (const claim of CLAIMS) {
      expect(
        sentences.filter((s) => claim.states.test(s)).length,
        `the guide never states: ${claim.id}`,
      ).toBeGreaterThan(0);
      expect(await claim.holds(one, combined), claim.id).toEqual([]);
    }
  });

  it("every guide sentence about the statement's columns, amounts, dates or pages is a claim above", () => {
    const sentences = sentencesOf(guide);
    // Health: the subject pattern reads real sentences.
    expect(
      sentences.filter((s) => STATEMENT_SUBJECT.test(s)).length,
    ).toBeGreaterThanOrEqual(CLAIMS.length);
    expect(uncovered(sentences)).toEqual([]);
  });

  it("POSITIVE CONTROL: an amount cut at its comma, a lost empty cell and a title row each fail", async () => {
    const one = await download(false);
    const combined = await download(true);
    const cut = STATEMENT_PAGE_TABLES.map((rows) =>
      rows.map((row) =>
        row[2] === "1,250.00"
          ? [row[0]!, row[1]!, "1", "250.00", row[4]!]
          : [...row],
      ),
    );
    const claim = (id: string) => CLAIMS.find((c) => c.id.startsWith(id))!;
    expect(
      await claim("an amount such as").holds({ ...one, tables: cut }, combined),
    ).toContain('"250.00" is not an amount the statement prints');
    const shifted = STATEMENT_PAGE_TABLES.map((rows) =>
      rows.map((row) => row.filter((cell, c) => c < 2 || cell !== "")),
    );
    expect(
      (
        await claim("an empty Debit").holds(
          { ...one, tables: shifted },
          combined,
        )
      ).length,
    ).toBeGreaterThan(0);
    const titled = [
      [[STATEMENT_BANK, "", "", "", ""], ...STATEMENT_PAGE_TABLES[0]!],
      STATEMENT_PAGE_TABLES[1]!,
    ].map((rows) => rows.map((row) => [...row]));
    expect(
      await claim("the letterhead").holds({ ...one, tables: titled }, combined),
    ).toEqual([
      `a table holds "${STATEMENT_BANK.split(" ").slice(0, 2).join(" ")}…"`,
    ]);
    // The XLSX check reads what the writer stored: a ZIP whose sheet holds
    // the amounts as text fails it.
    const asText = await JSZip.loadAsync(
      await buildTablesZip(
        STATEMENT_PAGE_TABLES.map((rows, i) => ({
          pageNumber: i + 1,
          rows: rows.map((row) => row.map((c) => (c ? `x${c}` : c))),
        })),
      ),
    );
    const textSheet = await readXlsxSheet(
      await asText.file("tables.xlsx")!.async("uint8array"),
    );
    expect(
      (
        await claim("in tables.xlsx").holds(
          { ...one, sheet: textSheet },
          combined,
        )
      ).length,
    ).toBeGreaterThan(0);
  });

  it("every sentence that says the amounts are numbers also names what stays text", () => {
    const texts = strings(guide);
    // Health: the section and the FAQ answer both say it.
    expect(
      texts.filter((t) => /\bstored as numbers\b/i.test(t)).length,
    ).toBeGreaterThanOrEqual(2);
    expect(numbersWithoutExceptions(texts)).toEqual([]);
    // POSITIVE CONTROL: the FAQ answer as first shipped, a flat "Yes".
    const shipped =
      "Yes, in tables.xlsx: the amounts are stored as numbers, and a date printed as 05 Jan 2026 is a real date. The CSV files are plain text, so the program that opens them decides.";
    expect(numbersWithoutExceptions([shipped])).toEqual([shipped]);
  });

  it("every spelling stored as a date is the day printed, shown as printed", async () => {
    const read = await readBack(dateCorpus());
    const dates = [...read.values()].filter((c) => c?.type === "number");
    expect(dates.length).toBeGreaterThanOrEqual(200);
    expect(dateReadingProblems(read)).toEqual([]);
    // POSITIVE CONTROL: one cell a day late, one with the wrong separator.
    const cell = read.get("05-Jan-2026")!;
    expect(
      dateReadingProblems(
        new Map([["05-Jan-2026", { ...cell, value: "46028" }]]),
      ),
    ).toHaveLength(1);
    expect(
      dateReadingProblems(
        new Map([["05-Jan-2026", { ...cell, format: "dd mmm yyyy" }]]),
      ),
    ).toHaveLength(1);
  });

  it("every spelling stored as text is the print, byte for byte", async () => {
    const read = await readBack(dateCorpus());
    const texts = [...read].filter(([, c]) => c?.type === "text");
    expect(texts.length).toBeGreaterThanOrEqual(400);
    expect(texts.filter(([printed, c]) => c!.value !== printed)).toEqual([]);
  });

  it("the guide's date and amount rule matches the workbook for every generated spelling, both directions", async () => {
    const dates = dateCorpus();
    const amounts = amountCorpus();
    const stored = await storedAs([...dates, ...amounts]);
    // Health: the corpora are plausibly sized (a generator bug that
    // collapses them would pass vacuously; one that explodes them would be
    // slow and unexplained), and both outcomes occur in each.
    expect(dates.length).toBeGreaterThanOrEqual(500);
    expect(dates.length).toBeLessThanOrEqual(5000);
    expect(amounts.length).toBeGreaterThanOrEqual(100);
    expect(amounts.length).toBeLessThanOrEqual(1000);
    const realDates = dates.filter((d) => stored.get(d) === "date");
    expect(realDates.length).toBeGreaterThanOrEqual(10);
    expect(dates.length - realDates.length).toBeGreaterThanOrEqual(400);
    expect(
      amounts.filter((a) => stored.get(a) === "number").length,
    ).toBeGreaterThanOrEqual(10);
    // The guide says it, in its own words, where it says the amounts are
    // numbers.
    expect(strings(guide).join(" ")).toContain(STATEMENT_TEXT_CELLS);
    // Direction 1: the stated rule predicts how EVERY spelling is stored.
    expect(dateDisagreements(dates, stored)).toEqual([]);
    expect(amountDisagreements(amounts, stored)).toEqual([]);
    // Direction 2: every example the guide names is one of the spellings,
    // stored as the guide says.
    const named: [string, Stored][] = [
      ...SHEET_DATE_EXAMPLES.map((d): [string, Stored] => [d, "date"]),
      [SHEET_CAPITALS_DATE.printed, "date"],
      ...STATEMENT_TEXT_DATES.map((d): [string, Stored] => [d, "text"]),
      ...STATEMENT_TEXT_SUFFIXES.map((s): [string, Stored] => [
        `1,250.00 ${s}`,
        "text",
      ]),
      ...STATEMENT_TEXT_CODES.map((c): [string, Stored] => [
        `${c} 1,250.00`,
        "text",
      ]),
    ];
    const spellings = new Set([...dates, ...amounts]);
    expect(named.filter(([cell]) => !spellings.has(cell))).toEqual([]);
    expect(named.filter(([cell, want]) => stored.get(cell) !== want)).toEqual(
      [],
    );
    // POSITIVE CONTROLS. INVERTED 2026-12-23: this control was the rule in
    // any letter case, which disagreed because "05 JAN 2026 is stored as
    // text". The writer now reads capitals, so the rule that disagrees is
    // the one the guide stated until that day.
    const before = dateDisagreements(dates, stored, ruleBefore);
    for (const spelling of [
      "05 JAN 2026",
      "05-Jan-2026",
      "05/Jan/2026",
      "Jan 05, 2026",
      "2026/01/05",
    ])
      expect(before).toContain(`${spelling} is stored as date`);
    // An amount rule that knew only the old list, each mark after a space,
    // misses a mark with no space and a code after the amount.
    const oldList = (cell: string) =>
      /\s(?:Cr|Dr)$/i.test(cell) || /^(?:BDT|Tk) /.test(cell);
    const missed = amountDisagreements(amounts, stored, oldList);
    expect(missed).toContain("1,250.00Cr is stored as text");
    expect(missed).toContain("1,250.00 BDT is stored as text");
    expect(missed).toContain("Tk.1,250.00 is stored as text");
  });

  it("every sentence that says a date becomes a real date states the whole rule", () => {
    const dateRule = CLAIMS.find((c) => c.id.startsWith("a date is a real"))!;
    const loose = (texts: readonly string[]) =>
      texts.filter((s) => /\breal date\b/i.test(s) && !dateRule.states.test(s));
    const sentences = sentencesOf(guide);
    // Health: the rule is stated (section and FAQ).
    expect(
      sentences.filter((s) => dateRule.states.test(s)).length,
    ).toBeGreaterThanOrEqual(2);
    expect(loose(sentences)).toEqual([]);
    // POSITIVE CONTROL: the sentence as shipped before the verify of lane
    // w5e, which a reader whose statement prints 05 JAN 2026 took at its word.
    const shipped =
      "In tables.xlsx, the amounts are stored as numbers, so a formula can add up a column, and a date printed as 05 Jan 2026 becomes a real date.";
    expect(loose([shipped])).toEqual([shipped]);
  });

  it("POSITIVE CONTROL: a new sentence about amounts that no claim states is reported", () => {
    const extra = "Amounts in brackets are turned into negative numbers.";
    expect(uncovered([extra])).toEqual([extra]);
  });

  // Until 2026-12-27 the guide said so of a field left empty too: Run now asks
  // for the password there (`pdf-open-password.dom.test.tsx`).
  it("a locked statement sent without a password stops with a message naming Unlock PDF, as the guide says", async () => {
    const said = sentencesOf(guide).filter((s) =>
      /\bfield does not appear\b[^.]*\bstops\b[^.]*\bUnlock PDF\b/i.test(s),
    );
    expect(said.length).toBeGreaterThan(0);
    const run = await runTableExtract(
      rc4EncryptedPdf({ userPassword: "s3cret", ownerPassword: "owner" }),
      {
        extractLayout: async () => {
          throw new PdfTextExecError({
            exitCode: 1,
            killed: false,
            outputTooLarge: false,
          });
        },
      },
    );
    expect(run).toMatchObject({ ok: false, kind: "password_protected" });
    if (!run.ok) expect(run.message).toMatch(/Unlock PDF/);
  });

  it("says plainly that the file goes to our server and is deleted after the job", () => {
    const all = strings(guide).join(" ");
    expect(guide!.steps.some((s) => /\buploads?\b/i.test(s))).toBe(true);
    expect(all).toMatch(/deleted when the job finishes/);
    expect(all).toContain(
      `stops working after ${DEFAULT_RETENTION.outputTtlMinutes} minutes`,
    );
  });
});

const POPPLER = findPopplerPdfToText();
describe.skipIf(!POPPLER)(
  POPPLER
    ? "the statement on a real poppler"
    : "the statement on a real poppler (SKIPPED: no poppler pdftotext found on PATH)",
  () => {
    it("gives the same tables as the production image's capture", async () => {
      const deps = nativeTableExtractDeps(
        { PDFXYZ_PDF_TEXT_BIN: POPPLER! },
        { resolveOnPath: () => true },
      );
      expect((await download(false, deps)).tables).toEqual(
        (await download(false)).tables,
      );
    });
  },
);
