/**
 * What an Office to PDF output carries besides its pages: bookmarks, links
 * and tags (audit wave 2 word-to-pdf#7 and powerpoint-to-pdf#5).
 *
 * Read through a real parse of the PDF's object graph, never a byte search:
 * LibreOffice may put any of them inside a compressed object stream. The
 * in-image proof (`pnpm worker:office-input-proof`) and the production proof
 * (`pnpm worker:prove-tools`) ask the same question of the same reader.
 */
import {
  PDFArray,
  PDFDict,
  PDFDocument,
  PDFHexString,
  PDFName,
  PDFRef,
  PDFString,
  type PDFObject,
} from "pdf-lib";
import { inspectPdfAMarkers } from "../pdf-archive/pdfa-markers";

export interface PdfBookmark {
  title: string;
  /** 1 for a top-level bookmark, 2 for one nested under it, and so on. */
  depth: number;
  /** 0-based page it opens, or null when it names none this reader finds. */
  page: number | null;
}

export interface PdfStructure {
  pages: number;
  bookmarks: PdfBookmark[];
  /** Web addresses of the clickable links, in page order. */
  webLinks: string[];
  /** 0-based target pages of the links that go to another page. */
  pageLinks: number[];
  /** A structure tree with content, in a file marked as tagged. */
  tagged: boolean;
  /** The structure types used: `H1`, `P`, `Link`, … */
  tags: string[];
}

/** More nodes than any proof file has; a bound against a looped tree. */
const MAX_NODES = 5_000;

const nameOf = (value: PDFObject | undefined): string | null =>
  value instanceof PDFName ? value.decodeText() : null;
const textOf = (value: PDFObject | undefined): string | null =>
  value instanceof PDFString || value instanceof PDFHexString
    ? value.decodeText()
    : null;

/** Read the bookmarks, links and tags of `bytes`. Throws on an unreadable PDF. */
export async function readPdfStructure(
  bytes: Uint8Array,
): Promise<PdfStructure> {
  const doc = await PDFDocument.load(bytes, { updateMetadata: false });
  const pages = doc.getPages();
  const get = (dict: PDFDict, key: string) => dict.lookup(PDFName.of(key));

  // A destination is an array whose first element is the page, or an action
  // or named-destination dictionary around one.
  const pageOf = (value: PDFObject | undefined): number | null => {
    if (value instanceof PDFDict) return pageOf(get(value, "D"));
    if (!(value instanceof PDFArray)) return null;
    const target = value.get(0);
    if (!(target instanceof PDFRef)) return null;
    const at = pages.findIndex((page) => page.ref === target);
    return at < 0 ? null : at;
  };

  const bookmarks: PdfBookmark[] = [];
  const walk = (parent: PDFDict, depth: number) => {
    let item = get(parent, "First");
    while (item instanceof PDFDict && bookmarks.length < MAX_NODES) {
      bookmarks.push({
        title: textOf(get(item, "Title")) ?? "",
        depth,
        page: pageOf(get(item, "Dest") ?? get(item, "A")),
      });
      if (depth < 50) walk(item, depth + 1);
      item = get(item, "Next");
    }
  };
  const outlines = get(doc.catalog, "Outlines");
  if (outlines instanceof PDFDict) walk(outlines, 1);

  const webLinks: string[] = [];
  const pageLinks: number[] = [];
  for (const page of pages) {
    const annots = page.node.Annots();
    for (let i = 0; i < (annots?.size() ?? 0); i += 1) {
      const annot = annots!.lookup(i);
      if (!(annot instanceof PDFDict)) continue;
      if (nameOf(get(annot, "Subtype")) !== "Link") continue;
      const action = get(annot, "A");
      const uri = action instanceof PDFDict ? textOf(get(action, "URI")) : null;
      const target = pageOf(get(annot, "Dest") ?? action);
      if (uri !== null) webLinks.push(uri);
      else if (target !== null) pageLinks.push(target);
    }
  }

  const tags = new Set<string>();
  const markInfo = get(doc.catalog, "MarkInfo");
  const marked =
    markInfo instanceof PDFDict && String(get(markInfo, "Marked")) === "true";
  const queue: PDFObject[] = [];
  const root = get(doc.catalog, "StructTreeRoot");
  if (root) queue.push(root);
  for (let n = 0; queue.length > 0 && n < MAX_NODES; n += 1) {
    const node = queue.pop()!;
    if (node instanceof PDFArray) {
      for (let i = 0; i < node.size(); i += 1) {
        const child = node.lookup(i);
        if (child) queue.push(child);
      }
    } else if (node instanceof PDFDict) {
      const type = nameOf(get(node, "S"));
      if (type) tags.add(type);
      const kids = get(node, "K");
      if (kids) queue.push(kids);
    }
  }
  return {
    pages: pages.length,
    bookmarks,
    webLinks,
    pageLinks,
    tagged: marked && tags.size > 0,
    tags: [...tags].sort(),
  };
}

export interface ExpectedStructure {
  bookmarks: readonly { readonly title: string; readonly depth: number }[];
  webLinks: readonly string[];
  /** 0-based target pages of the links inside the document. */
  pageLinks: readonly number[];
  /** Structure types the file must use; null when it must carry no tags. */
  tags: readonly string[] | null;
  /** The file must, or must not, declare PDF/A-2b. */
  pdfa: boolean;
}

/**
 * Does `bytes` carry exactly `expected`? Both directions: a plain export
 * that came back tagged, or declaring PDF/A, fails too, because then the
 * page's list of PDF types would be offering what every file already has.
 */
export async function pdfStructureVerdict(
  bytes: Uint8Array,
  expected: ExpectedStructure,
): Promise<{ ok: boolean; detail: string }> {
  const got = await readPdfStructure(bytes);
  const problems: string[] = [];
  const same = (what: string, a: unknown, b: unknown) => {
    if (JSON.stringify(a) !== JSON.stringify(b))
      problems.push(`${what} ${JSON.stringify(a)}, want ${JSON.stringify(b)}`);
  };
  same(
    "bookmarks",
    got.bookmarks.map((b) => [b.depth, b.title]),
    expected.bookmarks.map((b) => [b.depth, b.title]),
  );
  if (got.bookmarks.some((b) => b.page === null))
    problems.push("a bookmark opens no page");
  same("web links", got.webLinks, expected.webLinks);
  same("links to a page", got.pageLinks, expected.pageLinks);
  if (got.tagged !== (expected.tags !== null))
    problems.push(got.tagged ? "tagged, and should not be" : "not tagged");
  const missing = (expected.tags ?? []).filter((t) => !got.tags.includes(t));
  if (missing.length > 0) problems.push(`no ${missing.join(", ")} tag`);
  const pdfa = (await inspectPdfAMarkers(bytes)).ok;
  if (pdfa !== expected.pdfa)
    problems.push(
      pdfa ? "declares PDF/A-2b, and should not" : "does not declare PDF/A-2b",
    );
  return {
    ok: problems.length === 0,
    detail:
      problems.join("; ") ||
      `${got.pages} page(s), ${got.bookmarks.length} bookmarks, ${got.webLinks.length} web and ${got.pageLinks.length} page links, ${got.tagged ? `tagged (${got.tags.join(", ")})` : "no tags"}${pdfa ? ", declares PDF/A-2b" : ""}`,
  };
}
