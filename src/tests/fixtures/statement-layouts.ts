/**
 * Six bank statement layouts, for Extract Tables' "bank statement" setting
 * (audit catalogue-missing-tools#11, 2026-12-26). Each is a shape real
 * statements print and the one-page-one-table fixture beside this file
 * (`./bank-statement.ts`) does not have:
 *
 *  - `wrapped`: descriptions over two and three lines, a date printed once
 *    for several payments, balances carried from page to page, a footer
 *    between the pages (printed by Chromium);
 *  - `german`: `1.234,56-`, dates without a year, two date columns, old and
 *    new balance lines (Chromium);
 *  - `lakh`: a heading row printed over two lines, `1,25,000.00`,
 *    `89,310.25 Cr`, `05/01/2026` (Chromium);
 *  - `card`: `(45.00)` in one amount column, sections with subheadings, the
 *    heading row printed on page 1 only (Chromium);
 *  - `suffix`: `1,234.56 CR` and `DR` balances, `02 JAN` dates (pdf-lib);
 *  - `lastline`: the amounts printed beside the LAST line of a wrapped
 *    description, and a second heading row that differs by one word (pdf-lib).
 *
 * Every name, reference and bank is invented. The IBAN is the documented
 * example DE89 3704 0044 0532 0130 00.
 */
import { PDFDocument, type PDFFont } from "pdf-lib";
import { embedDrawingFont } from "@/lib/pdf/unicode-font";
import type { PdfLayoutPage } from "@/lib/workers/table-extract/detect";
import { pdfjsLayout } from "@/tests/table-proof-fixtures";
import words from "./statement-words.json";

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;");

interface HtmlPage {
  /** Lines above the table. */
  above: readonly string[];
  /** The table: header rows first. `null` starts a subheading row. */
  head: readonly (readonly string[])[];
  /** A cell's `\n` is a line the bank breaks itself. */
  body: readonly (readonly string[])[];
  /** Lines under the table, and the foot of the page. */
  below: readonly string[];
  foot: string;
}

/** A4 pages of one table each; `right` columns are set flush right. */
function statementHtml(
  pages: readonly HtmlPage[],
  widths: readonly number[],
  right: readonly number[],
): string {
  const cell = (tag: string) => (text: string, c: number) =>
    `<${tag} class="${right.includes(c) ? "r" : ""}">${esc(text).replace(/\n/g, "<br>")}</${tag}>`;
  const row = (tag: string) => (cells: readonly string[]) =>
    cells.length === 1
      ? `<tr><td class="sub" colspan="${widths.length}">${esc(cells[0]!)}</td></tr>`
      : `<tr>${cells.map(cell(tag)).join("")}</tr>`;
  return `<!doctype html><html lang="en"><meta charset="utf-8"><title>Statement (synthetic)</title><style>
@page{size:A4;margin:0}body{margin:0;font:9pt/12pt Arial,Helvetica,sans-serif}
section{box-sizing:border-box;width:210mm;height:296mm;padding:16mm 15mm;position:relative;break-after:page}
p{margin:0 0 3pt}h1{font-size:15pt;line-height:20pt;margin:0 0 10pt}
table{border-collapse:collapse;table-layout:fixed;width:100%;margin:12pt 0}
td,th{padding:2.5pt 5pt;text-align:left;vertical-align:top}th{font-weight:bold}.r{text-align:right}
.sub{font-weight:bold;padding-top:8pt}footer{position:absolute;left:15mm;right:15mm;bottom:10mm;font-size:7.5pt}
</style>${pages
    .map(
      (p) =>
        `<section><h1>${esc(p.above[0]!)}</h1>${p.above
          .slice(1)
          .map((l) => `<p>${esc(l)}</p>`)
          .join("")}<table><colgroup>${widths
          .map((w) => `<col style="width:${w}%">`)
          .join("")}</colgroup>${p.head.map(row("th")).join("")}${p.body
          .map(row("td"))
          .join("")}</table>${p.below
          .map((l) => `<p>${esc(l)}</p>`)
          .join("")}<footer>${esc(p.foot)}</footer></section>`,
    )
    .join("")}</html>`;
}

