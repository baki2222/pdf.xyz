import type { PDFDocument, PDFObject } from "pdf-lib";
import { namedDestinations } from "./document-structure";
import { loadPdf, PdfEngineError, stamp } from "./engine";
import { assemblePages } from "./page-copy";
import { loadPdfLib, type PdfLibModule } from "./pdf-lib";
import { rangeToIndices } from "./ranges";
import { buildSplitParts } from "./split-parts";
import type { NamedBytes, PageRange, SplitPart } from "./types";

/**
 * Split PDF's modes beyond "one file per part": ranges merged into one file,
 * parts packed under a file size, and cuts at the top-level bookmarks.
 *
 * Kept out of `engine.ts` on purpose: the engine module is preloaded by every
 * tool page, and these are only ever called by the split runner, whose chunk
 * loads them. In the engine they cost every tool page ~0.8 KB gz, measured
 * 2026-10-24 with `pnpm weigh:pages` (ocr-pdf 255.8 -> 256.7).
 *
 * Every part is assembled through `assemblePages` in its "subset" state, so
 * it carries what `splitPdf` carries; `page-copy.test.ts` holds both to that,
 * and finds them by scanning `src/lib/pdf` for subset assemblers, not by name.
 * Attached files are the exception: `splitPdfBySize` carries none (its parts
 * are measured against the user's limit), and `page-copy-attachments.test.ts`
 * holds every assembler call in `src` to its stated policy.
 */

/**
 * Split a PDF into several documents, one per part. Only the first piece
 * written takes the attached files: one copy per piece made a 5 MB
 * attachment split into 200 pages about 1 GB (review of audit
 * remove-pages#5, 2026-12-06).
 *
 * MOVED here from `engine.ts` with that change (history kept): the engine
 * is preloaded by every tool page, and the one extra expression cost 39 of
 * them 7 B gz of first-load JS; only the split runner calls this, and its
 * chunk loads this module.
 */
export async function splitPdf(
  bytes: Uint8Array,
  parts: SplitPart[],
): Promise<NamedBytes[]> {
  const lib = await loadPdfLib();
  if (parts.length === 0) {
    throw new PdfEngineError("Nothing to split — add at least one range.");
  }
  const src = await loadPdf(bytes);
  const count = src.getPageCount();
  const results: NamedBytes[] = [];
  for (const part of parts) {
    // De-duplicated, in range and ascending, as the engine's other tools.
    const clean = [
      ...new Set(
        part.indices.filter((i) => Number.isInteger(i) && i >= 0 && i < count),
      ),
    ].sort((a, b) => a - b);
    if (clean.length === 0) continue;
    // Each part is assembled from the same parsed source: the assembler never
    // mutates it, so part 2 cannot inherit part 1's pruning.
    const { out } = await assemblePages(lib, [{ doc: src, indices: clean }], {
      documentState: "subset",
      keepAttachments: results.length === 0,
    });
    stamp(out);
    results.push({ name: part.name, bytes: await out.save() });
  }
  if (results.length === 0) {
    throw new PdfEngineError("No valid pages were selected to split.");
  }
  return results;
}

/**
 * Split PDF's "merge selected ranges into one file": the pages of every
 * range, in the order the ranges were typed, as ONE document. A page named by
 * two ranges appears twice, as typed.
 */
export async function combineRanges(
  bytes: Uint8Array,
  ranges: readonly PageRange[],
): Promise<Uint8Array> {
  const lib = await loadPdfLib();
  const src = await loadPdf(bytes);
  const count = src.getPageCount();
  const indices = ranges
    .flatMap((range) => rangeToIndices(range))
    .filter((i) => Number.isInteger(i) && i >= 0 && i < count);
  if (indices.length === 0) {
    throw new PdfEngineError("No valid pages were selected to split.");
  }
  const { out } = await assemblePages(lib, [{ doc: src, indices }], {
    documentState: "subset",
    keepAttachments: true,
  });
  stamp(out);
  return out.save();
}

