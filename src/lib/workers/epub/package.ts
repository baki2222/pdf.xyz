/**
 * An EPUB, opened: the bounded ZIP (`./zip`), the package document it names,
 * the reading order, the table of contents, and which files may be served to
 * Chromium.
 *
 * The chain is the one every reading system walks, and nothing is guessed
 * from file names:
 *
 *   `mimetype` (first, stored) → `META-INF/container.xml` → the package (OPF)
 *   → its manifest and spine → the EPUB 3 navigation document, or the EPUB 2
 *   NCX the spine names.
 *
 * Every path in the book is resolved by {@link resolveInBook}: percent-
 * decoded, `.` and `..` applied, and REFUSED (null) when `..` would climb
 * above the book's root. A URL Chromium asks for at the synthetic document
 * origin goes through the same function (`entryPathOfUrl`), so nothing
 * outside the ZIP's own tree can be named, and nothing but ZIP entries is
 * ever served.
 */
import { sniffFormat } from "@/lib/intent/sniff";
import { atOnce } from "../breathe";
import { HTML_DOCUMENT_URL } from "../html-render/document-url";
import { EPUB_MAX_SPINE_ITEMS, EPUB_MAX_XML_BYTES } from "./native-config";
import { openBoundedZip, ZipEntryError, type BoundedZip } from "./zip";
import {
  ADOBE_FONT_ALGORITHM,
  deobfuscateFont,
  IDPF_FONT_ALGORITHM,
} from "./font-deobfuscate";
import {
  childElements,
  decodeEntities,
  findAll,
  findFirst,
  findOutermost,
  parseXml,
  textOf,
  textsIn,
  type XmlElement,
} from "./xml";

/**
 * The two font-obfuscation algorithms EPUB defines. They scramble the start
 * of an embedded font so it cannot be lifted out of the book and installed;
 * they protect nothing else, and a book that uses only these is NOT DRM.
 */
export const FONT_OBFUSCATION_ALGORITHMS: readonly string[] = [
  IDPF_FONT_ALGORITHM,
  ADOBE_FONT_ALGORITHM,
];

export type EpubRefusal =
  | { kind: "not_epub" }
  | { kind: "unreadable" }
  | { kind: "bomb"; limit: "entries" | "unpacked" | "ratio" }
  | { kind: "drm" }
  | { kind: "no_package" }
  | { kind: "missing_item" }
  | { kind: "escapes_root" }
  | { kind: "no_chapters" }
  | { kind: "too_many_chapters"; count: number };

/** One chapter file to print, in reading order. */
export interface EpubChapter {
  /** Its path inside the ZIP. */
  path: string;
  /**
   * For a fixed-layout (pre-paginated) page: the viewport its own
   * `<meta name="viewport">` declares, in CSS pixels. Null for a reflowable
   * chapter, and for a fixed-layout page that declares none.
   */
  viewport: { width: number; height: number } | null;
  /**
   * False for an item the spine marks `linear="no"` (endnotes, answer keys,
   * pop-up footnotes): a reader opens it from a link rather than paging into
   * it, so it is printed AFTER the reading order (audit epub-to-pdf#3).
   */
  linear: boolean;
}

/** A table-of-contents entry, already pointed at a chapter. */
export interface EpubTocEntry {
  title: string;
  /** Index into {@link EpubBook.chapters}. */
  chapter: number;
  /**
   * The `#fragment` the entry points at inside its chapter, as written
   * (audit wave 2 epub-to-pdf#2), when it has one of its own; the bookmark
   * then opens the page where that element is printed.
   */
  fragment?: string;
  children: EpubTocEntry[];
}

