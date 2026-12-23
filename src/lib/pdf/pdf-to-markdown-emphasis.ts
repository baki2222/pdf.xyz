/**
 * Bold and italic for PDF to Markdown (audit wave 2, pdf-to-markdown#7).
 *
 * The reader (`./pdf-to-markdown-read`) learns each font's weight and slant
 * from pdf.js's font objects; the converter carries a line's emphasis through
 * line joining, link writing and escaping as private-use MARKS that no PDF
 * text holds (any it did hold are dropped first), and turns them into `**`
 * and `*` only when a block is rendered. Marks always hug non-space
 * characters, so the Markdown never has `** word**`, which renderers do not
 * read as emphasis. `pdf-to-markdown-emphasis.test.ts` reads the result back
 * from real bytes, with a regular-type control that must get no markup.
 */

/** A font's weight and slant, as the converter uses them. */
export interface FontStyle {
  bold: boolean;
  italic: boolean;
}

const OPEN_BOLD = String.fromCharCode(0xe000);
const CLOSE_BOLD = String.fromCharCode(0xe001);
const OPEN_ITALIC = String.fromCharCode(0xe002);
const CLOSE_ITALIC = String.fromCharCode(0xe003);
const MARK_CLASS = `[${OPEN_BOLD}-${CLOSE_ITALIC}]`;
const MARKS = new RegExp(MARK_CLASS, "g");
const SPLIT_MARKS = new RegExp(`(${MARK_CLASS})`);
const IS_MARK = new RegExp(`^${MARK_CLASS}$`);
const LEADING_SPACE = new RegExp(`^(${MARK_CLASS}*)\\s+`);

/** What a font's name and pdf.js flags say about its weight and slant. */
export function fontStyleOf(font: {
  name?: unknown;
  bold?: unknown;
  black?: unknown;
  italic?: unknown;
}): FontStyle {
  // A subset prefix ("ABCDEF+Helvetica-Bold") says nothing about the face.
  const name =
    typeof font.name === "string" ? font.name.replace(/^[A-Z]{6}\+/, "") : "";
  return {
    bold:
      font.bold === true ||
      font.black === true ||
      /bold|black|heavy|semibold|demi/i.test(name),
    italic: font.italic === true || /italic|oblique/i.test(name),
  };
}

/** `text` without any mark. */
export function stripMarks(text: string): string {
  return text.replace(MARKS, "");
}

/** One run wrapped in the marks its style asks for, outside its spaces. */
function markRun(text: string, style: FontStyle | undefined): string {
  const clean = stripMarks(text);
  if (!style || (!style.bold && !style.italic)) return clean;
  const core = clean.trim();
  if (!core) return clean;
  const lead = clean.slice(0, clean.indexOf(core));
  const trail = clean.slice(lead.length + core.length);
  const open =
    (style.bold ? OPEN_BOLD : "") + (style.italic ? OPEN_ITALIC : "");
  const close =
    (style.italic ? CLOSE_ITALIC : "") + (style.bold ? CLOSE_BOLD : "");
  return `${lead}${open}${core}${close}${trail}`;
}

/** A line's runs as one marked string; their texts joined, plus marks. */
export function markRuns(
  runs: readonly { text: string; fontName: string | null }[],
  styles: Readonly<Record<string, FontStyle>>,
): string {
  return runs
    .map((run) =>
      markRun(
        run.text,
        run.fontName === null ? undefined : styles[run.fontName],
      ),
    )
    .join("");
}

/** Whether every visible character of the runs is set in bold. */
export function wholeLineBold(
  runs: readonly { text: string; fontName: string | null }[],
  styles: Readonly<Record<string, FontStyle>>,
): boolean {
  const visible = runs.filter((run) => run.text.trim().length > 0);
  return (
    visible.length > 0 &&
    visible.every(
      (run) => run.fontName !== null && styles[run.fontName]?.bold === true,
    )
  );
}

/**
 * `marked` without its first `plainLength` visible characters (a list
 * marker), keeping any mark opened inside them so the rest stays balanced.
 */
export function dropMarkedPrefix(marked: string, plainLength: number): string {
  let seen = 0;
  let kept = "";
  let i = 0;
  for (; i < marked.length && seen < plainLength; i += 1) {
    const ch = marked[i]!;
    if (IS_MARK.test(ch)) kept += ch;
    else seen += 1;
  }
  // Marks opened and closed inside the prefix cancel out.
  const balanced = kept
    .split(OPEN_BOLD + CLOSE_BOLD)
    .join("")
    .split(OPEN_ITALIC + CLOSE_ITALIC)
    .join("");
  return (balanced + marked.slice(i)).replace(
    LEADING_SPACE,
    (_, marks: string) => marks,
  );
}

const REOPEN_BOLD = new RegExp(`${CLOSE_BOLD}(\\s*)${OPEN_BOLD}`, "g");
const REOPEN_ITALIC = new RegExp(`${CLOSE_ITALIC}(\\s*)${OPEN_ITALIC}`, "g");

