/**
 * Links and bookmarks that land on the exact page of a note or heading
 * (audit wave 2 epub-to-pdf#2, 2026-11-29).
 *
 * Chromium prints each chapter on its own, so a link from chapter one to
 * `notes.xhtml#n9` reaches the engine as a link to another document, and
 * until this date the engine could only point it at that chapter's FIRST
 * page; a table-of-contents entry pointing inside a chapter did the same.
 * Books often keep every note in one long file, so a note link opened the
 * start of a notes section that could be dozens of pages long.
 *
 * Chromium already writes a NAMED DESTINATION, at the element's place, for
 * every element a link in the SAME document points at (Blink collects the
 * targets of in-document `#fragment` links when it prints). So before a
 * chapter is printed, the engine adds one hidden in-document link for each
 * `#fragment` another file or the table of contents points at in it
 * ({@link withAnchorLinks}); the chapter's PDF then names a destination for
 * each, and {@link namedDestinations} reads them back, so the joined book
 * can point each cross-file link and bookmark at that page and place. A
 * fragment that names no element gets no destination, and its link keeps
 * the chapter's first page, as before.
 */
import {
  chapterUrl,
  fragmentOf,
  resolveInBook,
  type EpubBook,
} from "./package";
import { atOnce } from "../breathe";
import { MAX_ANCHOR_TARGETS } from "./anchor-limit";

/** At most this many fragments are given a hidden link, book-wide. */
export { MAX_ANCHOR_TARGETS };

