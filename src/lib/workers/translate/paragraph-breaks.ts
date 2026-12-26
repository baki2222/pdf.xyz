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
 * the next line IS, or for the rows of a table sent as text. Lines that Markdown reads together stay together: table
 * rows, list items, quote lines, a code block, a heading and its underline.
 * What a line is, is asked of the parser that prints it
 * (`parseMarkdownBlocks`), so there is no second grammar here to drift.
 *
 * WORKER-ONLY. The tests: `paragraph-breaks.test.ts`.
 */
import { blockRuns, parseMarkdownBlocks } from "@/lib/pdf/markdown-to-pdf";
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

/** The parser reads `<` as HTML; the typesetter hides it, and so does this. */
const LT_STANDIN = String.fromCharCode(0xfdd0);
/** Stands at each line break while {@link markupRunsOn} asks the parser. */
const BREAK_MARK = String.fromCharCode(0xfdd2);

/**
 * For each line, is the break after it INSIDE bold, italic, struck-through or
 * code text, or a link's words? A blank line there would end the markup, and
 * its signs would print.
 *
 * Asked of the parser: every break of a run of text lines carries a mark, and
 * a mark that comes out styled or linked stood inside markup. (The last line
 * carries one too, so no line can be read as a table's or a heading's rule.)
 *
 * Only signs the MODEL wrote count. A sign that is in the text it was sent is
 * the page's own ("*Required" over "Name*"), not Markdown: read as italics
 * the two asterisks would be gone from the translation.
 */
function markupRunsOn(
  lines: readonly string[],
  kinds: readonly (LineKind | "blank")[],
  sent: string,
): boolean[] {
  const on = lines.map(() => false);
  const signs = (text: string) =>
    text
      .replace(/([*_~`])\1*/g, (run) =>
        sent.includes(run) ? ".".repeat(run.length) : run,
      )
      .replace(/\[/g, sent.includes("](") ? "." : "[")
      // Struck-through text carries no style of its own to read back.
      .replace(/~~/g, "**")
      .split("<")
      .join(LT_STANDIN);

  for (let from = 0; from < lines.length; from += 1) {
    if (kinds[from] !== "prose") continue;
    let to = from;
    while (kinds[to + 1] === "prose") to += 1;
    const run = lines.slice(from, to + 1).map((line) => line.trim());
    if (to > from && /[*_~`[]/.test(run.join("\n"))) {
      const blocks = parseMarkdownBlocks(
        signs(run.map((line) => `${line} ${BREAK_MARK}`).join("\n")),
      );
      let at = from;
      for (const { text, style, href } of blockRuns(blocks[0]!) ?? [])
        for (const ch of text)
          if (ch === BREAK_MARK) {
            on[at] = style !== 0 || href !== undefined;
            at += 1;
          }
    }
    from = to;
  }
  return on;
}

/** `12. text` or `12) text`: its number and its sign. */
const NUMBERED = /^(\d{1,9})([.)])\s/;

/**
 * Would the numbered lines from line `i` on show OTHER numbers as a list? A
 * Markdown viewer counts up from the first, so "3. Mai" over "15. Juni" shows
 * 3 and 4. A line numbered 1 begins a list whatever stands above it.
 */
function listRenumbers(
  lines: readonly string[],
  kinds: readonly (LineKind | "blank")[],
  i: number,
): boolean {
  const first = NUMBERED.exec(lines[i]!.trim());
  if (!first || Number(first[1]) === 1) return false;
  let count = Number(first[1]);
  let sign = first[2];
  for (let j = i + 1; j < lines.length; j += 1) {
    // Blank and indented lines do not end a list.
    if (kinds[j] === "blank" || indentOf(lines[j]!) > 0) continue;
    const item = kinds[j] === "list" ? NUMBERED.exec(lines[j]!.trim()) : null;
    if (!item) return false;
    // Another sign ("5)" under "4.") begins another list, at its own number.
    count = item[2] === sign ? count + 1 : Number(item[1]);
    if (Number(item[1]) !== count) return true;
    sign = item[2];
  }
  return false;
}