const WRAPPED_HEAD = [
  "Date",
  "Description",
  "Money out",
  "Money in",
  "Balance",
];
const wrappedHtml = () =>
  statementHtml(
    [
      {
        above: [
          "Sample Savings Bank",
          "Account name: Nadia Rahman",
          "Sort code 00-00-00   Account number 01234567",
          "Statement period 1 January 2026 to 31 January 2026",
        ],
        head: [WRAPPED_HEAD],
        body: [
          ["01 Jan 2026", "Balance brought forward", "", "", "2,410.17"],
          [
            "02 Jan 2026",
            "ACME TRADING LTD\nSALARY JAN",
            "",
            "1,950.00",
            "4,360.17",
          ],
          [
            "",
            "CARD PAYMENT TO CITY SUPERSTORE\n4417 LEEDS GB ON 31 DEC",
            "86.40",
            "",
            "4,273.77",
          ],
          [
            "",
            "DIRECT DEBIT TO GREEN ENERGY\nREFERENCE 00412-77\nFIRST PAYMENT",
            "112.00",
            "",
            "4,161.77",
          ],
          ["05 Jan 2026", "RENT 14 MILL LANE", "1,150.00", "", "3,011.77"],
          [
            "07 Jan 2026",
            "TRANSFER FROM S AHMED\nMOBILE 07700 900123",
            "",
            "45.00",
            "3,056.77",
          ],
          ["", "Balance carried forward", "", "", "3,056.77"],
        ],
        below: [],
        foot: "Sample Savings Bank is an invented name used for testing. Page 1 of 3",
      },
      {
        above: ["Sample Savings Bank", "Account number 01234567"],
        head: [WRAPPED_HEAD],
        body: [
          ["", "Balance brought forward", "", "", "3,056.77"],
          [
            "09 Jan 2026",
            "CASH MACHINE 0417\nHIGH STREET",
            "60.00",
            "",
            "2,996.77",
          ],
          ["12 Jan 2026", "REFUND ONLINE BOOKSHOP", "", "6.99", "3,003.76"],
          ["15 Jan 2026", "INTEREST", "", "1.12", "3,004.88"],
          [
            "",
            "CARD PAYMENT TO PHARMACY PLUS\n4417 LEEDS GB ON 14 JAN",
            "18.75",
            "",
            "2,986.13",
          ],
          ["", "Balance carried forward", "", "", "2,986.13"],
        ],
        below: [],
        foot: "Sample Savings Bank is an invented name used for testing. Page 2 of 3",
      },
      {
        above: ["Sample Savings Bank", "Account number 01234567"],
        head: [WRAPPED_HEAD],
        body: [
          ["", "Balance brought forward", "", "", "2,986.13"],
          [
            "22 Jan 2026",
            "INSURANCE PREMIUM\nPOLICY 88-1204",
            "42.00",
            "",
            "2,944.13",
          ],
          ["28 Jan 2026", "RESTAURANT THE OLD MILL", "23.40", "", "2,920.73"],
          ["31 Jan 2026", "Closing balance", "", "", "2,920.73"],
        ],
        below: [
          "Please check this statement and tell us about any error within 30 days.",
        ],
        foot: "Sample Savings Bank is an invented name used for testing. Page 3 of 3",
      },
    ],
    [14, 40, 15, 15, 16],
    [2, 3, 4],
  );

