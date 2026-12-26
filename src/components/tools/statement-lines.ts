import {
  STATEMENT_OTHER_SHEET_NAME,
  STATEMENT_SHEET_NAME,
} from "@/lib/jobs/extract-tables-options";
import type {
  StatementResultMeta,
  TableExtractResultMeta,
} from "@/lib/jobs/table-extract-results";

/** "1 payment", "11 payments". */
const many = (n: number, noun: string) =>
  `${n.toLocaleString("en-US")} ${noun}${n === 1 ? "" : "s"}`;

/** The first sentence of the card: what was found. */
export function statementReadySentence(
  found: StatementResultMeta | undefined,
): string {
  return found
    ? `Your sheet is ready, with ${many(found.payments, "payment")}.`
    : "Your sheet is ready.";
}

/**
 * What a reader must know before they rely on the sheet: does the running
 * balance follow, what was left as text, and what is not among the
 * transactions. From `job.results.tables` and nothing else; a record without
 * the block says nothing.
 */
export function statementLines(
  tables: TableExtractResultMeta | undefined,
): string[] {
  const found = tables?.statement;
  if (!found) return [];
  const lines: string[] = [];
  if (found.balanceWrong > 0) {
    const rows = found.balanceWrongRows;
    const rest = found.balanceWrong - rows.length;
    const list = [...rows.map(String), ...(rest > 0 ? [`${rest} more`] : [])];
    const named =
      list.length === 1
        ? list[0]!
        : `${list.slice(0, -1).join(", ")} and ${list.at(-1)}`;
    lines.push(
      `The balance does not follow from the row before it in ${rows.length === 1 && rest === 0 ? "row" : "rows"} ${named} of the sheet “${STATEMENT_SHEET_NAME}”. Check the amounts there against the PDF.`,
    );
  } else if (found.balanceChecked > 0)
    lines.push(
      found.balanceChecked >= found.payments
        ? "We added up the payments, and they match the balances the statement prints."
        : `We added up ${found.balanceChecked} of the ${found.payments} payments, and they match the balances the statement prints.`,
    );
  else
    lines.push(
      "The payments could not be checked against a running balance. Compare the amounts with the PDF.",
    );
  if (found.amountsAsText > 0)
    lines.push(
      `${many(found.amountsAsText, "amount")} stayed text, as printed, because the statement does not show for certain what ${found.amountsAsText === 1 ? "it means" : "they mean"}. A sum leaves ${found.amountsAsText === 1 ? "it" : "them"} out.`,
    );
  if (found.datesAsText > 0)
    lines.push(
      `${many(found.datesAsText, "date")} stayed text, as printed, because the statement does not show the full date for certain.`,
    );
  if (found.linesLeftOut > 0)
    lines.push(
      `${many(found.linesLeftOut, "line")} with a date and an amount did not fit the columns and ${found.linesLeftOut === 1 ? "is" : "are"} not in the sheet. Look for ${found.linesLeftOut === 1 ? "it" : "them"} in the PDF.`,
    );
  if (found.otherTables > 0)
    lines.push(
      `${many(found.otherTables, "table")} without payments ${found.otherTables === 1 ? "is" : "are"} on the sheet “${STATEMENT_OTHER_SHEET_NAME}”.`,
    );
  return lines;
}