/**
 * The marks as Markdown: `**bold**`, `*italic*`; a close then reopen joins,
 * and a mark opened and closed around nothing is dropped (two links side by
 * side in a bold line wrote `****` between them; verify of lane w4).
 */
export function renderMarks(text: string): string {
  return settleMarks(text)
    .split(OPEN_BOLD)
    .join("**")
    .split(CLOSE_BOLD)
    .join("**")
    .split(OPEN_ITALIC)
    .join("*")
    .split(CLOSE_ITALIC)
    .join("*");
}

/** One stretch of text in one style: what HTML and EPUB are written from. */
export interface StyledRun extends FontStyle {
  text: string;
}

/** The marks as styled runs, joined and dropped where Markdown's are. */
export function markedRuns(text: string): StyledRun[] {
  const runs: StyledRun[] = [];
  let bold = 0;
  let italic = 0;
  for (const part of settleMarks(text).split(SPLIT_MARKS)) {
    if (part === OPEN_BOLD) bold += 1;
    else if (part === CLOSE_BOLD) bold -= 1;
    else if (part === OPEN_ITALIC) italic += 1;
    else if (part === CLOSE_ITALIC) italic -= 1;
    else if (part)
      runs.push({ text: part, bold: bold > 0, italic: italic > 0 });
  }
  return runs;
}

/** Marks joined over a space and dropped around nothing. */
function settleMarks(text: string): string {
  let out = text;
  for (let pass = 0; pass < 4; pass += 1) {
    const next = out
      .split(OPEN_BOLD + CLOSE_BOLD)
      .join("")
      .split(OPEN_ITALIC + CLOSE_ITALIC)
      .join("")
      .replace(REOPEN_BOLD, (_, space: string) => space)
      .replace(REOPEN_ITALIC, (_, space: string) => space);
    if (next === out) break;
    out = next;
  }
  return out;
}

/**
 * `marked` without its marks, and where each visible character sits in it
 * (`rawAt[i]` for the i-th; one more entry, `marked.length`, at the end).
 * The linker searches the plain text: a link over a bold word was never
 * found in the marked one (review of lane w4).
 */
export function plainIndex(marked: string): { plain: string; rawAt: number[] } {
  let plain = "";
  const rawAt: number[] = [];
  for (let i = 0; i < marked.length; i += 1) {
    const ch = marked[i]!;
    if (IS_MARK.test(ch)) continue;
    rawAt.push(i);
    plain += ch;
  }
  rawAt.push(marked.length);
  return { plain, rawAt };
}

/** Which marks are open just before `upTo`. */
function openAt(marked: string, upTo: number): FontStyle {
  let bold = 0;
  let italic = 0;
  for (let i = 0; i < upTo; i += 1) {
    const ch = marked[i];
    if (ch === OPEN_BOLD) bold += 1;
    else if (ch === CLOSE_BOLD) bold -= 1;
    else if (ch === OPEN_ITALIC) italic += 1;
    else if (ch === CLOSE_ITALIC) italic -= 1;
  }
  return { bold: bold > 0, italic: italic > 0 };
}

const isOpen = (ch: string) => ch === OPEN_BOLD || ch === OPEN_ITALIC;
const isClose = (ch: string) => ch === CLOSE_BOLD || ch === CLOSE_ITALIC;

const opening = (s: FontStyle) =>
  (s.bold ? OPEN_BOLD : "") + (s.italic ? OPEN_ITALIC : "");
const closing = (s: FontStyle) =>
  (s.italic ? CLOSE_ITALIC : "") + (s.bold ? CLOSE_BOLD : "");

/**
 * Cut `marked` around the visible characters `start`..`end` (plain indices)
 * so each part's marks are balanced: a mark open at the cut is closed before
 * it, BEFORE the spaces in front of it (verify of lane w4: `**read **[`
 * cannot close), and reopened after, outside the spaces that follow, so a
 * link's text and the text around it each read as emphasis on their own.
 * `floor` is where the caller's previous cut ended; no space before it is
 * taken. Returns the raw offsets the cut covers and the marks to write at
 * each side.
 */
export function cutMarked(
  marked: string,
  rawAt: readonly number[],
  start: number,
  end: number,
  floor = 0,
): {
  from: number;
  to: number;
  before: string;
  inside: string;
  after: string;
} {
  let from = rawAt[start]!;
  while (from > 0 && isOpen(marked[from - 1]!)) from -= 1;
  let to = rawAt[end - 1]! + 1;
  while (to < marked.length && isClose(marked[to]!)) to += 1;
  const atStart = openAt(marked, from);
  const atEnd = openAt(marked, to);
  const space = /^\s*/.exec(marked.slice(to))![0];
  const close = closing(atStart);
  const lead = close
    ? /\s*$/.exec(marked.slice(Math.min(floor, from), from))![0]
    : "";
  return {
    from: from - lead.length,
    to: to + space.length,
    before: close + lead,
    inside: opening(atStart) + marked.slice(from, to) + closing(atEnd),
    after: space + opening(atEnd),
  };
}
