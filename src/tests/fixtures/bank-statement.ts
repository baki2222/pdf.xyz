/**
 * A synthetic two-page bank statement, and the grids Extract Tables must
 * give back for it (audit catalogue-missing-tools#11, 2026-12-06).
 *
 * The bank-statement guide says what Extract Tables does with a statement.
 * Every such sentence rests on this file going through the real detector:
 * a letterhead and account block above the table, the five columns a
 * statement prints (Date, Description, Debit, Credit, Balance), amounts in
 * thousands with a comma (1,250.00), Debit and Credit alternately empty, an
 * opening balance row with only a balance, the header row repeated on page
 * 2, a closing balance row, a footnote and a page footer.
 *
 * The answer is drawn from the SAME rows the PDF is drawn from, so the two
 * cannot drift apart. Every name, number and bank here is invented.
 */
import { PDFDocument, type PDFFont, type PDFPage } from "pdf-lib";
import { embedDrawingFont } from "@/lib/pdf/unicode-font";

export const STATEMENT_BANK = "Sample Savings Bank";
export const STATEMENT_HEADING = "Statement of account";
export const STATEMENT_DETAILS = [
  "Account holder: Nadia Rahman",
  "Account number: 0123 4567 8901",
  "Period: 01 Jan 2026 to 31 Jan 2026",
] as const;
export const STATEMENT_FOOTNOTE =
  "Please check this statement and tell your branch about any error within 30 days.";

export const STATEMENT_HEADER = [
  "Date",
  "Description",
  "Debit",
  "Credit",
  "Balance",
] as const;

/** Date, description, debit, credit: one transaction, in cents. */
type Txn = readonly [string, string, number | null, number | null];

const OPENING_CENTS = 4_310_25;

/** Page 1's transactions, then page 2's. */
const PAGE_TXNS: readonly (readonly Txn[])[] = [
  [
    ["02 Jan 2026", "Salary ACME TRADING LTD", null, 85_000_00],
    ["03 Jan 2026", "Rent transfer to A/C 5521", 25_000_00, null],
    ["04 Jan 2026", "Card payment CITY SUPERSTORE", 3_482_50, null],
    ["05 Jan 2026", "ATM withdrawal 0417", 5_000_00, null],
    ["07 Jan 2026", "Electricity bill DESCO", 1_250_00, null],
    ["08 Jan 2026", "Refund ONLINE BOOKSHOP", null, 640_00],
    ["10 Jan 2026", "Mobile top-up", 500_00, null],
    ["11 Jan 2026", "Transfer from S. Ahmed", null, 12_500_00],
    ["12 Jan 2026", "Card payment PHARMACY PLUS", 1_068_75, null],
    ["14 Jan 2026", "School fees GREEN FIELD SCHOOL", 18_750_00, null],
    ["15 Jan 2026", "Interest", null, 112_40],
    ["16 Jan 2026", "Internet bill FASTNET", 1_499_00, null],
  ],
  [
    ["18 Jan 2026", "Card payment CITY SUPERSTORE", 2_915_30, null],
    ["19 Jan 2026", "Insurance premium", 4_200_00, null],
    ["21 Jan 2026", "Freelance payment WEBWORKS", null, 27_350_00],
    ["22 Jan 2026", "ATM withdrawal 0417", 10_000_00, null],
    ["24 Jan 2026", "Gas bill TITAS", 1_080_00, null],
    ["26 Jan 2026", "Transfer to savings A/C 7730", 20_000_00, null],
    ["28 Jan 2026", "Card payment RESTAURANT", 2_340_00, null],
    ["30 Jan 2026", "Service charge", 115_00, null],
  ],
];

/** 125000 cents -> "1,250.00". */
export function statementAmount(cents: number): string {
  return (cents / 100).toLocaleString("en-US", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });
}