/** The outcome of a split by file size. */
export interface SizeSplitResult {
  /** Each part, as saved: these are the bytes that were measured. */
  files: (NamedBytes & { indices: number[] })[];
  /**
   * 0-based pages that are bigger than the target ON THEIR OWN. Each is
   * still written, as a one-page part over the target, and the caller must
   * say so: no split can make one page smaller.
   */
  oversized: number[];
}

/**
 * Split a PDF into consecutive parts of at most `maxBytes` each, packing as
 * many pages into each part as fit. A part's size is not estimated: every
 * candidate part is assembled and SAVED, and the bytes returned are the
 * bytes that were measured, so "each part is at most the target" holds by
 * construction (except for an oversized single page, reported). Fonts and
 * images shared between pages are copied into each part that uses them,
 * which is why a page-count estimate would be wrong.
 *
 * The search grows a part by doubling and then bisects, so a part costs
 * O(log pages) saves, not one per page. Bisection assumes a part does not
 * shrink when a page is added; where it does, a part may hold fewer pages
 * than would fit, never more bytes than the target.
 */
export async function splitPdfBySize(
  bytes: Uint8Array,
  maxBytes: number,
  base: string,
): Promise<SizeSplitResult> {
  if (!Number.isFinite(maxBytes) || maxBytes <= 0) {
    throw new PdfEngineError(
      "Enter a maximum size per file greater than zero.",
    );
  }
  const lib = await loadPdfLib();
  const src = await loadPdf(bytes);
  const count = src.getPageCount();
  const save = async (start: number, end: number) => {
    const { out } = await assemblePages(
      lib,
      [{ doc: src, indices: rangeToIndices({ start, end }) }],
      // No attached files: each candidate part is measured against the
      // user's limit, and an attachment in every part counted once per part
      // and made 3 KB pages read as "bigger than the limit on their own".
      { documentState: "subset" },
    );
    stamp(out);
    return out.save();
  };
  const packed: { range: PageRange; bytes: Uint8Array }[] = [];
  const oversized: number[] = [];
  let start = 0;
  while (start < count) {
    let okEnd = start;
    let okBytes = await save(start, start);
    if (okBytes.byteLength > maxBytes) {
      oversized.push(start);
      packed.push({ range: { start, end: start }, bytes: okBytes });
      start += 1;
      continue;
    }
    let badEnd: number | undefined;
    let gap = 1;
    while (badEnd === undefined && okEnd < count - 1) {
      const probe = Math.min(count - 1, okEnd + gap);
      const candidate = await save(start, probe);
      if (candidate.byteLength <= maxBytes) {
        okEnd = probe;
        okBytes = candidate;
        gap *= 2;
      } else badEnd = probe;
    }
    while (badEnd !== undefined && badEnd - okEnd > 1) {
      const mid = Math.floor((okEnd + badEnd) / 2);
      const candidate = await save(start, mid);
      if (candidate.byteLength <= maxBytes) {
        okEnd = mid;
        okBytes = candidate;
      } else badEnd = mid;
    }
    packed.push({ range: { start, end: okEnd }, bytes: okBytes });
    start = okEnd + 1;
  }
  const names = buildSplitParts(
    base,
    packed.map((p) => p.range),
  );
  return {
    files: packed.map((p, i) => ({
      name: names[i]!.name,
      indices: names[i]!.indices,
      bytes: p.bytes,
    })),
    oversized,
  };
}

/** A top-level bookmark of a document, and the 0-based page it opens. */
export interface TopLevelBookmark {
  title: string;
  pageIndex: number;
}

/**
 * A bookmark at any level the split offers: 1 is top level, 2 a bookmark
 * inside a top-level one, and so on (audit split-pdf#7, 2026-12-06).
 */
export interface OutlineBookmark extends TopLevelBookmark {
  level: number;
}

/**
 * The deepest bookmark level Split PDF's "Bookmark level" offers. A book
 * whose chapters sit under one title bookmark needs level 2; parts holding
 * chapters, level 3.
 */
export const MAX_BOOKMARK_LEVEL = 3;

/** A guard on a hostile outline whose `/Next` chain never ends. */
const MAX_TOP_LEVEL = 100_000;

