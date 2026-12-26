/**
 * Extract Tables' one option, "Combine tables into one sheet", in the words
 * the panel and the tool page use — and the parser the worker runs on the
 * job's options bag. One definition, so the label a user ticks, the sentence
 * the page says about it, and the file the worker writes cannot drift apart.
 *
 * A leaf on purpose (it imports only `./responses`, which imports nothing):
 * the Extract Tables panel imports it, and nothing first-load or shared does.
 *
 * Added 2026-11-08 (audit extract-tables#2). Until then every detected table
 * became its own CSV and sheet, so a 12-page statement came back as 12 or
 * more sheets each repeating the header, and the FAQ told users to stack them
 * by hand.
 */
import { apiError, type ParseResult } from "./responses";

/**
 * The checkbox's label, quoted by the page. The panel renders the same words
 * as JSX text, which `tick-label-claims.test.ts` reads: a page telling the
 * reader to tick this label fails there unless a checkbox renders it.
 */
export const COMBINE_TABLES_LABEL = "Combine tables into one sheet";

/** The sheet the combined workbook holds. */
export const COMBINED_SHEET_NAME = "All tables";
/**
 * The ZIP entry the combined CSV is written to — a record, so
 * `output-honesty.test.ts` can resolve the name the engine passes to
 * `zip.file`.
 */
export const COMBINED_ZIP_FILES = { csv: "tables.csv" } as const;
export const COMBINED_CSV_NAME = COMBINED_ZIP_FILES.csv;

/** What the option does, under its label and on the page. */
export const COMBINE_TABLES_HINT = `Every table goes on one sheet, “${COMBINED_SHEET_NAME}”, and into one ${COMBINED_CSV_NAME}, in page order with an empty row between tables. A table that carries on onto the next page under the same header row is joined into one, and the repeated header is left out.`;

/** The two sheets Bank Statement to Excel writes. */
export const STATEMENT_SHEET_NAME = "Transactions";
export const STATEMENT_OTHER_SHEET_NAME = "Other tables";

export interface ExtractTablesOptions {
  combine: boolean;
  /**
   * Read the tables as one bank statement (Bank Statement to Excel,
   * 2026-12-26). An image older than that ignores the key, so the page sends
   * it only to a worker that proves `bankStatement`.
   */
  statement: boolean;
}

/**
 * Parse an `extract-tables` job's options. An empty bag is today's request
 * (one sheet and one CSV per table); `combine` must be a boolean when sent.
 */
export function parseExtractTablesOptions(
  options: Record<string, unknown>,
): ParseResult<ExtractTablesOptions> {
  for (const key of ["combine", "statement"] as const) {
    const raw = options[key];
    if (raw === undefined || typeof raw === "boolean") continue;
    const message = `\`options.${key}\` must be a boolean.`;
    return {
      ok: false,
      error: apiError("invalid_request", message, [
        { field: `options.${key}`, message },
      ]),
    };
  }
  return {
    ok: true,
    value: {
      combine: options.combine === true,
      statement: options.statement === true,
    },
  };
}

/**
 * The job error code for "no table was detected" (audit extract-tables#5).
 * Until 2026-11-08 the failure carried the generic `unprocessable_entity`,
 * which no panel links a next step from; the panel keys its PDF to Excel and
 * OCR PDF links on this code, never on the message text.
 */
export const EXTRACT_TABLES_NO_TABLES_CODE = "pdf_no_tables";
/** Tables, but none with a column of dates and a column of amounts. */
export const NO_STATEMENT_CODE = "pdf_no_statement";

/** The job route's answer while the running worker does not prove the setting. */
export const STATEMENT_NOT_RUNNING_MESSAGE =
  "Our server can't read bank statements right now. Extract Tables still works. Nothing was processed.";
