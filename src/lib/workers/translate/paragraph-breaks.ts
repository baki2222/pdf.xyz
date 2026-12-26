/**
 * A page sent as flow comes back with one paragraph per LINE. This writes that
 * reply as the Markdown it is read as everywhere after: a blank line between
 * paragraphs.
 *
 * ── THE DEFECT ──────────────────────────────────────────────────────────────
 *
 * `flowPageText` joins a page's paragraphs with one `\n`, and the model gives
 * the lines back as they came. In Markdown a single line break is only a
 * space, so the PDF (`./typeset`) and any viewer of `translation.md` ran the
 * whole page into one paragraph (seen on the live site, 2026-12-26).
 *
 * ── WHERE IT APPLIES ────────────────────────────────────────────────────────
 *
 * Only to text whose pages were ALL sent as flow, which the caller knows from
 * the reading-order gate's own outcome ({@link sentAsFlow}), never from how
 * the text looks. A `-layout` page's single `\n` is where the source line
 * wrapped, and stays a space.
 *
 * ── WHAT MAY CHANGE ─────────────────────────────────────────────────────────
 *
 * Whitespace, and nothing else: a blank line is put in, or two spaces before
 * the break (Markdown's own line break) where a blank line would change what
 * the next line IS. Lines that Markdown reads together stay together: table
 * rows, list items, quote lines, a code block, a heading and its underline.
 * What a line is, is asked of the parser that prints it
 * (`parseMarkdownBlocks`), so there is no second grammar here to drift.
 *
 * WORKER-ONLY. The tests: `paragraph-breaks.test.ts`.
 */
import { parseMarkdownBlocks } from "@/lib/pdf/markdown-to-pdf";
import type { ReadingOrderOutcome } from "./reading-order";

/**
 * Were ALL of `pages` sent as flow text? False for no pages: a document with
 * no page plan was sent as `-layout`.
 */
export function sentAsFlow(
  outcomes: ReadonlyMap<number, ReadingOrderOutcome>,
  pages: readonly number[],
): boolean {
  return pages.length > 0 && pages.every((p) => outcomes.get(p) === "flow");
}

/**
 * What a line is on its own. `hidden` is a line Markdown does not print there
 * (a link definition, `[1]: https://…`): under a blank line it would vanish.
 */
type LineKind =
  "prose" | "hidden" | "list" | "quote" | "table" | "code" | "other";

function kindOf(line: string): LineKind {
  const [first, ...rest] = parseMarkdownBlocks(line);
  // A footnote definition prints at the end of the document, after a rule.
  if (!first || (first.kind === "rule" && rest.length > 0)) return "hidden";
  switch (first.kind) {
    case "paragraph":
      return "prose";
    case "list-item":
      return "list";
    case "quote":
    case "code":
      return first.kind;
    default:
      return "other";
  }
}

/** The line's indentation in columns, a tab as the parser's four. */
function indentOf(line: string): number {
  const blank = line.slice(0, line.length - line.trimStart().length);
  return blank.replace(/\t/g, "    ").length;
}

/** The run of `` ` `` or `~` that opens a code fence. */
const FENCE = /^(?:`{3,}|~{3,})/;

const opensTable = (line: string, next: string | undefined): boolean =>
  next !== undefined &&
  line.includes("|") &&
  next.includes("|") &&
  next.includes("-") &&
  parseMarkdownBlocks(`${line.trim()}\n${next.trim()}`)[0]?.kind === "table";

/** Does `line` leave `**` open: an odd number of them? */
const oddBold = (line: string): boolean => line.split("**").length % 2 === 0;

/**
 * For each line, is bold text open at its end that a later line of the same
 * run closes? A blank line there would print the asterisks.
 */
function boldRunsOn(lines: readonly string[]): boolean[] {
  const on = lines.map(() => false);
  let opened = -1;
  lines.forEach((line, i) => {
    if (!line.trim()) opened = -1;
    else if (oddBold(line)) {
      if (opened < 0) opened = i;
      else {
        on.fill(true, opened, i);
        opened = -1;
      }
    }
  });
  return on;
}

/** What a line kept inside the text above it leaves open. */
const containerOf = (before: LineKind | "blank"): LineKind =>
  before === "list" || before === "quote" ? before : "prose";

/** Every line break of `reply` as a paragraph boundary. See the docblock. */
export function breakParagraphs(reply: string): string {
  const lines = reply.split(/\r\n|\r|\n/);
  const bold = boldRunsOn(lines);
  let out = "";
  let before: LineKind | "blank" = "blank";
  let fence: string | null = null;

  for (const [i, raw] of lines.entries()) {
    const trimmed = raw.trim();
    const start = i === 0 ? "" : "\n";

    if (fence !== null) {
      out += start + raw;
      if (
        trimmed.length >= fence.length &&
        trimmed === fence[0]!.repeat(trimmed.length)
      ) {
        fence = null;
        before = "other";
      }
      continue;
    }
    if (trimmed === "") {
      out += start + raw;
      before = "blank";
      continue;
    }

    const indent = indentOf(raw);
    const next = lines[i + 1];
    let kind = kindOf(trimmed);
    if (kind === "code") fence = FENCE.exec(trimmed)![0];
    else if (kind === "prose" && before === "table" && trimmed.includes("|"))
      kind = "table";
    else if (kind !== "list" && opensTable(trimmed, next)) kind = "table";
    // An indented line that starts a run is code the model wrote.
    else if (kind === "prose" && indent >= 4 && before === "blank")
      kind = "code";

    // Lines Markdown reads together, or that the model broke itself.
    const underline: boolean =
      before === "prose" && /^(?:=+|-+)$/.test(trimmed);
    const together =
      before === "blank" ||
      underline ||
      (before === kind && kind !== "prose" && kind !== "other") ||
      (before === "list" && indent > 0) ||
      (before === "code" && indent >= 4) ||
      // Four spaces after a blank line would be code: a list the model
      // indented that far stays as it wrote it.
      (kind === "list" && indent >= 4) ||
      (kind === "hidden" && before === "table") ||
      ((before === "prose" || kind === "hidden") &&
        (kind === "prose" || kind === "hidden") &&
        (out.endsWith("  ") || out.endsWith("\\")));

    // Indented under a list item, or kept close to the text before it: still
    // a line of that item or text.
    const within: boolean =
      fence === null &&
      ((before === "list" && indent > 0) || kind === "hidden");
    const after: LineKind = within ? containerOf(before) : kind;

    if (together) {
      out += start + raw;
      before = underline ? "other" : after;
      continue;
    }
    // A blank line would hide this line, or cut bold text in two.
    const keepClose =
      kind === "hidden" ||
      (kind === "prose" && before === "prose" && bold[i - 1] === true);
    const line = indent >= 4 ? raw.trimStart() : raw;
    out += keepClose ? `  \n${line}` : `\n\n${line}`;
    before = after;
  }
  return out;
}