/** What stands between the name `href` and its value. */
const EQUALS_QUOTE = /\s*=\s*(["'])/y;
/** How much of a chapter is searched between two offers of a turn. */
export const LINK_WINDOW = 256 * 1024;
/** How many links are read between two offers. */
const LINKS_PER_STEP = 1_000;
/** No name in a ZIP is longer than this, in bytes, so no longer link leads to one. */
const MAX_HREF_CHARS = 65_535;

/**
 * Each `href="…"` value in `html`, and `null` now and then for a caller that
 * takes pauses. One expression for the whole link had no place to stop: a long
 * chapter with no link in it is one search.
 */
function* hrefsIn(html: string): Generator<string | null> {
  const name = /\bhref/gi;
  // Once a kind of quote has no partner left, no later one has either.
  const closable: Record<string, boolean> = { '"': true, "'": true };
  let past = 0;
  for (let from = 0; from < html.length; from += LINK_WINDOW) {
    yield null;
    // With the character before, for `\b`, and what a name begun here needs after.
    const start = Math.max(0, from - 1);
    const part = html.slice(start, from + LINK_WINDOW + "ref".length);
    name.lastIndex = Math.max(from, past) - start;
    while (name.test(part)) {
      EQUALS_QUOTE.lastIndex = start + name.lastIndex;
      const quote = EQUALS_QUOTE.exec(html)?.[1];
      if (quote === undefined || !closable[quote]) continue;
      const value = EQUALS_QUOTE.lastIndex;
      const end = html.indexOf(quote, value);
      if (end < 0) {
        closable[quote] = false;
        continue;
      }
      yield html.slice(value, end);
      past = end + 1;
      name.lastIndex = past - start;
    }
  }
}

const dirOf = (path: string) => path.slice(0, path.lastIndexOf("/") + 1);

/**
 * Which `#fragment`s, in which chapter files, other files of the book or its
 * table of contents point at: chapter path → fragments as written. A link
 * to a fragment in its OWN file is left to Chromium, which already links it
 * inside the chapter.
 */
export function anchorTargets(book: EpubBook): Map<string, Set<string>> {
  return atOnce(anchorTargetSteps(book));
}

/** {@link anchorTargets}, a part of a chapter at a time. */
export function* anchorTargetSteps(
  book: EpubBook,
): Generator<void, Map<string, Set<string>>> {
  const chapterPaths = new Set(book.chapters.map((c) => c.path));
  const out = new Map<string, Set<string>>();
  let count = 0;
  const add = (path: string, fragment: string) => {
    if (count >= MAX_ANCHOR_TARGETS || !chapterPaths.has(path)) return;
    const set = out.get(path) ?? new Set<string>();
    if (set.has(fragment)) return;
    set.add(fragment);
    out.set(path, set);
    count += 1;
  };
  const decoder = new TextDecoder();
  // Each file once: a spine may list one chapter many times over.
  for (const chapterPath of chapterPaths) {
    yield;
    const served = book.serve(chapterUrl(chapterPath));
    if (!served) continue;
    yield;
    // In one go: decoded in parts and joined, a 280 MB chapter took a quarter
    // more memory at its peak (measured in the worker image).
    const html = decoder.decode(served.body);
    let links = 0;
    for (const written of hrefsIn(html)) {
      if (written === null || ++links % LINKS_PER_STEP === 0) yield;
      if (count >= MAX_ANCHOR_TARGETS) break;
      if (written === null || written.length > MAX_HREF_CHARS) continue;
      const href = written.replace(/&amp;/g, "&");
      const fragment = fragmentOf(href);
      if (!fragment || href.startsWith("#")) continue;
      const path = resolveInBook(dirOf(chapterPath), href);
      if (path !== null && path !== chapterPath) add(path, fragment);
    }
  }
  const walk = (entries: EpubBook["toc"]) => {
    for (const entry of entries) {
      const path = book.chapters[entry.chapter]?.path;
      if (path && entry.fragment) add(path, entry.fragment);
      walk(entry.children);
    }
  };
  walk(book.toc);
  return out;
}

const escapeAttribute = (s: string) =>
  s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");

/**
 * The chapter's bytes with one hidden in-document link per fragment, just
 * before its last `</body>` (or at the end when it has none). The links
 * draw nothing and take no space: they exist so Chromium names a
 * destination at each target. Unchanged when `fragments` is empty.
 */
export function withAnchorLinks(
  body: Uint8Array,
  fragments: ReadonlySet<string> | undefined,
): Uint8Array {
  if (!fragments || fragments.size === 0) return body;
  const html = new TextDecoder().decode(body);
  const links = [...fragments]
    .map((f) => `<a href="#${escapeAttribute(f)}"></a>`)
    .join("");
  const block = `<div hidden="hidden" aria-hidden="true">${links}</div>`;
  const at = html.toLowerCase().lastIndexOf("</body>");
  const out =
    at < 0 ? html + block : html.slice(0, at) + block + html.slice(at);
  return new TextEncoder().encode(out);
}

type PdfLib = typeof import("pdf-lib");
type PdfArray = import("pdf-lib").PDFArray;

const safeDecode = (s: string) => {
  try {
    return decodeURIComponent(s);
  } catch {
    return s;
  }
};

/**
 * Looks a `#fragment` up in a chapter's named destinations whichever way
 * either side spells it. Chromium names a destination by the
 * PERCENT-ENCODED fragment (`fn-%E0%A7%A7`), a link's URL arrives encoded
 * the same way, but a contents entry keeps the id as the nav writes it,
 * raw (`fn-` and a Bengali digit). Until the 2026-11-29 review a raw
 * non-ASCII contents entry missed and opened the chapter's first page; so
 * both sides are compared decoded, after an exact match is tried first.
 */
export function destinationLookup(
  named: ReadonlyMap<string, PdfArray>,
): (fragment: string) => PdfArray | undefined {
  const decoded = new Map<string, PdfArray>();
  for (const [name, dest] of named) {
    const key = safeDecode(name);
    if (!decoded.has(key)) decoded.set(key, dest);
  }
  return (fragment) => named.get(fragment) ?? decoded.get(safeDecode(fragment));
}

/**
 * A chapter PDF's named destinations, name → explicit destination array as
 * written (`[page /XYZ left top zoom]`): the catalog's `/Dests` dictionary
 * and the `/Names /Dests` name tree, walked to a bounded depth.
 */
export function namedDestinations(
  lib: PdfLib,
  doc: import("pdf-lib").PDFDocument,
): Map<string, PdfArray> {
  const { PDFName, PDFDict, PDFArray, PDFString, PDFHexString } = lib;
  const out = new Map<string, PdfArray>();
  const destOf = (value: unknown): PdfArray | null => {
    const v = value instanceof lib.PDFRef ? doc.context.lookup(value) : value;
    if (v instanceof PDFArray) return v;
    if (v instanceof PDFDict) {
      const d = v.lookup(PDFName.of("D"));
      return d instanceof PDFArray ? d : null;
    }
    return null;
  };
  const dests = doc.catalog.lookupMaybe(PDFName.of("Dests"), PDFDict);
  if (dests)
    for (const [key, value] of dests.entries()) {
      const dest = destOf(value);
      if (dest) out.set(key.decodeText(), dest);
    }
  const names = doc.catalog
    .lookupMaybe(PDFName.of("Names"), PDFDict)
    ?.lookupMaybe(PDFName.of("Dests"), PDFDict);
  const walk = (node: import("pdf-lib").PDFDict | undefined, depth: number) => {
    if (!node || depth > 32) return;
    const pairs = node.lookupMaybe(PDFName.of("Names"), PDFArray);
    for (let i = 0; pairs && i + 1 < pairs.size(); i += 2) {
      const name = pairs.lookup(i);
      const dest = destOf(pairs.get(i + 1));
      if ((name instanceof PDFString || name instanceof PDFHexString) && dest)
        out.set(name.decodeText(), dest);
    }
    const kids = node.lookupMaybe(PDFName.of("Kids"), PDFArray);
    for (let i = 0; kids && i < kids.size(); i += 1)
      walk(kids.lookupMaybe(i, PDFDict), depth + 1);
  };
  walk(names, 0);
  return out;
}