const GERMAN_HEAD = ["Buchung", "Wert", "Verwendungszweck", "Betrag EUR"];
const germanHtml = () =>
  statementHtml(
    [
      {
        above: [
          "Musterbank",
          "Kontoauszug 1/2026",
          "IBAN DE89 3704 0044 0532 0130 00",
        ],
        head: [GERMAN_HEAD],
        body: [
          ["", "", "Alter Kontostand vom 31.12.2025", "2.310,45"],
          ["02.01.", "02.01.", "GEHALT JANUAR\nBEISPIEL GMBH", "2.950,00"],
          [
            "03.01.",
            "03.01.",
            "MIETE\nHAUSVERWALTUNG NORD\nOBJEKT 14",
            "1.234,56-",
          ],
          ["05.01.", "04.01.", "KARTENZAHLUNG MARKT", "45,10-"],
          ["08.01.", "08.01.", "STROM ABSCHLAG", "89,00-"],
        ],
        below: [],
        foot: "Musterbank, erfundener Name. Seite 1 von 2",
      },
      {
        above: ["Musterbank", "Kontoauszug 1/2026"],
        head: [GERMAN_HEAD],
        body: [
          ["12.01.", "12.01.", "ERSTATTUNG\nONLINE BUCHLADEN", "19,99"],
          ["20.01.", "20.01.", "VERSICHERUNG", "310,00-"],
          ["30.01.", "31.01.", "KONTOFUEHRUNG", "4,90-"],
          ["", "", "Neuer Kontostand vom 31.01.2026", "3.596,88"],
        ],
        below: [],
        foot: "Musterbank, erfundener Name. Seite 2 von 2",
      },
    ],
    [14, 14, 52, 20],
    [3],
  );

const LAKH_HEAD = [
  "Date",
  "Narration",
  "Chq/Ref\nNumber",
  "Withdrawal\nAmount",
  "Deposit\nAmount",
  "Closing\nBalance",
];
const lakhHtml = () =>
  statementHtml(
    [
      {
        above: ["Example Co-operative Bank", "Account holder: Arif Hossain"],
        head: [LAKH_HEAD],
        body: [
          ["01/01/2026", "OPENING BALANCE", "", "", "", "1,25,000.00 Cr"],
          [
            "05/01/2026",
            "NEFT ACME TRADING\nLIMITED DHAKA",
            "000412",
            "",
            "85,000.00",
            "2,10,000.00 Cr",
          ],
          [
            "06/01/2026",
            "CHQ PAID RENT",
            "000881",
            "25,000.00",
            "",
            "1,85,000.00 Cr",
          ],
          [
            "08/01/2026",
            "POS CITY SUPERSTORE\nGULSHAN AVENUE\nCARD 4417",
            "771204",
            "3,482.50",
            "",
            "1,81,517.50 Cr",
          ],
        ],
        below: [],
        foot: "This is a computer generated statement. Page 1 of 2",
      },
      {
        above: ["Example Co-operative Bank", "Account holder: Arif Hossain"],
        head: [LAKH_HEAD],
        body: [
          [
            "11/01/2026",
            "ATM CASH 0417",
            "009120",
            "1,90,000.00",
            "",
            "8,482.50 Dr",
          ],
          ["15/01/2026", "INTEREST", "", "", "112.40", "8,370.10 Dr"],
          ["31/01/2026", "CLOSING BALANCE", "", "", "", "8,370.10 Dr"],
        ],
        below: [],
        foot: "This is a computer generated statement. Page 2 of 2",
      },
    ],
    [12, 32, 12, 15, 14, 15],
    [3, 4, 5],
  );

