import { sanitizeSegment } from "./files";
import { SPLIT_TITLE_MAX_CHARS } from "./split-parts";

/**
 * Split PDF's file names beyond the default (audit split-pdf#5, 2026-11-29):
 * a name pattern the user types, in every mode, and By text files named after
 * the text they matched. Read only by the split runner, so it rides that
 * tool's chunk and no other page's.
 *
 * The pattern's placeholders:
 *  - `{name}`  the uploaded file's name without `.pdf`;
 *  - `{n}`     the file's number, padded so a folder sorts in page order;
 *  - `{pages}` the pages it holds (`pages-3-5`, `page-7`, `odd-pages`);
 *  - `{title}` its bookmark title (By bookmarks) or matched text (By text),
 *              or the pages where it has none.
 * Placeholders are read whatever their case (`{Name}` is `{name}`).
 * Anything else in the pattern is kept as typed, less the characters no file
 * system takes. Every name ends in `.pdf`, is at most
 * {@link SPLIT_NAME_MAX_CHARS} characters long before it (cut on whole
 * characters, never through an emoji), and a name already used (as Windows
 * and macOS compare names, ignoring case) gets `-2`, `-3` and so on, so no
 * file in the ZIP overwrites another. A name never starts with a dot (a
 * hidden file on macOS and Linux), and a Windows device name (CON, PRN, AUX,
 * NUL, COM1-9, LPT1-9, which Windows will not create, even before an
 * extension) gets `-file` (review of lane w1, 2026-11-29, finding 6).
 */

/** The longest a split file's name may be, before `.pdf`. */
export const SPLIT_NAME_MAX_CHARS = 120;

/** The placeholders a pattern may use, as the runner lists them. */
export const SPLIT_NAME_TOKENS = ["{name}", "{n}", "{pages}", "{title}"];

/** A part to be named: the pages it holds, and its title if it has one. */
export interface NamablePart {
  indices: readonly number[];
  title?: string;
}

/**
 * Text as part of a file name: control characters and the characters no file
 * system takes removed, white space collapsed, leading and trailing dots and
 * spaces cut.
 */
function fileSafe(text: string): string {
  return text
    .replace(/[\u0000-\u001f\u007f/\\?%*:|"<>]/g, "")
    .replace(/\s+/g, " ")
    .trim()
    .replace(/^[.\s]+/, "")
    .replace(/[.\s]+$/, "");
}

/** Windows' device names, refused as a file name even before an extension. */
const WINDOWS_RESERVED = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?=\.|$)/i;

/** The first `max` characters (code points) of `text`. */
function cutChars(text: string, max: number): string {
  const chars = [...text];
  return chars.length <= max ? text : chars.slice(0, max).join("");
}

/** The pages a part holds, as a file-name segment. */
export function splitSpan(indices: readonly number[]): string {
  if (indices.length === 1) return `page-${indices[0]! + 1}`;
  const step = (by: number) =>
    indices.every((page, i) => i === 0 || page === indices[i - 1]! + by);
  if (indices.length > 1 && step(1))
    return `pages-${indices[0]! + 1}-${indices.at(-1)! + 1}`;
  if (indices.length > 1 && step(2) && indices[0]! < 2)
    return indices[0] === 0 ? "odd-pages" : "even-pages";
  return `${indices.length}-pages`;
}

/**
 * The names of a split's files. An empty pattern keeps the default names
 * (`<name>-<n>-<title or pages>.pdf`, as `buildSplitParts` makes them).
 */
export function splitFileNames(
  base: string,
  parts: readonly NamablePart[],
  pattern: string,
): string[] {
  const safeBase = sanitizeSegment(base);
  const pad = String(parts.length).length;
  const used = new Set<string>();
  return parts.map((part, i) => {
    const seq = String(i + 1).padStart(pad, "0");
    const span = splitSpan(part.indices);
    const title = part.title
      ? cutChars(fileSafe(part.title), SPLIT_TITLE_MAX_CHARS).trim()
      : "";
    const fill = (key: string) =>
      key === "name"
        ? safeBase
        : key === "n"
          ? seq
          : key === "pages"
            ? span
            : title || span;
    let stem = pattern.trim()
      ? fileSafe(
          pattern.replace(/\{(name|n|pages|title)\}/gi, (_, key: string) =>
            fill(key.toLowerCase()),
          ),
        )
      : `${safeBase}-${seq}-${title || span}`;
    if (!stem) stem = `${safeBase}-${seq}`;
    stem = cutChars(
      stem.replace(WINDOWS_RESERVED, "$1-file"),
      SPLIT_NAME_MAX_CHARS,
    ).trim();
    let name = stem;
    for (let k = 2; used.has(name.toLowerCase()); k++) {
      const suffix = `-${k}`;
      name = `${cutChars(stem, SPLIT_NAME_MAX_CHARS - suffix.length)}${suffix}`;
    }
    used.add(name.toLowerCase());
    return `${name}.pdf`;
  });
}

/**
 * By text: the text a page matched, as a title for its file: the match as
 * the page writes it, then the rest of the line it ends on (so "Invoice
 * number" names a file "Invoice number INV-0042 …"), white space collapsed,
 * at most {@link SPLIT_TITLE_MAX_CHARS} long. White space in the phrase
 * matches any white space, as the split itself compares (`./split-text`).
 * `undefined` when the page does not contain the phrase.
 */
export function matchedTextTitle(
  text: string,
  query: string,
  matchCase: boolean,
): string | undefined {
  const words = query.trim().split(/\s+/u).filter(Boolean);
  if (words.length === 0) return undefined;
  const escaped = words.map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
  const found = new RegExp(escaped.join("\\s+"), matchCase ? "u" : "iu").exec(
    text,
  );
  if (!found) return undefined;
  const end = found.index + found[0].length;
  const lineEnd = text.indexOf("\n", end);
  const line = text
    .slice(found.index, lineEnd === -1 ? undefined : lineEnd)
    .replace(/\s+/gu, " ")
    .trim();
  // Whole characters, never half an emoji (a UTF-16 cut could split one).
  const title = cutChars(line, SPLIT_TITLE_MAX_CHARS).trim();
  return title || undefined;
}
