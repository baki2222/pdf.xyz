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
import { parseBboxLayout } from "@/lib/workers/pdf-text/parse";
import { nativeTableExtractDeps } from "@/lib/workers/pdf-text/native";
import { PdfTextExecError } from "@/lib/workers/pdf-text/errors";
import {
  buildTablesZip,
  runTableExtract,
  type TableExtractDeps,
} from "@/lib/workers/table-extract/engine";
import { readXlsxSheet } from "@/lib/workers/ooxml/sheet-read";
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
  readonly holds: (one: Downloaded, combined: Downloaded) => string[];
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
    id: "in tables.xlsx the amounts are numbers and a date such as 05 Jan 2026 is a real date",
    states:
      /\btables\.xlsx\b[^.]*\bnumbers?\b[^.]*\b05 Jan 2026\b[^.]*\breal date\b/i,
    holds: (one) => {
      const problems: string[] = [];
      for (const row of one.sheet.rows.slice(1)) {
        for (const cell of row.cells) {
          if (cell.column >= 2 && cell.type !== "number")
            problems.push(`${cell.ref} "${cell.value}" is ${cell.type}`);
          if (cell.column === 0 && !/d/.test(cell.format))
            problems.push(`${cell.ref} "${cell.value}" is not a date`);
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
    id: "Combine tables gives one table, page 2 joined under page 1 without its repeated header",
    states: /\bpage 2\b[^.]*\bjoined\b[^.]*\bheader\b/i,
    holds: (_one, combined) => [
      ...(combined.files.includes(COMBINED_CSV_NAME)
        ? []
        : [`no ${COMBINED_CSV_NAME}`]),
      ...tablesMismatches(combined.tables, [STATEMENT_COMBINED_TABLE]),
    ],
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
      expect(claim.holds(one, combined), claim.id).toEqual([]);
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
      claim("an amount such as").holds({ ...one, tables: cut }, combined),
    ).toContain('"250.00" is not an amount the statement prints');
    const shifted = STATEMENT_PAGE_TABLES.map((rows) =>
      rows.map((row) => row.filter((cell, c) => c < 2 || cell !== "")),
    );
    expect(
      claim("an empty Debit").holds({ ...one, tables: shifted }, combined)
        .length,
    ).toBeGreaterThan(0);
    const titled = [
      [[STATEMENT_BANK, "", "", "", ""], ...STATEMENT_PAGE_TABLES[0]!],
      STATEMENT_PAGE_TABLES[1]!,
    ].map((rows) => rows.map((row) => [...row]));
    expect(
      claim("the letterhead").holds({ ...one, tables: titled }, combined),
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
      claim("in tables.xlsx").holds({ ...one, sheet: textSheet }, combined)
        .length,
    ).toBeGreaterThan(0);
  });

  it("POSITIVE CONTROL: a new sentence about amounts that no claim states is reported", () => {
    const extra = "Amounts in brackets are turned into negative numbers.";
    expect(uncovered([extra])).toEqual([extra]);
  });

  it("a statement that needs a password stops with a message naming Unlock PDF, as the guide says", async () => {
    const said = sentencesOf(guide).filter((s) =>
      /\bpassword\b[^.]*\bUnlock PDF\b/i.test(s),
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