/**
 * A row of cells short enough to print on one line. Rows under each other are
 * a table's, and stand as lines; a longer one is a clause beside its number,
 * and stays a paragraph.
 */
const MAX_ROW = 80;
const isRow = (line: string): boolean => {
  const trimmed = line.trim();
  return trimmed.length <= MAX_ROW && trimmed.includes("\t");
};

/** What a line kept inside the text above it leaves open. */
const containerOf = (before: LineKind | "blank"): LineKind =>
  before === "list" || before === "quote" ? before : "prose";

/**
 * Every line break of `reply` as a paragraph boundary. `sent` is the text the
 * model was given. See the docblock.
 */
export function breakParagraphs(reply: string, sent: string): string {
  const lines = reply.split(/\r\n|\r|\n/);
  const kinds = lines.map((line) =>
    line.trim() ? kindOf(line.trim()) : "blank",
  );
  const inMarkup = markupRunsOn(lines, kinds, sent);
  const out: string[] = [];
  let last = "";
  let before: LineKind | "blank" = "blank";
  let fence: string | null = null;
  // Numbered lines kept as text (`listRenumbers`).
  let asText = false;
  // Under a footnote or a link definition, where an indented line is its own.
  let underNote = false;

  const put = (gap: string, line: string) => {
    out.push(gap, line);
    last = line;
  };
  // Markdown's own line break: two spaces, unless the model wrote one.
  const broken = () => last.endsWith("  ") || last.endsWith("\\");
  const lineBreak = () => (broken() ? "\n" : "  \n");

  for (const [i, raw] of lines.entries()) {
    const trimmed = raw.trim();
    const start = i === 0 ? "" : "\n";

    if (fence !== null) {
      put(start, raw);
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
      put(start, raw);
      before = "blank";
      asText = false;
      underNote = false;
      continue;
    }

    const indent = indentOf(raw);
    const next = lines[i + 1];
    let kind = kinds[i] as LineKind;
    if (kind === "code") fence = FENCE.exec(trimmed)![0];
    else if (kind === "prose" && before === "table" && trimmed.includes("|"))
      kind = "table";
    else if (kind !== "list" && opensTable(trimmed, next)) kind = "table";
    // An indented line that starts a run is code the model wrote.
    else if (kind === "prose" && indent >= 4 && before === "blank")
      kind = "code";

    asText =
      before === "list" && (kind === "list" || indent > 0)
        ? asText
        : kind === "list" &&
          before === "prose" &&
          listRenumbers(lines, kinds, i);

    // Lines Markdown reads together, or that the model broke itself.
    const together =
      before === "blank" ||
      // A heading's underline.
      (before === "prose" && /^(?:=+|-+)$/.test(trimmed)) ||
      (before === kind && kind !== "prose" && kind !== "other") ||
      (before === "list" && indent > 0) ||
      (before === "code" && indent >= 4) ||
      (underNote && indent > 0) ||
      // Four spaces after a blank line would be code: a list the model
      // indented that far stays as it wrote it.
      (kind === "list" && indent >= 4) ||
      ((before === "prose" || kind === "hidden") &&
        (kind === "prose" || kind === "hidden") &&
        broken());

    // Indented under a list item, or kept close to the text before it: still
    // a line of that item or text.
    const within: boolean =
      fence === null &&
      ((before === "list" && indent > 0) || kind === "hidden");
    const after: LineKind = within ? containerOf(before) : kind;
    underNote = kind === "hidden" || (underNote && indent > 0);

    if (together) {
      put(
        asText && before === "list" && indent === 0 ? lineBreak() : start,
        raw,
      );
      before = after;
      continue;
    }
    // A blank line would hide this line, cut marked-up text in two, make a
    // list that counts wrongly, or space out a table's rows.
    const keepClose =
      kind === "hidden" ||
      asText ||
      (kind === "prose" &&
        before === "prose" &&
        (inMarkup[i - 1] === true || (isRow(raw) && isRow(lines[i - 1]!))));
    put(keepClose ? lineBreak() : "\n\n", indent >= 4 ? raw.trimStart() : raw);
    before = after;
  }
  return out.join("");
}