/**
 * The document's bookmarks down to `maxLevel` that open one of its pages,
 * in outline order (each bookmark, then the ones inside it; not page order:
 * the caller decides what an out-of-order outline means). A bookmark to a
 * URL, a viewer action or nowhere is skipped, since it names no page to cut
 * at, but the bookmarks inside it are still read. Destinations are resolved
 * the way the page assembler resolves them (`namedDestinations`), so a
 * bookmark through a named destination cuts where it opens. A node met twice
 * (a looping `/Next` or `/First`) is read once.
 */
export function outlineBookmarks(
  lib: PdfLibModule,
  src: PDFDocument,
  maxLevel: number = MAX_BOOKMARK_LEVEL,
): OutlineBookmark[] {
  const { PDFDict, PDFName, PDFNumber, PDFRef, PDFString, PDFHexString } = lib;
  const root = src.catalog.lookupMaybe(PDFName.of("Outlines"), PDFDict);
  if (!root) return [];
  const context = src.context;
  const resolve = namedDestinations(lib, src);
  const pages = src.getPages().map((page) => page.ref);
  const pageIndex = new Map(pages.map((ref, i) => [ref, i]));
  const result: OutlineBookmark[] = [];
  const seen = new Set<PDFObject>();
  const follow = (value: PDFObject | undefined) =>
    value === undefined ? undefined : context.lookup(value);
  let budget = MAX_TOP_LEVEL;
  const walk = (first: PDFObject | undefined, level: number) => {
    let current = follow(first);
    while (current instanceof PDFDict && !seen.has(current) && budget-- > 0) {
      seen.add(current);
      const action = current.lookupMaybe(PDFName.of("A"), PDFDict);
      let target: PDFObject | undefined;
      if (current.has(PDFName.of("Dest"))) {
        target = current.get(PDFName.of("Dest"));
      } else if (action?.get(PDFName.of("S")) === PDFName.of("GoTo")) {
        target = action.get(PDFName.of("D"));
      }
      const dest = target === undefined ? undefined : resolve(target);
      const head = dest && dest.size() > 0 ? dest.get(0) : undefined;
      let index: number | undefined;
      if (head instanceof PDFRef) index = pageIndex.get(head);
      else {
        // pdfjs, and so many viewers, also take a 0-based page NUMBER here.
        const n = follow(head);
        if (n instanceof PDFNumber && pages[n.asNumber()]) index = n.asNumber();
      }
      if (index !== undefined) {
        const title = follow(current.get(PDFName.of("Title")));
        result.push({
          title:
            title instanceof PDFString || title instanceof PDFHexString
              ? title.decodeText()
              : "",
          pageIndex: index,
          level,
        });
      }
      if (level < maxLevel) walk(current.get(PDFName.of("First")), level + 1);
      current = follow(current.get(PDFName.of("Next")));
    }
  };
  walk(root.get(PDFName.of("First")), 1);
  return result;
}

/**
 * The document's top-level bookmarks that open one of its pages, in outline
 * order: {@link outlineBookmarks} at level 1, which reads no deeper.
 */
export function topLevelBookmarks(
  lib: PdfLibModule,
  src: PDFDocument,
): TopLevelBookmark[] {
  return outlineBookmarks(lib, src, 1).map(({ title, pageIndex }) => ({
    title,
    pageIndex,
  }));
}

/**
 * Every bookmark of a PDF down to {@link MAX_BOOKMARK_LEVEL} that opens one
 * of its pages, with its level — Split PDF's "By bookmarks" cuts at the
 * pages of the level chosen.
 */
export async function readOutlineBookmarks(
  bytes: Uint8Array,
): Promise<OutlineBookmark[]> {
  const lib = await loadPdfLib();
  return outlineBookmarks(lib, await loadPdf(bytes));
}

/**
 * The top-level bookmarks of a PDF that open one of its pages, in outline
 * order — Split PDF's "By bookmarks" mode cuts at their pages.
 */
export async function readTopLevelBookmarks(
  bytes: Uint8Array,
): Promise<TopLevelBookmark[]> {
  const lib = await loadPdfLib();
  return topLevelBookmarks(lib, await loadPdf(bytes));
}
