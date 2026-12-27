import { fileWithoutText, type PdfCompareResult } from "@/lib/pdf/compare-pdf";
import { CONTEXT, hunkHeader, type Hunk } from "@/lib/pdf/compare/hunks";
import type { CompareOptions } from "@/lib/pdf/compare/lines";
import type { WordToken } from "@/lib/pdf/compare/words";

/**
 * The downloadable report: the header (both files, page counts, sizes, what
 * was compared and what was set aside), then only the changes — each hunk
 * headed with the page it sits on in each file, `@@ Page 2 -> page 3 @@`,
 * with up to {@link CONTEXT} unchanged lines around it.
 *
 * Lines keep the old prefixes, verbatim text: two spaces for context, `- ` for
 * a line only in the first PDF, `+ ` for one only in the second. A paired
 * line whose words were marked gets one more line, `~ `, with the removed
 * words as `[-…-]` and the added ones as `{+…+}`, so a tool that reads the
 * `+`/`-` lines is not handed rewritten text.
 *
 * Until 2026-11-14 the report printed EVERY line of both documents under
 * `Diff:`; it is in this walked copy root now, out of `compare-pdf.ts`.
 */

/** "ignore case, ignore page headers and numbers", or null for none. */
export function optionsPhrase(options: CompareOptions): string | null {
  const parts = [
    options.ignoreCase ? "ignore case" : null,
    options.ignoreFurniture ? "ignore page headers and numbers" : null,
  ].filter((p): p is string => p !== null);
  return parts.length > 0 ? parts.join(", ") : null;
}

function lineCount(n: number): string {
  return `${n.toLocaleString("en-US")} ${n === 1 ? "line" : "lines"}`;
}

/**
 * How much "ignore page headers and numbers" set aside, per file. Until
 * 2026-11-14 only the downloaded report gave the count (second review of
 * audit compare-pdf#4): the page said "ignoring page headers and numbers"
 * over a green "matches", and nothing on it said how much had gone.
 */
export function setAsideSentence(dropped: {
  left: number;
  right: number;
}): string {
  return `Set aside as page headers and numbers: ${lineCount(dropped.left)} from the first PDF, ${lineCount(dropped.right)} from the second.`;
}

/**
 * "ignoring case, ignoring page headers and numbers (6 lines set aside from
 * the first PDF, 6 from the second)", or null under no option: the page's
 * summary, its live line and its "no differences" sentence all say it.
 */
export function ignoringSummary(
  result: Pick<PdfCompareResult, "options" | "dropped">,
): string | null {
  const parts: string[] = [];
  if (result.options.ignoreCase) parts.push("ignoring case");
  if (result.options.ignoreFurniture)
    parts.push(
      `ignoring page headers and numbers (${lineCount(result.dropped.left)} set aside from the first PDF, ${lineCount(result.dropped.right)} from the second)`,
    );
  return parts.length > 0 ? parts.join(", ") : null;
}

/**
 * Lines listed without word marks. Not "long lines": a pair is also skipped
 * once the comparison's shared marking budget is spent, and 2,500 short
 * lines were called long until 2026-11-14 (second review).
 */
export function fallbackSentence(count: number): string {
  return `Word marks skipped for ${lineCount(count)}: too long to mark, or past the marking budget of a very large comparison. They are listed without word marks.`;
}

/** "No selectable-text differences found", qualified by any option. */
export function noDifferencesSentence(
  result: Pick<PdfCompareResult, "options" | "dropped">,
): string {
  const ignoring = ignoringSummary(result);
  return ignoring
    ? `No selectable-text differences found (${ignoring}).`
    : "No selectable-text differences found.";
}

/**
 * A changed line as a screen reader says it. Most say nothing for <del> and
 * <ins>, so words round each mark say where it starts and ends. The list and
 * the HTML download both say this one sentence, apart from the line that is
 * seen: words that are hidden in the middle of a line are a thing of no
 * direction there, and the browser put the two halves of "36,000" round it in
 * the order of the line, "000,36" (until 2026-12-28).
 */
export function spokenLine(
  tokens: readonly WordToken[],
  side: "removed" | "added",
): string {
  let out = "";
  for (const t of tokens)
    if (t.k === "same") out += side === "added" ? (t.right ?? t.text) : t.text;
    else if (t.k === side) out += `[${side}: ${t.text}]`;
  return out;
}

/** A word-marked pair as one line: same text, `[-removed-]`, `{+added+}`. */
export function markedLine(tokens: readonly WordToken[]): string {
  return tokens
    .map((t) =>
      t.k === "same"
        ? t.text
        : t.k === "removed"
          ? `[-${t.text}-]`
          : `{+${t.text}+}`,
    )
    .join("");
}

function pageList(pages: readonly number[]): string {
  return pages.length > 0 ? pages.join(", ") : "none";
}

/**
 * The report's scope sentence. The HTML redline (`redline-html.ts`) prints
 * the same words, so it is one constant.
 */
export const SCOPE_SENTENCE = `Scope: selectable text, page count, and file size only. This is not OCR and not a pixel-perfect visual diff. Only changes are listed, with ${CONTEXT} lines of context and the page they sit on in each file.`;

/** One header line of the report: `Label: value`. */
export interface ReportField {
  label: string;
  value: string;
}