export interface EpubBook {
  zip: BoundedZip;
  title: string | null;
  language: string | null;
  /** Every dc:creator, joined with ", " (the PDF's Author). */
  creator: string | null;
  /** Every dc:subject joined with ", ", else dc:description (the PDF's Subject). */
  subject: string | null;
  /** The reading order, then the non-linear items, each once. */
  chapters: EpubChapter[];
  toc: EpubTocEntry[];
  /** Where the outline came from. */
  tocSource: "nav" | "ncx" | null;
  /**
   * Non-linear items NOT printed because the chapter cap
   * (`EPUB_MAX_SPINE_ITEMS`) was reached: the reading order always prints.
   */
  extraSectionsLeftOut: number;
  /** Obfuscated fonts restored (`./font-deobfuscate`) and served restored. */
  fontsRestored: number;
  /** Obfuscated fonts that could not be restored: never served. */
  fontsLeftOut: ReadonlySet<string>;
  /** True when the package says the whole book is pre-paginated. */
  fixedLayout: boolean;
  /** An entry's bytes and type for a URL Chromium asked for; null = 404. */
  serve(url: string): { body: Uint8Array; contentType: string } | null;
}

export type OpenEpubResult =
  { ok: true; book: EpubBook } | { ok: false; refusal: EpubRefusal };

/* ------------------------------------------------------------------ *
 *  Paths
 * ------------------------------------------------------------------ */

/**
 * The `#fragment` of a reference, as written (not decoded), or null when it
 * has none or an empty one (audit wave 2 epub-to-pdf#2). A query before it
 * is not part of it.
 */
export function fragmentOf(href: string): string | null {
  const at = href.indexOf("#");
  if (at < 0) return null;
  const fragment = href.slice(at + 1);
  return fragment.length > 0 ? fragment : null;
}

/**
 * `href` resolved against the directory `baseDir` (a ZIP path ending in `/`,
 * or `""` for the root): fragment and query dropped, percent-decoded, `.` and
 * `..` applied. NULL when `..` climbs above the root, when the reference is
 * not a path (it has a scheme: `https:`, `data:`, `file:`), when it cannot be
 * decoded, or when it holds a NUL or a backslash. Never clamped: a reference
 * that escapes is refused, not quietly pointed at the root.
 */
