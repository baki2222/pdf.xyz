/**
 * One run of page numbers across several files (audit page-numbers#4,
 * 2026-12-23): which numbers each file takes, worked out BEFORE the run and
 * never changed during it.
 *
 * The rule for a file that cannot be numbered, in two parts:
 *
 *  - Known before the run (locked, damaged, not readable): the file takes no
 *    numbers. The sequence passes over it with no gap, and the page says so
 *    beside the list, by name, before Run can be pressed.
 *  - Found during the run (it failed, or the batch was stopped): its numbers
 *    stay its own. Every other file keeps the numbers the list showed, the
 *    page names the numbers that are in no file, and Retry failed gives the
 *    file those same numbers.
 *
 * So a number shown before the run is the number in the file, always, and a
 * gap is never silent. Pure arithmetic; `page-sequence.test.ts` holds it to
 * the engine's own plan.
 */

/** Said on the batch and on the tool's page: how a continued run counts. */
export const PAGE_NUMBER_BATCH_CONTINUES =
  "Numbering runs on from one file to the next, in the order of the list.";

/** The numbers one file takes. */
export interface SequenceSpan {
  pages: number;
  /** The number its first page counts as: the engine's First number. */
  start: number;
  /** The number its last page counts as. */
  end: number;
  /**
   * The first number printed: `start`, or the one after it when the cover is
   * left blank. Null when no page of the file prints a number.
   */
  first: number | null;
}

export interface PageSequence {
  /** One per file, in order; null for a file that takes no numbers. */
  spans: (SequenceSpan | null)[];
  /** The last number of the whole run: what {total} prints in every file. */
  last: number;
  /** The first number a later set can use without repeating one. */
  next: number;
}

/**
 * Give each file its numbers, in order. `pages` holds each file's page
 * count, or null for a file that takes none.
 */
export function planPageSequence(
  pages: readonly (number | null)[],
  startAt: number,
  skipCover = false,
): PageSequence {
  let next = startAt;
  const spans = pages.map((count): SequenceSpan | null => {
    if (count === null || count < 1) return null;
    const start = next;
    next += count;
    const first = skipCover ? start + 1 : start;
    return {
      pages: count,
      start,
      end: next - 1,
      first: first < next ? first : null,
    };
  });
  return { spans, last: next - 1, next };
}

/** "ACME-000001 to ACME-000003", or the one number of a one-page file. */
export function rangeText(
  from: number,
  to: number,
  label: (n: number) => string,
): string {
  return from === to ? label(from) : `${label(from)} to ${label(to)}`;
}

/** How a batch left one file: the machine's own status words. */
export type SequenceOutcome =
  "queued" | "running" | "done" | "error" | "skipped" | "canceled";

export interface SequenceRow {
  name: string;
  span: SequenceSpan | null;
  outcome: SequenceOutcome;
  /** Its output is held back from Download all until it is included. */
  held?: boolean;
}

const names = (rows: readonly SequenceRow[]) =>
  rows.map((row) => row.name).join(", ");

/**
 * What the reader has to know about the run's gaps, one sentence each, and
 * nothing when there is none.
 */
export function sequenceNotices(
  rows: readonly SequenceRow[],
  label: (n: number) => string,
): string[] {
  const out: string[] = [];
  const passed = rows.filter((row) => row.span === null);
  if (passed.length > 0 && passed.length < rows.length) {
    const one = passed.length === 1;
    out.push(
      `${names(passed)} can’t be numbered, so ${one ? "it takes" : "they take"} no numbers and the count passes over ${one ? "it" : "them"}. If ${one ? "it belongs" : "they belong"} in this sequence, fix ${one ? "that file" : "those files"} first and add the set again.`,
    );
  }
  for (const row of rows) {
    if (!row.span) continue;
    const range = rangeText(
      row.span.first ?? row.span.end,
      row.span.end,
      label,
    );
    if (row.outcome === "error")
      out.push(
        `${row.name} failed: ${range} ${row.span.pages === 1 ? "is" : "are"} in no file. The other files keep the numbers shown before the run. Retry failed tries it again with the same numbers.`,
      );
    else if (row.outcome === "canceled")
      out.push(
        `${row.name} was not numbered: ${range} ${row.span.pages === 1 ? "is" : "are"} in no file.`,
      );
    else if (row.outcome === "done" && row.held)
      out.push(
        `${row.name} holds ${range}. It is digitally signed, so it is left out of Download all until you include it below.`,
      );
  }
  return out;
}

/**
 * The first number after everything this run used, or null when it finished
 * no file. A failed file's numbers count as used, so a retry can still fill
 * them; those of files the batch never reached do not.
 */
export function nextSequenceNumber(
  rows: readonly SequenceRow[],
): number | null {
  if (!rows.some((row) => row.outcome === "done" && row.span)) return null;
  let end = -1;
  for (const { span, outcome } of rows)
    if (span && outcome !== "canceled") end = Math.max(end, span.end);
  return end + 1;
}