const cardHtml = () =>
  statementHtml(
    [
      {
        above: [
          "Example Credit Union",
          "Card ending 0417",
          "Statement closing date January 31, 2026",
        ],
        head: [["Date", "Description", "Amount"]],
        body: [
          ["Payments and credits"],
          ["01/05", "PAYMENT RECEIVED THANK YOU", "(450.00)"],
          ["01/09", "RETURN ONLINE BOOKSHOP", "(45.00)"],
          ["Purchases"],
          ["01/06", "CITY SUPERSTORE\nLEEDS", "86.40"],
          ["01/08", "AIRLINE TICKET\nREF QX7K2P\nLONDON TO ROME", "1,234.56"],
          ["01/11", "PHARMACY PLUS", "18.75"],
        ],
        below: [],
        foot: "Example Credit Union is an invented name. Page 1 of 2",
      },
      {
        above: ["Example Credit Union", "Card ending 0417, continued"],
        head: [],
        body: [
          ["01/18", "RESTAURANT THE OLD MILL", "23.40"],
          ["01/22", "INTERNET BILL FASTNET", "39.00"],
          ["Fees"],
          ["01/31", "LATE FEE", "25.00"],
          ["01/31", "FOREIGN USE FEE", "3.10"],
        ],
        below: [],
        foot: "Example Credit Union is an invented name. Page 2 of 2",
      },
    ],
    [16, 60, 24],
    [2],
  );

/** One line of a drawn statement: its cells, at the columns' edges. */
type Line = readonly string[];
interface DrawnPage {
  above: readonly string[];
  lines: readonly Line[];
  foot: string;
}
const FIXED = new Date("2026-02-01T00:00:00Z");

/** `left[c]` starts a column; `right[c]` ends one set flush right. */
async function drawn(
  pages: readonly DrawnPage[],
  edges: readonly { left?: number; right?: number }[],
): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  doc.setCreationDate(FIXED);
  doc.setModificationDate(FIXED);
  const all = pages.flatMap((p) => [...p.above, ...p.lines.flat(), p.foot]);
  const font: PDFFont = await embedDrawingFont(doc, all);
  for (const p of pages) {
    const page = doc.addPage([595, 842]);
    let y = 780;
    for (const line of p.above) {
      page.drawText(line, { x: 50, y, size: 10, font });
      y -= 16;
    }
    y -= 14;
    for (const line of p.lines) {
      line.forEach((text, c) => {
        if (!text) return;
        const edge = edges[c]!;
        const x = edge.left ?? edge.right! - font.widthOfTextAtSize(text, 9);
        page.drawText(text, { x, y, size: 9, font });
      });
      y -= 13;
    }
    page.drawText(p.foot, { x: 50, y: 36, size: 7.5, font });
  }
  return doc.save();
}

const SUFFIX_HEAD = ["DATE", "DETAILS", "AMOUNT", "BALANCE"];
const suffixPdf = () =>
  drawn(
    [
      {
        above: ["EXAMPLE TRUST BANK", "ACCOUNT 0123 4567", "JANUARY 2026"],
        lines: [
          SUFFIX_HEAD,
          ["01 JAN", "BALANCE FORWARD", "", "210.40 DR"],
          ["02 JAN", "SALARY ACME TRADING", "1,950.00 CR", "1,739.60 CR"],
          ["03 JAN", "CHEQUE 000881", "350.00 DR", "1,389.60 CR"],
          ["06 JAN", "SERVICE CHARGE", "4.50 DR", "1,385.10 CR"],
        ],
        foot: "Example Trust Bank is an invented name. Page 1 of 2",
      },
      {
        above: ["EXAMPLE TRUST BANK", "ACCOUNT 0123 4567"],
        lines: [
          SUFFIX_HEAD,
          ["11 JAN", "TRANSFER TO SAVINGS", "1,500.00 DR", "114.90 DR"],
          ["19 JAN", "DEPOSIT BRANCH 12", "200.00 CR", "85.10 CR"],
          ["31 JAN", "CLOSING BALANCE", "", "85.10 CR"],
        ],
        foot: "Example Trust Bank is an invented name. Page 2 of 2",
      },
    ],
    [{ left: 50 }, { left: 110 }, { right: 440 }, { right: 545 }],
  );

