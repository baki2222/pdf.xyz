import type { ToolContent } from "./types";
import {
  STATEMENT_OTHER_SHEET_NAME,
  STATEMENT_SHEET_NAME,
} from "@/lib/jobs/extract-tables-options";
import { WORD_OCR_LABEL } from "@/lib/jobs/pdf-office-export";
import { PDF_OPEN_PASSWORD_LABEL } from "@/lib/jobs/pdf-open-password";
import { TABLE_PREVIEW_ROWS } from "@/lib/jobs/table-preview-limits";
import { DEFAULT_RETENTION } from "@/lib/jobs/types";
import { getToolBySlug } from "@/lib/tools";
import { toolFileCeilingMb } from "@/lib/tools/file-ceilings";

/*
 * Every sentence about rows, amounts, dates and balances was read from
 * `workers/table-extract/statement.ts` and is run by
 * `bank-statement-copy.test.ts` on statements with those very cells
 * (2026-12-26). The panel is `table-extract-worker-panel.tsx`, the result
 * card `statement-result.tsx`.
 */
const tool = getToolBySlug("bank-statement-to-excel");
if (!tool)
  throw new Error("bank-statement-to-excel content has no catalogue tool");
const CEILING_MB = toolFileCeilingMb(tool);
if (CEILING_MB === null)
  throw new Error(
    "bank-statement-to-excel content states a file ceiling it cannot find",
  );
const LINK_MINUTES = DEFAULT_RETENTION.outputTtlMinutes;

const content: ToolContent = {
  slug: "bank-statement-to-excel",

  seoTitle: "Bank Statement PDF to Excel (XLSX) and CSV",

  metaDescription:
    "Turn a bank statement PDF into one Excel sheet: pages joined, long descriptions in one cell, amounts you can add up. Your file is deleted after the job.",

  intro: [
    "A bank statement is hard to copy. Each page repeats its headings, a long description runs over two or three lines, and the amounts paste as text. This tool reads the statement as one list of payments and writes it to one Excel sheet, with a CSV file beside it.",
    "It does four things that a plain table converter does not. It joins the pages and prints the headings once. It puts a description of several lines back in one cell. It reads amounts such as 1.234,56-, (45.00) and 1,234.56 CR as numbers. And when the statement prints a running balance, it adds up the payments and tells you which rows do not match.",
    `Your statement is uploaded to our secure server over an encrypted connection. The server deletes it when the job finishes. The link to the result stops working after ${LINK_MINUTES} minutes, and a daily storage rule erases the stored copy after that. No AI service reads it.`,
  ],

  useCases: [
    {
      title: "Accounts and tax",
      body: "Get a year of payments into a sheet you can sort, filter and add up, when your bank only offers PDF files for older months.",
    },
    {
      title: "A credit card bill",
      body: "Sections such as Purchases, Payments and Fees keep their names, each above its own payments. An amount in brackets becomes a number below zero.",
    },
    {
      title: "Statements from another country",
      body: "Amounts written as 2.310,45 or 1,25,000.00 become numbers too. The tool looks at every amount in the statement first, to see which mark is the decimal one.",
    },
  ],

  steps: [
    {
      title: "Add the statement",
      body: `Drop one PDF on the box that says Add your PDF, or browse. A file over ${CEILING_MB} MB is refused before anything is sent. If the PDF needs a password to open, type it in the ${PDF_OPEN_PASSWORD_LABEL} field that appears under the file.`,
    },
    {
      title: "Turn on OCR for a scan",
      body: `A scan or a photo of a paper statement is a picture and has no text to read. Tick “${WORD_OCR_LABEL}” and pick the language of the statement. Our server then reads the words first, in the same job.`,
    },
    {
      title: "Press Make the Excel sheet",
      body: "The button works while the badge reads Secure server. Your file is uploaded only when you press it.",
    },
    {
      title: "Read the note, then download",
      body: `The result says how many payments were found and if they match the printed balances. It also counts what stayed text. The Excel file holds amounts and dates as values; the CSV file holds them as printed, such as 1.234,56- or 1,234.56 CR. Under the two Download buttons you see the first ${TABLE_PREVIEW_ROWS} rows. Compare some rows with the PDF before you rely on the sheet.`,
    },
  ],

  faqs: [
    {
      q: "Is my bank statement uploaded?",
      a: `Yes. Our secure server reads it, because this needs a program that a browser cannot run. The server deletes your PDF when the job finishes. The link to the result stops working after ${LINK_MINUTES} minutes, and a daily storage rule erases the stored result after that.`,
    },
    {
      q: "Can it read a scanned statement?",
      a: `Yes, with “${WORD_OCR_LABEL}” ticked. Without it, a scan has no text, so the job stops and says so. OCR can misread a figure, so check every amount against the paper. The check of the running balance helps to find a wrong one.`,
    },
    {
      q: "Why did some amounts or dates stay text?",
      a: "A wrong amount is worse than one left as text, so the tool does not guess. A date with no year or a year of two figures, such as 03.01. or 05/01/26, stays text. So does 05/01/2026, unless another date in the statement shows if the day or the month comes first. An amount stays text when the statement writes amounts in two ways that do not fit together, or when only some amounts in a column carry CR or DR. The result says how many stayed text.",
    },
    {
      q: "What do CR and DR become?",
      a: "When every amount in a balance or amount column carries CR or DR, a DR amount becomes a number below zero, and Excel still shows the letters. A balance marked OD, for overdrawn, also becomes a number below zero, even when the other balances carry no mark. In a debit or credit column the heading already says which way the money went, so a marked amount there stays text. When Dr and Cr stand in a column of their own, the amounts stay as printed beside it, and the balance check reads the letters.",
    },
    {
      q: "How does the balance check work?",
      a: "It starts from a printed balance, adds what came in, takes away what went out, and compares the answer with the next printed balance. It needs a balance column and something that says which way each payment goes: headings for money in and money out, a minus, or a column of Dr and Cr. Without those, the result says that the payments could not be checked. A match covers only the rows in the sheet, and it does not prove that every description is right.",
    },
    {
      q: "What does it not do?",
      a: `It does not sort payments into groups such as food or rent, and it does not make QBO, QFX or OFX files. A table with different headings on a later page starts a new block under its own headings. When a page prints no headings and its columns moved, the balances must show which column is which; if they do not, the result counts the lines that are left out. A table without a date beside each amount goes on a second sheet, “${STATEMENT_OTHER_SHEET_NAME}”, unless it clearly goes on from the payments before it; the payments are on “${STATEMENT_SHEET_NAME}”. If a layout is unusual, some descriptions can stay on rows of their own, and a line of text printed under a payment can join its description. For every table as it is printed, use Extract Tables.`,
    },
  ],

  relatedGuides: ["how-to-convert-a-bank-statement-pdf-to-excel"],
};

export default content;