/** Each page's table rows, header first, balances worked out row by row. */
function buildPages(): string[][][] {
  let balance = OPENING_CENTS;
  return PAGE_TXNS.map((txns, p) => {
    const rows: string[][] = [[...STATEMENT_HEADER]];
    if (p === 0)
      rows.push([
        "01 Jan 2026",
        "Opening balance",
        "",
        "",
        statementAmount(balance),
      ]);
    for (const [date, what, debit, credit] of txns) {
      balance += (credit ?? 0) - (debit ?? 0);
      rows.push([
        date,
        what,
        debit === null ? "" : statementAmount(debit),
        credit === null ? "" : statementAmount(credit),
        statementAmount(balance),
      ]);
    }
    if (p === PAGE_TXNS.length - 1)
      rows.push([
        "31 Jan 2026",
        "Closing balance",
        "",
        "",
        statementAmount(balance),
      ]);
    return rows;
  });
}

/** The table on each page, exactly as printed: Extract Tables' answer. */
export const STATEMENT_PAGE_TABLES: readonly (readonly (readonly string[])[])[] =
  buildPages();

/**
 * The answer with "Combine tables" ticked: page 2's part joined under page
 * 1's, its repeated header row left out.
 */
export const STATEMENT_COMBINED_TABLE: readonly (readonly string[])[] = [
  ...STATEMENT_PAGE_TABLES[0]!,
  ...STATEMENT_PAGE_TABLES[1]!.slice(1),
];

/** Every amount the statement prints, each a cell of its own. */
export const STATEMENT_AMOUNTS: readonly string[] =
  STATEMENT_PAGE_TABLES.flatMap((rows) =>
    rows.slice(1).flatMap((row) => row.slice(2).filter(Boolean)),
  );

const SIZE = 9;
const PITCH = 16;
/** Date and Description start here; the three amounts end here. */
const LEFT = [50, 122] as const;
const RIGHT = [392, 472, 562] as const;

function drawRow(
  page: PDFPage,
  row: readonly string[],
  y: number,
  face: PDFFont,
): void {
  row.forEach((cell, c) => {
    if (!cell) return;
    const x =
      c < 2 ? LEFT[c]! : RIGHT[c - 2]! - face.widthOfTextAtSize(cell, SIZE);
    page.drawText(cell, { x, y, size: SIZE, font: face });
  });
}

/**
 * Fixed, so the same code writes the same bytes: the committed capture of
 * this PDF records their SHA-256, and a test holds today's build to it.
 */
const STATEMENT_DATE = new Date("2026-02-01T00:00:00Z");

/** The two-page statement, as a bank's PDF lays it out. */
export async function bankStatementTwoPagePdf(): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  doc.setTitle("Statement of account (synthetic)");
  doc.setCreationDate(STATEMENT_DATE);
  doc.setModificationDate(STATEMENT_DATE);
  const pages = STATEMENT_PAGE_TABLES.length;
  // Through the drawing-font chooser, as every text-drawing module must be
  // (text-drawing-call-sites.test.ts); every string here is WinAnsi, so it
  // picks Helvetica and Helvetica-Bold.
  const all = [
    STATEMENT_BANK,
    STATEMENT_HEADING,
    ...STATEMENT_DETAILS,
    STATEMENT_FOOTNOTE,
    `Page ${pages} of ${pages}`,
    ...STATEMENT_PAGE_TABLES.flat(2),
  ];
  const font = await embedDrawingFont(doc, all);
  const bold = await embedDrawingFont(doc, all, "sans-bold");
  STATEMENT_PAGE_TABLES.forEach((rows, p) => {
    const page = doc.addPage([612, 792]);
    let y = 740;
    page.drawText(STATEMENT_BANK, { x: 50, y, size: 15, font: bold });
    y -= 22;
    page.drawText(STATEMENT_HEADING, { x: 50, y, size: 11, font: bold });
    y -= 20;
    if (p === 0) {
      for (const line of STATEMENT_DETAILS) {
        page.drawText(line, { x: 50, y, size: 10, font });
        y -= 14;
      }
      y -= 14;
    } else {
      y -= 6;
    }
    rows.forEach((row, r) => {
      drawRow(page, row, y, r === 0 ? bold : font);
      y -= r === 0 ? PITCH + 4 : PITCH;
    });
    if (p === pages - 1) {
      y -= 16;
      page.drawText(STATEMENT_FOOTNOTE, { x: 50, y, size: 8, font });
    }
    page.drawText(`Page ${p + 1} of ${pages}`, {
      x: 280,
      y: 40,
      size: 8,
      font,
    });
  });
  return doc.save();
}