const lastLinePdf = () =>
  drawn(
    [
      {
        above: ["Example Building Society", "Account 7730 0417"],
        lines: [
          ["Date", "Details", "Debit", "Credit", "Balance"],
          ["01 Jan 2026", "Opening balance", "", "", "900.00"],
          ["02 Jan 2026", "Faster payment"],
          ["", "from S Ahmed", "", "120.00", "1,020.00"],
          ["04 Jan 2026", "Card purchase"],
          ["", "City Superstore"],
          ["", "card 4417", "35.20", "", "984.80"],
          ["07 Jan 2026", "Standing order"],
          ["", "Mill Lane rent", "500.00", "", "484.80"],
        ],
        foot: "Example Building Society is an invented name. Page 1 of 2",
      },
      {
        above: ["Example Building Society", "Account 7730 0417"],
        lines: [
          ["Date", "Details", "Debit", "Credit", "Balance GBP"],
          ["12 Jan 2026", "Interest", "", "0.42", "485.22"],
          ["18 Jan 2026", "Cash machine"],
          ["", "High Street", "40.00", "", "445.22"],
          ["31 Jan 2026", "Closing balance", "", "", "445.22"],
        ],
        foot: "Example Building Society is an invented name. Page 2 of 2",
      },
    ],
    [
      { left: 50 },
      { left: 125 },
      { right: 360 },
      { right: 450 },
      { right: 545 },
    ],
  );

/** The four Chromium prints, as HTML. */
export const STATEMENT_HTML = {
  wrapped: wrappedHtml,
  german: germanHtml,
  lakh: lakhHtml,
  card: cardHtml,
} as const;
/** The two drawn with pdf-lib. */
export const STATEMENT_DRAWN = {
  suffix: suffixPdf,
  lastline: lastLinePdf,
} as const;
export type StatementLayout =
  keyof typeof STATEMENT_HTML | keyof typeof STATEMENT_DRAWN;

/**
 * A layout's pages as Extract Tables' engine gets them. The four Chromium
 * prints are captured (`./statement-words.json`: the PDFs Playwright's
 * Chromium printed on 2026-12-26, read by pdf.js through
 * `@/tests/table-proof-fixtures`'s `pdfjsLayout`, since no poppler is
 * installed on the development host); each carries the SHA-256 of the HTML it
 * was printed from, which `statement.test.ts` holds to today's.
 */
export async function statementPages(
  name: StatementLayout,
): Promise<PdfLayoutPage[]> {
  if (name in STATEMENT_DRAWN)
    return (
      await pdfjsLayout(
        await STATEMENT_DRAWN[name as keyof typeof STATEMENT_DRAWN](),
      )
    ).pages;
  return words[name as keyof typeof STATEMENT_HTML].pages.map((page, i) => ({
    pageNumber: i + 1,
    width: page.width,
    height: page.height,
    items: page.words.map((word) => {
      const [text, x, y, width, height] = word as [
        string,
        number,
        number,
        number,
        number,
      ];
      return { text, x, y, width, height };
    }),
  }));
}

/** The SHA-256 of the HTML each capture was printed from. */
export const capturedHtmlSha256 = (name: keyof typeof STATEMENT_HTML) =>
  words[name].htmlSha256;

/** The width of one character on a {@link gridPage}. */
export const CHAR = 5;
/**
 * A page of rows printed on a grid: a column starting with `>` in `heads` is
 * set flush right. A row of one string is a line at the left edge.
 */
export function gridPage(
  rows: readonly (readonly string[] | string)[],
  { pageNumber = 1, right = [2, 3, 4], edges = [40, 130, 380, 460, 560] } = {},
): PdfLayoutPage {
  const items = rows.flatMap((row, r) =>
    (typeof row === "string" ? [row] : row).flatMap((text, c) => {
      const flush = typeof row !== "string" && right.includes(c);
      let x = flush ? edges[c]! - text.length * CHAR : edges[c]!;
      return text.split(" ").flatMap((word) => {
        const item = {
          text: word,
          x,
          y: 760 - 14 * r,
          width: word.length * CHAR,
          height: 9,
        };
        x += (word.length + 0.6) * CHAR;
        return word ? [item] : [];
      });
    }),
  );
  return { pageNumber, width: 612, height: 792, items };
}