export function resolveInBook(baseDir: string, href: string): string | null {
  const bare = href.replace(/[?#].*$/s, "");
  if (/^[a-z][a-z0-9+.-]*:/i.test(bare)) return null;
  let decoded: string;
  try {
    decoded = decodeURIComponent(bare);
  } catch {
    return null;
  }
  if (decoded.includes("\0") || decoded.includes("\\")) return null;
  const joined = decoded.startsWith("/") ? decoded : baseDir + decoded;
  const out: string[] = [];
  for (const segment of joined.split("/")) {
    if (segment === "" || segment === ".") continue;
    if (segment === "..") {
      if (out.length === 0) return null;
      out.pop();
      continue;
    }
    out.push(segment);
  }
  return out.length === 0 ? null : out.join("/");
}

/** The directory part of a ZIP path, with its trailing slash ("" at root). */
export const dirOf = (path: string) =>
  path.includes("/") ? path.slice(0, path.lastIndexOf("/") + 1) : "";

/**
 * The ZIP path a URL at the synthetic document origin names, or null for any
 * other URL. The origin is the HTML renderer's (`HTML_DOCUMENT_URL`): `.invalid`
 * is reserved, so no real host can ever answer it.
 */
export function entryPathOfUrl(url: string): string | null {
  if (!url.startsWith(HTML_DOCUMENT_URL)) return null;
  let pathname: string;
  try {
    pathname = new URL(url).pathname;
  } catch {
    return null;
  }
  return resolveInBook("", pathname);
}

/** The URL Chromium is sent to for a chapter at ZIP path `path`. */
export function chapterUrl(path: string): string {
  return HTML_DOCUMENT_URL + path.split("/").map(encodeURIComponent).join("/");
}

const TYPE_BY_EXTENSION: Record<string, string> = {
  xhtml: "application/xhtml+xml",
  xht: "application/xhtml+xml",
  html: "text/html",
  htm: "text/html",
  css: "text/css",
  svg: "image/svg+xml",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  png: "image/png",
  gif: "image/gif",
  webp: "image/webp",
  ttf: "font/ttf",
  otf: "font/otf",
  woff: "font/woff",
  woff2: "font/woff2",
};

/* ------------------------------------------------------------------ *
 *  Opening
 * ------------------------------------------------------------------ */

const SNIFF_BYTES = 4096;
const MAX_TOC_ENTRIES = 5_000;
const MAX_TOC_DEPTH = 16;
/** The longest Author or Subject written to the PDF, in characters. */
const METADATA_MAX_CHARS = 1_000;
/** Enough of a `<meta>` or an identifier to know a role, a layout or a UUID by. */
const SHORT_TEXT_CHARS = 100;
/** The most identifiers tried as a font's key: each font tries them again. */
const MAX_KEY_IDENTIFIERS = 1_000;

function readXml(zip: BoundedZip, path: string): XmlElement | null {
  const size = zip.sizeOf(path);
  if (size === null || size > EPUB_MAX_XML_BYTES) return null;
  try {
    const bytes = zip.read(path);
    return bytes ? parseXml(new TextDecoder().decode(bytes)) : null;
  } catch (error) {
    if (error instanceof ZipEntryError) return null;
    throw error;
  }
}

/** `html` with a space in place of each tag. A `<` that no `>` follows stays. */
function withoutTags(html: string): string {
  let out = "";
  let from = 0;
  for (;;) {
    const open = html.indexOf("<", from);
    const close = open < 0 ? -1 : html.indexOf(">", open);
    if (close < 0) return out + html.slice(from);
    out += `${html.slice(from, open)} `;
    from = close + 1;
  }
}

/** The viewport a fixed-layout page's `<meta name="viewport">` declares. */
export function declaredViewport(
  html: string,
): { width: number; height: number } | null {
  const open = /<meta\b/gi;
  for (let m = open.exec(html); m; m = open.exec(html)) {
    const end = html.indexOf(">", open.lastIndex);
    if (end < 0) break;
    const tag = html.slice(m.index, end + 1);
    open.lastIndex = end + 1;
    if (!/\bname\s*=\s*["']viewport["']/i.test(tag)) continue;
    const content = /\bcontent\s*=\s*(?:"([^"]*)"|'([^']*)')/i.exec(tag);
    const value = content?.[1] ?? content?.[2] ?? "";
    const width = /\bwidth\s*=\s*([0-9.]+)/i.exec(value)?.[1];
    const height = /\bheight\s*=\s*([0-9.]+)/i.exec(value)?.[1];
    const w = Number(width);
    const h = Number(height);
    if (w > 0 && h > 0 && w <= 10_000 && h <= 10_000)
      return { width: Math.round(w), height: Math.round(h) };
  }
  return null;
}

/**
 * Open an EPUB, or say why it cannot be converted. Reads the ZIP's directory,
 * `mimetype`, `encryption.xml`, the container, the package, and the nav or
 * NCX — and, for fixed-layout pages, the head of each page for its viewport.
 */
export function openEpub(bytes: Uint8Array): OpenEpubResult {
  return atOnce(openEpubSteps(bytes));
}

/** {@link openEpub}, a chapter at a time: a book may unpack to 300 MB. */
export function* openEpubSteps(
  bytes: Uint8Array,
): Generator<void, OpenEpubResult> {
  // The site's own recogniser, asked WITHOUT the name: the bytes must say
  // EPUB (a ZIP whose first entry is a stored `mimetype` reading
  // application/epub+zip). A .docx renamed .epub stops here.
  if (sniffFormat(bytes.subarray(0, SNIFF_BYTES)) !== "EPUB")
    return { ok: false, refusal: { kind: "not_epub" } };
  const opened = openBoundedZip(bytes);
  if (!opened.ok) {
    const r = opened.refusal;
    return {
      ok: false,
      // EPUB's limits set no per-file cap (`maxEntryBytes`), so `file`
      // cannot arrive; were it ever set, it would read as unreadable rather
      // than borrow the ratio's words.
      refusal:
        r.kind === "bomb" && r.limit !== "file"
          ? { kind: "bomb", limit: r.limit }
          : { kind: "unreadable" },
    };
  }
  const zip = opened.zip;

  // DRM first: an encrypted book's package may itself be readable, but its
  // chapters are not, and printing their ciphertext is not a conversion.
  // Obfuscated fonts, by path, with their algorithm: restored below, once
  // the package's identifiers (their key) are read.
  const obfuscated = new Map<string, string>();
  if (zip.has("META-INF/encryption.xml")) {
    const enc = readXml(zip, "META-INF/encryption.xml");
    if (!enc) return { ok: false, refusal: { kind: "drm" } };
    const entries = findOutermost(enc, "encrypteddata");
    // One entry inside another is no rights file we can read: say so, rather
    // than print a book we may have misread the protection of.
    if (entries.length !== findAll(enc, "encrypteddata").length)
      return { ok: false, refusal: { kind: "drm" } };
    for (const data of entries) {
      const algorithm = findFirst(data, "encryptionmethod")?.attrs.algorithm;
      const uri = findFirst(data, "cipherreference")?.attrs.uri;
      if (!algorithm || !FONT_OBFUSCATION_ALGORITHMS.includes(algorithm))
        return { ok: false, refusal: { kind: "drm" } };
      const path = uri ? resolveInBook("", uri) : null;
      if (path) obfuscated.set(path, algorithm);
    }
  }
  if (zip.names.some((name) => zip.isEncrypted(name)))
    return { ok: false, refusal: { kind: "drm" } };

  const container = readXml(zip, "META-INF/container.xml");
  const rootfiles = container ? findAll(container, "rootfile") : [];
  const rootfile =
    rootfiles.find(
      (r) => r.attrs["media-type"] === "application/oebps-package+xml",
    ) ?? rootfiles[0];
  const opfPath = rootfile?.attrs["full-path"]
    ? resolveInBook("", rootfile.attrs["full-path"])
    : null;
  const opf = opfPath ? readXml(zip, opfPath) : null;
  if (!opfPath || !opf) return { ok: false, refusal: { kind: "no_package" } };
  const opfDir = dirOf(opfPath);

  const metadata = findFirst(opf, "metadata");
  const title = metadata ? findFirst(metadata, "title") : undefined;
  const language = metadata ? findFirst(metadata, "language") : undefined;
  // Deep, as the title is read: an OPF 2 package may wrap its Dublin Core
  // in <dc-metadata>, and a direct-children read gave such a book a Title
  // but no Author (wave 3 review). One inside another of its kind counts too:
  // after a tag nobody closed, every later sibling is.
  const texts = (name: string, max = METADATA_MAX_CHARS) =>
    metadata ? textsIn(metadata, name, max) : [];
  const joined = (values: readonly { text: string }[]) => {
    let out = "";
    for (const { text } of values) {
      if (out.length >= METADATA_MAX_CHARS) break;
      if (text) out += out ? `, ${text}` : text;
    }
    return out.slice(0, METADATA_MAX_CHARS) || null;
  };
  // dc:description is usually ESCAPED HTML (calibre writes it so): the XML
  // reader decodes one level, leaving tags and HTML entities. The tags are
  // dropped, then the entities decoded, so "Tom &amp; Jerry&#8217;s" reads
  // "Tom & Jerry’s" in the PDF's Subject, not the escapes (wave 3 review).
  // The first that says anything, which no inner one is before its outer one.
  const description = metadata
    ? findOutermost(metadata, "description")
        .map((d) =>
          decodeEntities(withoutTags(textOf(d)))
            .replace(/\s+/g, " ")
            .trim(),
        )
        .find(Boolean)
    : undefined;
  // The Author is the book's AUTHORS: a creator whose role (EPUB 2's
  // opf:role, EPUB 3's <meta refines="#id" property="role">) is "aut", or
  // who has none. An illustrator, editor or translator is a creator too,
  // and was written into the Author until the wave 3 review. A book that
  // names only other roles keeps them all rather than no Author at all.
  const creators = texts("creator");
  const metas = texts("meta", SHORT_TEXT_CHARS);
  // What each `#id` is refined to, first one wins; read once for all creators.
  const refinedRoles = new Map<string, string>();
  for (const { el, text } of metas) {
    const id = el.attrs.refines?.trim();
    if (id && el.attrs.property === "role" && !refinedRoles.has(id))
      refinedRoles.set(id, text.toLowerCase());
  }
  const roleOf = (el: XmlElement): string | null => {
    const own = el.attrs.role?.trim().toLowerCase();
    if (own) return own;
    const id = el.attrs.id;
    return (id && refinedRoles.get(`#${id}`)) || null;
  };
  const authors = creators.filter(({ el }) => {
    const role = roleOf(el);
    return role === null || role === "aut";
  });
  const creator = joined(authors.length > 0 ? authors : creators);
  const subject =
    joined(texts("subject")) ??
    (description?.slice(0, METADATA_MAX_CHARS) || null);

  // The fonts' key: the identifier the package names as unique, and all.
  // Deep, like the creator: a <dc-metadata> wrapper left the font keyless
  // (verify review of wave 3).
  const identifiers = texts("identifier", SHORT_TEXT_CHARS);
  // On the <package> element: until 2026-12-23 it was looked for on the
  // document round it, so a book that named its second identifier lost its fonts.
  const uniqueId = findFirst(opf, "package")?.attrs["unique-identifier"];
  const uniqueEl = identifiers.find(({ el }) => el.attrs.id === uniqueId)?.el;
  const ids = {
    unique: uniqueEl ? textOf(uniqueEl) : null,
    all: identifiers.slice(0, MAX_KEY_IDENTIFIERS).map(({ text }) => text),
  };
  const restoredFonts = new Map<string, Uint8Array>();
  const fontsLeftOut = new Set<string>();
  for (const [path, algorithm] of obfuscated) {
    yield;
    let bytes: Uint8Array | null = null;
    try {
      bytes = zip.read(path);
    } catch (error) {
      if (!(error instanceof ZipEntryError)) throw error;
    }
    const restored = bytes ? deobfuscateFont(algorithm, bytes, ids) : null;
    if (restored) restoredFonts.set(path, restored);
    else fontsLeftOut.add(path);
  }
  const fixedLayout = metas.some(
    ({ el, text }) =>
      el.attrs.property === "rendition:layout" && text === "pre-paginated",
  );

  interface Item {
    path: string | null;
    type: string;
    properties: string[];
  }
  const items = new Map<string, Item>();
  const typeByPath = new Map<string, string>();
  const manifest = findFirst(opf, "manifest");
  for (const item of manifest ? childElements(manifest, "item") : []) {
    const id = item.attrs.id;
    const href = item.attrs.href;
    if (!id || href === undefined) continue;
    const path = resolveInBook(opfDir, href);
    const type = item.attrs["media-type"] ?? "";
    items.set(id, {
      path,
      type,
      properties: (item.attrs.properties ?? "").split(/\s+/).filter(Boolean),
    });
    if (path && type) typeByPath.set(path, type);
  }

  const spine = findFirst(opf, "spine");
  const chapters: EpubChapter[] = [];
  // Non-linear items (endnotes, answer keys) go AFTER the reading order, in
  // spine order: until 2026-11-22 they were skipped, and links to them
  // removed, while the page said "the whole book" (audit epub-to-pdf#3).
  const extra: EpubChapter[] = [];
  // Each file is read once, however many times the spine lists it.
  const readable = new Set<string>();
  const viewports = new Map<string, EpubChapter["viewport"]>();
  const viewportAt = (path: string) => {
    if (!viewports.has(path)) viewports.set(path, viewportOf(zip, path));
    return viewports.get(path)!;
  };
  for (const ref of spine ? childElements(spine, "itemref") : []) {
    yield;
    const linear = (ref.attrs.linear ?? "yes").trim().toLowerCase() !== "no";
    const item = ref.attrs.idref ? items.get(ref.attrs.idref) : undefined;
    if (!item) return { ok: false, refusal: { kind: "missing_item" } };
    if (item.path === null)
      return { ok: false, refusal: { kind: "escapes_root" } };
    if (!zip.has(item.path))
      return { ok: false, refusal: { kind: "missing_item" } };
    // Inflated once here, within its declared size, so a chapter whose
    // directory entry lies is refused now rather than printed as a 404.
    try {
      if (!readable.has(item.path)) zip.read(item.path);
      readable.add(item.path);
    } catch (error) {
      if (error instanceof ZipEntryError)
        return { ok: false, refusal: { kind: "unreadable" } };
      throw error;
    }
    const props = (ref.attrs.properties ?? "").split(/\s+/);
    const fixed = props.includes("rendition:layout-pre-paginated")
      ? true
      : props.includes("rendition:layout-reflowable")
        ? false
        : fixedLayout;
    (linear ? chapters : extra).push({
      path: item.path,
      viewport: fixed ? viewportAt(item.path) : null,
      linear,
    });
  }
  // The chapter cap is the READING ORDER's: a book that converted before
  // the extras were printed still converts. Until the wave 3 review the
  // extras were counted too, so 3 chapters and 298 one-line notes were
  // refused as "301 chapter files".
  if (chapters.length === 0)
    return { ok: false, refusal: { kind: "no_chapters" } };
  if (chapters.length > EPUB_MAX_SPINE_ITEMS)
    return {
      ok: false,
      refusal: { kind: "too_many_chapters", count: chapters.length },
    };
  // Each item once: one the spine also lists as linear prints in place.
  // Extras are printed while the total stays within the cap; the rest are
  // left out and COUNTED, for the note beside the download.
  const printed = new Set(chapters.map((c) => c.path));
  let extraSectionsLeftOut = 0;
  for (const item of extra) {
    if (printed.has(item.path)) continue;
    printed.add(item.path);
    if (chapters.length >= EPUB_MAX_SPINE_ITEMS) extraSectionsLeftOut += 1;
    else chapters.push(item);
  }

  // The outline: EPUB 3's nav document, else the EPUB 2 NCX.
  const chapterIndex = new Map<string, number>();
  chapters.forEach((c, i) => {
    if (!chapterIndex.has(c.path)) chapterIndex.set(c.path, i);
  });
  let toc: EpubTocEntry[] = [];
  let tocSource: EpubBook["tocSource"] = null;
  const navItem = [...items.values()].find((i) => i.properties.includes("nav"));
  if (navItem?.path) {
    const nav = readXml(zip, navItem.path);
    if (nav) {
      toc = navToc(nav, dirOf(navItem.path), chapterIndex);
      if (toc.length > 0) tocSource = "nav";
    }
  }
  if (toc.length === 0) {
    const tocId = spine?.attrs.toc;
    const ncxItem =
      (tocId ? items.get(tocId) : undefined) ??
      [...items.values()].find((i) => i.type === "application/x-dtbncx+xml");
    const ncx = ncxItem?.path ? readXml(zip, ncxItem.path) : null;
    if (ncx && ncxItem?.path) {
      toc = ncxToc(ncx, dirOf(ncxItem.path), chapterIndex);
      if (toc.length > 0) tocSource = "ncx";
    }
  }

  const book: EpubBook = {
    zip,
    title: title ? textOf(title) || null : null,
    language: language ? textOf(language) || null : null,
    creator,
    subject,
    chapters,
    toc,
    tocSource,
    extraSectionsLeftOut,
    fontsRestored: restoredFonts.size,
    fontsLeftOut,
    fixedLayout,
    serve(url) {
      const path = entryPathOfUrl(url);
      if (path === null || fontsLeftOut.has(path)) return null;
      let body: Uint8Array | null;
      try {
        body = restoredFonts.get(path) ?? zip.read(path);
      } catch (error) {
        if (error instanceof ZipEntryError) return null;
        throw error;
      }
      if (!body) return null;
      const ext = path.slice(path.lastIndexOf(".") + 1).toLowerCase();
      const contentType =
        typeByPath.get(path) ??
        TYPE_BY_EXTENSION[ext] ??
        "application/octet-stream";
      return { body, contentType };
    },
  };
  return { ok: true, book };
}

function viewportOf(
  zip: BoundedZip,
  path: string,
): { width: number; height: number } | null {
  const size = zip.sizeOf(path);
  if (size === null || size > EPUB_MAX_XML_BYTES) return null;
  try {
    const bytes = zip.read(path);
    if (!bytes) return null;
    // The viewport lives in <head>: the first 64 KB is plenty.
    return declaredViewport(
      new TextDecoder().decode(bytes.subarray(0, 64 * 1024)),
    );
  } catch {
    return null;
  }
}

/* ------------------------------------------------------------------ *
 *  Table of contents
 * ------------------------------------------------------------------ */

interface RawEntry {
  title: string;
  href: string | null;
  children: RawEntry[];
}

/**
 * Point raw entries at chapters (non-linear items included: they are
 * printed after the reading order). An entry whose target is not a chapter
 * (a file outside the book, no target at all) is kept
 * only as the heading of entries that are, and then opens the first of them.
 */
function pointAtChapters(
  raw: RawEntry[],
  baseDir: string,
  chapterIndex: Map<string, number>,
  budget: { left: number },
): EpubTocEntry[] {
  const out: EpubTocEntry[] = [];
  for (const entry of raw) {
    if (budget.left <= 0) break;
    budget.left -= 1;
    const children = pointAtChapters(
      entry.children,
      baseDir,
      chapterIndex,
      budget,
    );
    const path = entry.href ? resolveInBook(baseDir, entry.href) : null;
    const own = path === null ? undefined : chapterIndex.get(path);
    const chapter = own ?? children[0]?.chapter;
    if (chapter === undefined) continue;
    const fragment =
      own !== undefined && entry.href ? fragmentOf(entry.href) : null;
    out.push({
      title: entry.title || "Untitled",
      chapter,
      ...(fragment ? { fragment } : {}),
      children,
    });
  }
  return out;
}

function navToc(
  doc: XmlElement,
  baseDir: string,
  chapterIndex: Map<string, number>,
): EpubTocEntry[] {
  const navs = findAll(doc, "nav");
  const nav =
    navs.find((n) =>
      (n.attrs["epub:type"] ?? n.attrs.type ?? "").split(/\s+/).includes("toc"),
    ) ?? navs[0];
  const list = nav ? findFirst(nav, "ol") : undefined;
  if (!list) return [];
  const readList = (ol: XmlElement, depth: number): RawEntry[] =>
    childElements(ol, "li").map((li) => {
      const label = childElements(li, "a")[0] ?? childElements(li, "span")[0];
      const sub = childElements(li, "ol")[0];
      return {
        title: label ? textOf(label) : "",
        href: label?.name === "a" ? (label.attrs.href ?? null) : null,
        children: sub && depth < MAX_TOC_DEPTH ? readList(sub, depth + 1) : [],
      };
    });
  return pointAtChapters(readList(list, 0), baseDir, chapterIndex, {
    left: MAX_TOC_ENTRIES,
  });
}

function ncxToc(
  doc: XmlElement,
  baseDir: string,
  chapterIndex: Map<string, number>,
): EpubTocEntry[] {
  const navMap = findFirst(doc, "navmap");
  if (!navMap) return [];
  const readPoints = (parent: XmlElement, depth: number): RawEntry[] =>
    childElements(parent, "navpoint").map((point) => {
      const label = childElements(point, "navlabel")[0];
      const text = label ? childElements(label, "text")[0] : undefined;
      return {
        title: text ? textOf(text) : label ? textOf(label) : "",
        href: childElements(point, "content")[0]?.attrs.src ?? null,
        children: depth < MAX_TOC_DEPTH ? readPoints(point, depth + 1) : [],
      };
    });
  return pointAtChapters(readPoints(navMap, 0), baseDir, chapterIndex, {
    left: MAX_TOC_ENTRIES,
  });
}