/**
 * The header fields, in order: Pages, Bytes, Comparable text, Selectable
 * text identical, Changed lines, Options, and Pages without selectable text
 * when there are any. The .txt prints each as `Label: value`, the HTML
 * redline as a `<dt>`/`<dd>` pair: one definition, so they cannot disagree.
 */
export function reportFields(
  result: Omit<PdfCompareResult, "report">,
): ReportField[] {
  const scanned = fileWithoutText(result);
  const compared = result.hasComparableText;
  const options = optionsPhrase(result.options);
  const fields: ReportField[] = [
    {
      label: "Pages",
      value: `${result.leftPageCount} vs ${result.rightPageCount} (${result.pageDelta >= 0 ? "+" : ""}${result.pageDelta})`,
    },
    {
      label: "Bytes",
      value: `${result.leftSize} vs ${result.rightSize} (${result.sizeDelta >= 0 ? "+" : ""}${result.sizeDelta})`,
    },
    {
      label: "Comparable text",
      value: compared
        ? "yes"
        : scanned
          ? `no (${scanned} has no selectable text)`
          : "no (neither PDF has selectable text)",
    },
    // Without text on both sides there is no evidence either way, so neither
    // "yes" nor "no" is a claim this report can make. Under an option, "yes"
    // is only true of what was compared, so it says so.
    {
      label: "Selectable text identical",
      value: compared
        ? result.identicalText
          ? options
            ? `yes (with ${options})`
            : "yes"
          : "no"
        : "not compared",
    },
    {
      label: "Changed lines",
      value: compared
        ? `${result.summary.changedLines} (${result.summary.addedLines} added, ${result.summary.removedLines} removed)`
        : "not compared",
    },
    {
      label: "Options",
      value: !options
        ? "none"
        : result.options.ignoreFurniture
          ? `${options} (${lineCount(result.dropped.left)} set aside from the first PDF, ${lineCount(result.dropped.right)} from the second)`
          : options,
    },
  ];
  const { left, right } = result.pagesWithoutText;
  if (compared && (left.length > 0 || right.length > 0)) {
    fields.push({
      label: "Pages without selectable text",
      value: `first PDF ${pageList(left)}; second PDF ${pageList(right)}`,
    });
  }
  return fields;
}

/**
 * What the report says under "Changes:" when it lists no hunk — a file with
 * no text, neither with text, or no differences — or null when it lists the
 * hunks.
 */
export function changesSentence(
  result: Omit<PdfCompareResult, "report">,
): string | null {
  const scanned = fileWithoutText(result);
  if (scanned)
    return `${scanned} has no selectable text, so there is nothing to compare the other file's text against. It is probably a scanned or image-only PDF: run OCR PDF on it first, then compare again.`;
  if (!result.hasComparableText)
    return "No selectable text was found in either PDF. Use OCR first for scanned/image-only PDFs.";
  if (result.hunks.length === 0 || result.identicalText)
    return noDifferencesSentence(result);
  return null;
}

/**
 * Each side's kept lines by index, read from the diff: what a hunk's ops
 * point at. Shared by the report and the HTML redline.
 */
export function lineTexts(result: Pick<PdfCompareResult, "diff">): {
  left: Map<number, string>;
  right: Map<number, string>;
} {
  const left = new Map<number, string>();
  const right = new Map<number, string>();
  for (const line of result.diff) {
    if (line.left !== undefined) left.set(line.left, line.text);
    if (line.right !== undefined) right.set(line.right, line.text);
  }
  return { left, right };
}

/**
 * A hunk's word marks by line: a paired line's tokens, or null when a bound
 * skipped the pair (absent: the line has no partner). The report writes a
 * `~ ` line from `byRight`; the HTML redline marks both sides.
 */
export function hunkMarks(hunk: Pick<Hunk, "pairs">): {
  byLeft: Map<number, WordToken[] | null>;
  byRight: Map<number, WordToken[] | null>;
} {
  return {
    byLeft: new Map(hunk.pairs.map((p) => [p.left, p.tokens])),
    byRight: new Map(hunk.pairs.map((p) => [p.right, p.tokens])),
  };
}

export function buildReport(result: Omit<PdfCompareResult, "report">): string {
  const lines = [
    `PDF comparison: ${result.leftName} vs ${result.rightName}`,
    "",
    SCOPE_SENTENCE,
    "",
    ...reportFields(result).map((f) => `${f.label}: ${f.value}`),
  ];
  if (result.wordFallbacks > 0)
    lines.push(fallbackSentence(result.wordFallbacks));
  lines.push("", "Changes:");

  const said = changesSentence(result);
  if (said !== null) {
    lines.push(said);
  } else {
    const text = lineTexts(result);
    result.hunks.forEach((hunk, n) => {
      if (n > 0) lines.push("");
      lines.push(`@@ ${hunkHeader(hunk, "->")} @@`);
      const { byRight } = hunkMarks(hunk);
      for (const op of hunk.ops) {
        if (op.k === "same") lines.push(`  ${text.left.get(op.a)}`);
        else if (op.k === "removed") lines.push(`- ${text.left.get(op.a)}`);
        else {
          lines.push(`+ ${text.right.get(op.b)}`);
          const tokens = byRight.get(op.b);
          if (tokens) lines.push(`~ ${markedLine(tokens)}`);
        }
      }
    });
  }
  return lines.join("\n");
}
