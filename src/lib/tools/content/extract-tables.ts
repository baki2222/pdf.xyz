import type { ToolContent } from "./types";
import {
  INDIC_WORDS,
  INDIC_WORDS_ELSEWHERE,
} from "@/lib/tools/indic-words-copy";
import { PDF_OPEN_PASSWORD_LABEL } from "@/lib/jobs/pdf-open-password";
import { DEFAULT_RETENTION } from "@/lib/jobs/types";
import {
  COMBINE_TABLES_LABEL,
  COMBINED_CSV_NAME,
  COMBINED_SHEET_NAME,
} from "@/lib/jobs/extract-tables-options";
import {
  MAX_PREVIEW_TABLES,
  TABLE_PREVIEW_ROWS,
} from "@/lib/jobs/table-preview-limits";
import {
  WORD_OCR_LABEL,
  XLSX_NUMBER_EXAMPLES,
  XLSX_TEXT_EXAMPLE,
} from "@/lib/jobs/pdf-office-export";
import {
  SHEET_DATE_RULE,
  SHEET_LAKH_EXAMPLE,
  SHEET_NATIVE_DIGIT_RULE,
  SHEET_NEGATIVE_EXAMPLES,
  SHEET_NOTE_MARK_EXAMPLE,
} from "@/lib/jobs/sheet-number-examples";
import { getToolBySlug } from "@/lib/tools";
import { toolFileCeilingMb } from "@/lib/tools/file-ceilings";
import { MAX_SIGNIFICANT_DIGITS } from "@/lib/workers/ooxml/sheet-cells";
import { LONG_CELL_WORDS } from "@/lib/workers/pdf-text/flow";
import { tableExtractOutputName } from "@/lib/workers/processor/table-extract";
import { CSV_FORMULA_LEADS } from "@/lib/workers/table-extract/engine";

/** "=, +, - or @" — the CSV formula leads, from the engine that neutralises them. */
const CSV_LEADS_PHRASE = `${CSV_FORMULA_LEADS.slice(0, -1).join(", ")} or ${CSV_FORMULA_LEADS.at(-1)}`;

/*
 * Behaviour claims below were read from the implementation on 2026-09-27,
 * and RE-READ on 2026-10-06 after the engine was rewritten under this page:
 *  - src/components/tools/table-extract-worker-panel.tsx — one PDF per run,
 *    the "Add your PDF, or browse" drop zone with the "Selectable PDF" hint,
 *    the "Extract tables" button, the "Download <file>" button; the badge
 *    reads "Checking…", "Status unknown", "Not enabled" or "Secure server",
 *    and only "Secure server" shows a runner. The Dropzone's `refuse` runs
 *    `pickRefusal`, so a file over the tool's ceiling is refused WHEN PICKED
 *    and the button never enables; the busy label is `jobBusyLabel(phase,
 *    "Extracting tables…")` — "Uploading your file…", "Waiting for the
 *    worker…", "Extracting tables…", "Downloading the result…";
 *  - src/lib/workers/table-extract/engine.ts detectTablesOnPage (rewritten
 *    2026-09-27) — words joined into phrases (one cell each), columns from
 *    white-space gutters, a page cut into regions at large gaps and at
 *    one-phrase rows that are not cells (titles, captions, paragraph lines),
 *    each region its own table if `isTableGrid` passes it: two columns
 *    filled in 2+ rows, a column of values under LONG_CELL_WORDS words that
 *    is not mostly list items, no sentence wrapping between rows. Its known
 *    limits: side-by-side tables merge, a wrapped first-column cell ends its
 *    table where rows stand as near as lines (everywhere until 2026-12-28,
 *    `wrapped-rows.ts`; a worker built before that still does), a centred note under a table can become its last row. Output:
 *    ZIP of table-N.csv (RFC-4180, UTF-8 BOM and formula-leading cells
 *    prefixed with an apostrophe since 2026-11-06, audit #31; before that,
 *    no BOM and cells raw) plus tables.xlsx with a sheet
 *    "Table N (pP)" per TABLE, cells through the shared writer
 *    (`../ooxml/sheet-cells`: numbers as numbers);
 *  - ADDED 2026-12-27 (heartbeat `tablesRightToLeft`,
 *    pdf-text/reading-tables.ts): a table in Arabic, Hebrew, Persian or Urdu
 *    starts with its rightmost column, and amounts in Arabic and Persian
 *    digits are numbers. Until then the last column came first, with every
 *    word back to front, and the page did not say so.
 *  - src/lib/workers/processor/table-extract.ts — the "-tables.zip" name.
 *
 * The claims are RUN by `worker-tool-answers.test.ts` ("no table page
 * describes the replaced comma split, text-only cells or whole-page grid")
 * against poppler's real words for a report page. HISTORY, kept: until
 * 2026-10-06 this page described the engine of before 2026-09-27 — the whole
 * page one grid built from word LEFT EDGES, kept when half its cells were
 * filled, at most one table per page, every cell text — and placed the size
 * refusal at the button press, before `pickRefusal` was wired. NOT verified
 * here: a real production job.
 */

const tool = getToolBySlug("extract-tables");
if (!tool) throw new Error("extract-tables content has no catalogue tool");
/** The figure the pick refusal quotes: `toolFileCeilingMb`, in whole MB. */
const CEILING_MB = toolFileCeilingMb(tool);
if (CEILING_MB === null)
  throw new Error(
    "extract-tables content states a file ceiling it cannot find",
  );
const LINK_MINUTES = DEFAULT_RETENTION.outputTtlMinutes;
/** The download name the worker gives a file called report.pdf. */
const EXAMPLE_ZIP = tableExtractOutputName("report.pdf", "zip");

const content: ToolContent = {
  slug: "extract-tables",

  seoTitle: "Extract Tables from PDF to Excel and CSV",

  metaDescription: `Extract tables from a PDF to CSV and Excel: each in its own CSV and sheet, or all on one sheet. Tick “${WORD_OCR_LABEL}” to read a scan.`,

  intro: [
    `Copying a table out of a PDF usually pastes as one long column, or as rows glued together with spaces. Extract Tables reads the position of every word on a page, puts words on the same line into one row, joins words set a normal space apart into one cell, and finds columns from the white-space gutters that run down the rows. It keeps a block as a table only when at least two columns each hold something in two or more rows, one column holds short values of fewer than ${LONG_CELL_WORDS} words each (and is not mostly bullet items), and no sentence wraps from one row into the next.`,
    `Titles, captions, paragraph lines and footnotes end a table rather than joining it, so a page can yield several tables, each saved as its own CSV and sheet. A one-line subheading set in a table's first column also ends it, so a sectioned table can come back as several. Three layouts still trip it up: two tables side by side on the same rows come out as one wide table, a cell that wraps in the first column can end its table early where the rows are printed as close together as the lines of a cell, and a centred one-line note directly under a table can be taken as its last row. A table in Arabic, Hebrew, Persian or Urdu starts with its rightmost column, in the CSV and in the workbook, whose sheet opens from the right. In some fonts a few letters of a word can change places, most often lam and alef in Arabic, and in text with vowel signs a sign often stands on the wrong letter or a word comes out in two parts. On a line that mixes these languages with English or numbers, a part can stand in the wrong place. ${INDIC_WORDS} ${INDIC_WORDS_ELSEWHERE}`,
    `Word positions come from the native pdftotext engine, so your PDF is uploaded over TLS to pdf.xyz's secure server rather than read in the browser. The input is deleted when the job finishes, the link the ZIP is served from expires after ${LINK_MINUTES} minutes, and a daily storage rule erases the stored copy once that link has lapsed. A PDF above ${CEILING_MB} MB is refused before any of it is uploaded, and each run takes one PDF.`,
  ],

  useCases: [
    {
      title: "Grids of figures exported from software",
      body: "Results tables, timetables and lab logs exported by software put one number or code in each cell at fixed positions, which is the layout the detector handles most cleanly.",
    },
    {
      title: "Getting a table into pandas, R or a database",
      body: `Each detected grid is saved as its own RFC-4180 CSV file, so a script can read table-1.csv directly instead of parsing an Excel workbook. Read it as utf-8-sig, since it starts with a byte-order mark, and expect a leading apostrophe on a text cell that starts with ${CSV_LEADS_PHRASE}, which keeps Excel from running it as a formula.`,
    },
    {
      title: "Long reports with one table per page",
      body: `A multi-page appendix yields one numbered CSV and one sheet per table found, and each sheet name carries the page number, so every result can be traced back to where it came from. To have them all in one place instead, tick ${COMBINE_TABLES_LABEL}.`,
    },
  ],

  steps: [
    {
      title: "Add the PDF",
      body: `Drop one PDF onto the area that reads Add your PDF, or browse, or click browse to pick it. As its Selectable PDF hint says, the file needs real text; for a scanned image, tick “${WORD_OCR_LABEL}” and pick the languages printed on it. The area takes a file at once, Extract tables works only while the status badge reads Secure server, and a Remove button beside the chosen file's name clears a wrong pick.`,
    },
    {
      title: "Press Extract tables",
      body: `Two switches sit above the button, both off unless you tick them: ${COMBINE_TABLES_LABEL}, and “${WORD_OCR_LABEL}”, which only adds a text layer before table detection runs. A file over ${CEILING_MB} MB is refused as soon as you pick it, before anything is read or sent. While the job runs, the button reads Uploading your file…, Waiting for our server…, Extracting tables… and Downloading the result… in turn, and it stays busy until the ZIP has come back to your browser. A scan with no text and the OCR switch off, or a file in which no table is detected, shows an error beneath the button in place of a result; when no table is detected, it comes with links to PDF to Excel and OCR PDF, the second only when the OCR switch was off.`,
    },
    {
      title: "Download the ZIP",
      body: `The ready message says how many tables were found and on which pages, for example Found 3 tables on pages 1–2 and 4, and names any page where no table was detected. The button under it reads Download followed by the output name, so report.pdf comes back as ${EXAMPLE_ZIP}. That button appears only once your browser has fetched the ZIP, so clicking it writes the file to disk without another trip to the server. Under the Download button, a preview shows the first ${TABLE_PREVIEW_ROWS} rows of each table, read by your browser from the ZIP it fetched, so you can check them before opening anything; with more than ${MAX_PREVIEW_TABLES} tables, it shows the first table on each page, up to ${MAX_PREVIEW_TABLES} of them. Inside the ZIP are table-1.csv, table-2.csv and so on, plus tables.xlsx with sheets named like Table 1 (p3). With ${COMBINE_TABLES_LABEL} ticked, it holds one ${COMBINED_CSV_NAME} and a tables.xlsx with the one sheet ${COMBINED_SHEET_NAME}.`,
    },
    {
      title: "Check each sheet against its page",
      body: "Compare each sheet with the page named in its tab. Check that a note printed directly under a table was not taken as its last row, that a cell wrapping in the first column did not end its table early, and that two tables side by side were not read as one wide table.",
    },
  ],

  faqs: [
    {
      q: "How is this different from PDF to Excel?",
      a: "PDF to Excel returns a single XLSX with every line of the PDF's text in one sheet, each value placed in the column its position puts it in, so it suits getting all of the text into a grid. Extract Tables looks only for table-shaped blocks, leaves out the titles, captions and prose around them, and gives each table it finds its own sheet and CSV file. Both keep 1,250.00 whole and leave an empty cell empty.",
    },
    {
      // CHANGED 2026-12-23 (audit wave 2 extract-tables#6): "What if only some
      // pages of my PDF are scans?" — before the page took a PDF password.
      q: "What if my PDF is password-protected, or some pages are scans?",
      // CHANGED 2026-11-08 (audit extract-tables#3): "…; add a text layer
      // there, then bring the searchable PDF back." — before the switch.
      a: `If you know the password that opens it, add the PDF and a ${PDF_OPEN_PASSWORD_LABEL} field appears under it when our server can use the password: type it there and press Extract tables. A password your browser can tell is wrong is caught before anything uploads. The CSV files and the workbook have no password. If the field does not appear, remove the password with Unlock PDF first and use the unlocked copy. For scans, with “${WORD_OCR_LABEL}” off, the pages with text are read as usual and the scanned pages produce nothing; the ready message lists them, starting No table was detected on, beside the pages tables came from. A file with no text on any page stops with a message telling you to run OCR PDF first. Tick the switch instead and our server runs OCR PDF's engine first, in the languages you pick, keeping pages that already have text as they are, then looks for tables in the result in the same job. OCR in the wrong language does not fail, it produces plausible-looking gibberish, so choose every language printed on the page, and check the figures.`,
    },
    {
      q: "Why did two columns come out as one?",
      a: "Columns are found from the white space that runs down the rows. When a long cell in some row fills the gap between two columns, there is no gap left and those two columns are read as one for that table. A heading spanning two columns over the rows beneath it is allowed for. Two tables side by side on the same rows also read as one wide table. Multi-word cells such as North America or 12 March 2024 stay in one cell, right-aligned amounts stay in one column, and merged header cells are not reconstructed.",
    },
    {
      q: "Why did a page with an obvious table return nothing?",
      a: `A block counts as a table only when at least two columns each hold something in two or more rows, one column holds short values of fewer than ${LONG_CELL_WORDS} words each (and is not mostly bullet items), and no sentence wraps from one row into the next. Two columns of prose, side-by-side bulleted lists and letterhead lines fail those tests on purpose. A table in which every column holds longer text can fail them too, as can one cut into single rows by one-line subheadings. If nothing in the file passes, the job ends with the message that no table-like structure was detected and links to PDF to Excel and, when the OCR switch was off, OCR PDF: the first puts every line of the text into a sheet, the second adds text to pages that are scans.`,
    },
    {
      q: "What happens to a table that runs over several pages?",
      a: `Each page is analysed on its own, so by default a table spanning three pages comes out as separate CSV files and sheets, at least one for each page whose part of it is detected as a table, with a header row the PDF repeats on each page repeated in each sheet. Tick ${COMBINE_TABLES_LABEL} to get one sheet, ${COMBINED_SHEET_NAME}, and one ${COMBINED_CSV_NAME} instead: every table in page order with an empty row between tables, and a part on the next page that starts with the same header row joined to the part before it, its repeated header left out. A part whose header differs, or that skips a page, starts a new table there.`,
    },
    {
      q: "Does Excel see my numbers as numbers?",
      a: `Yes, when a cell holds exactly one number. Values such as ${XLSX_NUMBER_EXAMPLES.join(", ")} or -4 are stored in tables.xlsx as numbers with a matching format, so they can be summed straight away, and so is an amount in Indian lakh grouping such as ${SHEET_LAKH_EXAMPLE} and an accounting negative such as ${SHEET_NEGATIVE_EXAMPLES[0]} or ${SHEET_NEGATIVE_EXAMPLES[1]}. ${SHEET_DATE_RULE}. A code with a leading zero such as 00123, a number of more than ${MAX_SIGNIFICANT_DIGITS} significant digits, a European 1.250,00, a date written as ${XLSX_TEXT_EXAMPLE}, which reads differently from country to country, or a bare bracketed number such as ${SHEET_NOTE_MARK_EXAMPLE} stays text exactly as printed. ${SHEET_NATIVE_DIGIT_RULE}. The CSV files start with a UTF-8 byte-order mark, so a double-click opens accented and non-Latin text correctly in Excel. A CSV cell that starts with ${CSV_LEADS_PHRASE} and is not a number or a lone dash gets a leading apostrophe, so Excel shows it as text instead of running it as a formula; tables.xlsx keeps such a cell as plain text.`,
    },
  ],

  relatedGuides: ["how-to-make-a-scanned-pdf-searchable"],
};

export default content;
