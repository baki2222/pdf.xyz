/**
 * EPUB to PDF: open the book within bounds (`./package`, `./zip`), print each
 * chapter in reading order with the HTML renderer's Chromium — scripts off,
 * nothing fetched but the book's own files — and join the chapters into one
 * PDF with bookmarks from the book's table of contents.
 *
 * Reflowable chapters print on the paper and margins chosen
 * (`@/lib/jobs/epub-render-options`, through the HTML renderer's own
 * `planPrint`); a fixed-layout page prints at the viewport it declares, edge
 * to edge, one PDF page each.
 */
import { inTurns } from "../breathe";
import { describeByteCeiling } from "../engine-file-ceilings";
import { rethrowIfAttemptAbort, signalOption } from "../attempt-abort";
import { ReadStoppedError, type ReadStoppedAt } from "../isolate/stopped";
import { CSS_PX_PER_INCH } from "@/lib/jobs/html-render-options";
import {
  DEFAULT_EPUB_RENDER_OPTIONS,
  type EpubRenderOptions,
} from "@/lib/jobs/epub-render-options";
import { planPrint, PRINT_TO_PDF_OPTIONS } from "../html-render/print-params";
import {
  RenderTimeoutError,
  type ChromiumPackageRunner,
  type PackageDocument,
} from "../html-render/engine";
import { RenderMemoryError } from "../html-render/memory-watch";
import { HTML_DOCUMENT_URL } from "../html-render/document-url";
import {
  EPUB_MAX_ENTRIES,
  EPUB_MAX_ENTRY_RATIO,
  EPUB_MAX_SPINE_ITEMS,
  EPUB_MAX_UNPACKED_BYTES,
} from "./native-config";
import {
  chapterUrl,
  entryPathOfUrl,
  openEpubSteps,
  type EpubBook,
  type EpubRefusal,
  type EpubTocEntry,
  fragmentOf,
} from "./package";
import {
  anchorTargetSteps,
  destinationLookup,
  namedDestinations,
  withAnchorLinks,
} from "./anchors";

export { EPUB_TO_PDF_TOOL, EPUB_TOOLS } from "./tools";

export const EPUB_RENDER_ENGINE = "chromium" as const;

export interface EpubRenderDeps {
  chromium?: ChromiumPackageRunner;
  /** Joins the printed chapters (defaults to {@link joinChapters}, here). */
  join?: (
    book: JoinBook,
    parts: Uint8Array[],
    signal?: AbortSignal,
  ) => Promise<JoinedBook>;
  limits?: { maxInputBytes?: number };
}

export interface EpubRenderResultMeta {
  engine: typeof EPUB_RENDER_ENGINE;
  inputBytes: number;
  outputBytes: number;
  chapters: number;
  pages: number;
  bookmarks: number;
  fixedLayoutPages: number;
  /**
   * Items the spine marks `linear="no"` (endnotes, answer keys), printed
   * after the reading order and counted in `chapters` too.
   */
  extraSections: number;
  /** Non-linear items left out because the chapter cap was reached. */
  extraSectionsLeftOut: number;
  /** Obfuscated fonts restored (served restored; Chromium may still refuse one). */
  fontsRestored: number;
  /** Obfuscated fonts that could not be restored, so were not used. */
  fontsLeftOut: number;
}

export type EpubRun =
  | { ok: true; output: Uint8Array; meta: EpubRenderResultMeta }
  | { ok: false; kind: "unsupported"; message: string }
  | { ok: false; kind: "too_large"; limitBytes: number; message: string }
  /** The book itself cannot be converted: final. */
  | { ok: false; kind: "refused"; refusal: EpubRefusal; message: string }
  /** Ran past the time or the memory bound: final, it would again. */
  | { ok: false; kind: "timeout"; message: string }
  | { ok: false; kind: "failed"; message: string };

const MIB = 1024 * 1024;

/** What the joined PDF takes from the book, besides its printed chapters. */
export type JoinBook = Pick<
  EpubBook,
  "title" | "language" | "creator" | "subject" | "toc"
> & {
  /** Each chapter's path in the book, in printing order. */
  chapterPaths: string[];
};

export interface JoinedBook {
  bytes: Uint8Array;
  pages: number;
  bookmarks: number;
}

/** Joining passed a limit, and would again. */
const JOIN_STOPPED: Record<ReadStoppedAt, string> = {
  timeout:
    "This book's pages took too long to join into one PDF, so nothing was converted, and trying again would take just as long. Split it into parts with an e-book editor and convert each one.",
  out_of_memory:
    "Joining this book's pages into one PDF needed more memory than our server gives one file, so nothing was converted, and trying again would need just as much. Split it into parts with an e-book editor and convert each one.",
};

/** The sentence a reader gets for each refusal. The one place it is written. */
export function epubRefusalMessage(refusal: EpubRefusal): string {
  const damaged =
    "The book is damaged; export it again from the program that made it and try again.";
  switch (refusal.kind) {
    case "not_epub":
      return "This file's contents are not an EPUB book (an EPUB is a ZIP archive whose first file names its type), so nothing was converted. Export the book again as EPUB and try again.";
    case "unreadable":
      return `This EPUB's ZIP archive could not be read, so nothing was converted. ${damaged}`;
    case "bomb":
      if (refusal.limit === "entries")
        return `This EPUB holds more than ${EPUB_MAX_ENTRIES.toLocaleString("en-US")} files, the most EPUB to PDF opens, so nothing was converted. Remove the files the book does not use, or split it into parts, and try again.`;
      if (refusal.limit === "unpacked")
        return `This EPUB unpacks to more than ${EPUB_MAX_UNPACKED_BYTES / MIB} MB, the most EPUB to PDF unpacks, so nothing was converted. Shrink its images, or split it into parts, and try again.`;
      return `A file inside this EPUB unpacks to more than ${EPUB_MAX_ENTRY_RATIO} times its packed size, the shape of a ZIP bomb, so nothing was converted. Books saved by e-book software do not do this; export it again and try again.`;
    case "drm":
      return "This book is protected by DRM (its contents are encrypted), so it cannot be converted. Only DRM-free EPUBs can be turned into PDFs.";
    case "no_package":
      return `This EPUB has no readable package file (META-INF/container.xml and the .opf file it names), so nothing was converted. ${damaged}`;
    case "missing_item":
      return `This EPUB's reading order names a file that is not in the book, so nothing was converted. ${damaged}`;
    case "escapes_root":
      return `This EPUB's reading order names a file outside the book, so nothing was converted. ${damaged}`;
    case "no_chapters":
      return "This EPUB's reading order lists no chapters, so there was nothing to convert.";
    case "too_many_chapters":
      return `This book has ${refusal.count.toLocaleString("en-US")} chapter files; EPUB to PDF prints at most ${EPUB_MAX_SPINE_ITEMS} per book, so nothing was converted. Split it into parts with an e-book editor and convert each one.`;
  }
}

/**
 * Joining the chapters leaves their tags behind (`@/lib/pdf/page-copy`), and
 * they take half of Chromium's time and memory: it is not asked for them.
 */
const UNTAGGED = { generateTaggedPDF: false };

/** The print arguments of a fixed-layout page: its viewport, edge to edge. */
export function fixedLayoutPrintParams(viewport: {
  width: number;
  height: number;
}): Record<string, unknown> {
  return {
    ...PRINT_TO_PDF_OPTIONS,
    ...UNTAGGED,
    preferCSSPageSize: false,
    landscape: false,
    paperWidth: viewport.width / CSS_PX_PER_INCH,
    paperHeight: viewport.height / CSS_PX_PER_INCH,
    marginTop: 0,
    marginBottom: 0,
    marginLeft: 0,
    marginRight: 0,
    // One page: what overflows the viewport is cut, as a reader shows it.
    pageRanges: "1",
  };
}

/** What Chromium is asked to print, chapter by chapter, in reading order. */
export function bookDocuments(
  book: EpubBook,
  options: EpubRenderOptions,
): PackageDocument[] {
  const reflow = planPrint({
    pageSize: options.pageSize,
    orientation: "portrait",
    margin: options.margin,
    viewport: "auto",
    onePage: false,
    waitSeconds: 0,
  }).printParams();
  return book.chapters.map((chapter) => ({
    url: chapterUrl(chapter.path),
    viewport: chapter.viewport,
    printParams: chapter.viewport
      ? fixedLayoutPrintParams(chapter.viewport)
      : { ...reflow, ...UNTAGGED },
  }));
}

/**
 * Run EPUB to PDF. Every refusal is decided before Chromium starts, except a
 * time or memory limit and a crash.
 */
export async function runEpubToPdf(
  input: Uint8Array,
  deps: EpubRenderDeps,
  options: EpubRenderOptions = DEFAULT_EPUB_RENDER_OPTIONS,
  signal?: AbortSignal,
): Promise<EpubRun> {
  const limit = deps.limits?.maxInputBytes;
  if (limit !== undefined && input.byteLength > limit)
    return {
      ok: false,
      kind: "too_large",
      limitBytes: limit,
      message: `This EPUB is larger than ${describeByteCeiling(limit)}, the most EPUB to PDF converts per file. Shrink its images, or split it into parts, and try again.`,
    };
  const opened = await inTurns(openEpubSteps(input), signal);
  if (!opened.ok)
    return {
      ok: false,
      kind: "refused",
      refusal: opened.refusal,
      message: epubRefusalMessage(opened.refusal),
    };
  if (!deps.chromium)
    return {
      ok: false,
      kind: "unsupported",
      message:
        "EPUB conversion requires the native Chromium renderer, which is not installed in this environment.",
    };
  const book = opened.book;
  const documents = bookDocuments(book, options);
  // Audit wave 2 epub-to-pdf#2: each chapter gets a hidden in-document link
  // to every #fragment another file or the contents points at in it, so
  // Chromium names a destination there (`./anchors`).
  const targets = await inTurns(anchorTargetSteps(book), signal);
  const serve = (url: string) => {
    const served = book.serve(url);
    const path = served ? entryPathOfUrl(url) : null;
    const fragments = path === null ? undefined : targets.get(path);
    return served && fragments
      ? { ...served, body: withAnchorLinks(served.body, fragments) }
      : served;
  };
  let parts: Uint8Array[];
  try {
    parts = await deps.chromium.renderPackage(
      { documents, serve },
      signalOption(signal),
    );
  } catch (error) {
    rethrowIfAttemptAbort(error);
    if (error instanceof RenderTimeoutError)
      return {
        ok: false,
        kind: "timeout",
        message: `This book took longer than ${Math.round(error.timeoutMs / 1000)} seconds to print, the most one conversion may take, so nothing was converted. Split it into parts with an e-book editor and convert each one.`,
      };
    if (error instanceof RenderMemoryError)
      return {
        ok: false,
        kind: "timeout",
        message:
          "This book needed more memory to print than our server gives one file, so nothing was converted, and trying again would need just as much. Split it into parts with an e-book editor and convert each one.",
      };
    return {
      ok: false,
      kind: "failed",
      message: "Chromium could not render this book.",
    };
  }
  if (parts.length !== documents.length)
    return {
      ok: false,
      kind: "failed",
      message: "Chromium could not render this book.",
    };
  let joined: JoinedBook;
  try {
    const { title, language, creator, subject, toc } = book;
    joined = await (deps.join ?? joinChapters)(
      {
        title,
        language,
        creator,
        subject,
        toc,
        chapterPaths: book.chapters.map((c) => c.path),
      },
      parts,
      signal,
    );
  } catch (error) {
    rethrowIfAttemptAbort(error);
    if (error instanceof ReadStoppedError)
      return { ok: false, kind: "timeout", message: JOIN_STOPPED[error.at] };
    return {
      ok: false,
      kind: "failed",
      message: "Chromium produced no usable PDF output.",
    };
  }
  return {
    ok: true,
    output: joined.bytes,
    meta: {
      engine: EPUB_RENDER_ENGINE,
      inputBytes: input.byteLength,
      outputBytes: joined.bytes.byteLength,
      chapters: book.chapters.length,
      pages: joined.pages,
      bookmarks: joined.bookmarks,
      fixedLayoutPages: book.chapters.filter((c) => c.viewport).length,
      extraSections: book.chapters.filter((c) => !c.linear).length,
      extraSectionsLeftOut: book.extraSectionsLeftOut,
      fontsRestored: book.fontsRestored,
      fontsLeftOut: book.fontsLeftOut.size,
    },
  };
}

/**
 * The chapters' PDFs as one, through the ONE page copier (`@/lib/pdf/page-copy`),
 * then: the book's title, language, author and subject on the document, a bookmark per
 * table-of-contents entry opening its chapter's first page, and every link
 * that pointed at another file of the book (Chromium writes those as links
 * to the synthetic origin) pointed at that chapter's first page instead —
 * or removed, when it names no chapter, so no link in the PDF leads to an
 * address that does not exist.
 */
export async function joinChapters(
  book: JoinBook,
  parts: Uint8Array[],
): Promise<JoinedBook> {
  const lib = await import("pdf-lib");
  const { assemblePages } = await import("@/lib/pdf/page-copy");
  const docs = await Promise.all(
    parts.map((bytes) => lib.PDFDocument.load(bytes)),
  );
  const { out, pages } = await assemblePages(
    lib,
    docs.map((doc) => ({ doc, indices: doc.getPageIndices() })),
    { documentState: "merge" },
  );
  const firstPage: number[] = [];
  let at = 0;
  for (const doc of docs) {
    firstPage.push(at);
    at += doc.getPageCount();
  }
  const pageRef = (chapter: number) =>
    pages[firstPage[chapter] ?? -1]?.ref ?? null;
  // Audit wave 2 epub-to-pdf#2: each chapter's named destinations (the
  // targets `./anchors` gave a hidden link), moved onto the joined pages.
  const named = docs.map((doc) =>
    destinationLookup(namedDestinations(lib, doc)),
  );
  const chapterPages = docs.map((doc) => doc.getPages().map((p) => p.ref));
  const fitChapter = (chapter: number) => {
    const ref = pageRef(chapter);
    return ref ? out.context.obj([ref, lib.PDFName.of("Fit")]) : null;
  };
  const destination = (chapter: number, fragment: string | undefined) => {
    if (fragment) {
      const dest = named[chapter]?.(fragment);
      const index = dest
        ? chapterPages[chapter]!.indexOf(dest.get(0) as never)
        : -1;
      const page = index < 0 ? undefined : pages[firstPage[chapter]! + index];
      if (dest && page)
        return out.context.obj([
          page.ref,
          ...Array.from({ length: dest.size() - 1 }, (_, k) => dest.get(k + 1)),
        ]);
    }
    return fitChapter(chapter);
  };

  if (book.title) out.setTitle(book.title);
  if (book.language) out.setLanguage(book.language);
  // Audit epub-to-pdf#5: the book's author and subject, as the PDF's.
  if (book.creator) out.setAuthor(book.creator);
  if (book.subject) out.setSubject(book.subject);
  out.setProducer("pdf.xyz EPUB to PDF (Chromium)");

  const chapterOfPath = new Map<string, number>();
  book.chapterPaths.forEach((path, i) => {
    if (!chapterOfPath.has(path)) chapterOfPath.set(path, i);
  });
  relinkBookLinks(lib, pages, (url) => {
    const path = entryPathOfUrl(url);
    const chapter = path === null ? undefined : chapterOfPath.get(path);
    return chapter === undefined
      ? null
      : destination(chapter, fragmentOf(url) ?? undefined);
  });
  const bookmarks = writeBookmarks(lib, out, book.toc, (item) =>
    destination(item.chapter, item.fragment),
  );
  return {
    bytes: await out.save(),
    pages: pages.length,
    bookmarks,
  };
}

type PdfLib = typeof import("pdf-lib");
type PdfRef = import("pdf-lib").PDFRef;
type PdfObject = import("pdf-lib").PDFObject;

function relinkBookLinks(
  lib: PdfLib,
  pages: import("pdf-lib").PDFPage[],
  target: (url: string) => PdfObject | null,
): void {
  const { PDFName, PDFDict, PDFArray, PDFString, PDFHexString } = lib;
  for (const page of pages) {
    const annots = page.node.lookupMaybe(PDFName.of("Annots"), PDFArray);
    if (!annots) continue;
    for (let i = annots.size() - 1; i >= 0; i -= 1) {
      const annot = annots.lookupMaybe(i, PDFDict);
      const action = annot?.lookupMaybe(PDFName.of("A"), PDFDict);
      if (!annot || !action) continue;
      if (action.get(PDFName.of("S")) !== PDFName.of("URI")) continue;
      const uri = action.lookup(PDFName.of("URI"));
      const text =
        uri instanceof PDFString || uri instanceof PDFHexString
          ? uri.decodeText()
          : "";
      if (!text.startsWith(HTML_DOCUMENT_URL)) continue;
      const dest = target(text);
      if (dest) {
        annot.delete(PDFName.of("A"));
        annot.set(PDFName.of("Dest"), dest);
      } else annots.remove(i);
    }
  }
}

/** Write the table of contents as the PDF outline; returns entries written. */
function writeBookmarks(
  lib: PdfLib,
  out: import("pdf-lib").PDFDocument,
  toc: EpubTocEntry[],
  destination: (item: EpubTocEntry) => PdfObject | null,
): number {
  const { PDFName, PDFHexString } = lib;
  const ctx = out.context;
  let written = 0;
  const write = (items: EpubTocEntry[], parent: PdfRef): PdfRef[] => {
    const usable = items.filter((item) => destination(item));
    const refs = usable.map(() => ctx.nextRef());
    usable.forEach((item, i) => {
      written += 1;
      const dict = ctx.obj({});
      dict.set(PDFName.of("Title"), PDFHexString.fromText(item.title));
      dict.set(PDFName.of("Parent"), parent);
      if (i > 0) dict.set(PDFName.of("Prev"), refs[i - 1]!);
      if (i < usable.length - 1) dict.set(PDFName.of("Next"), refs[i + 1]!);
      const kids = write(item.children, refs[i]!);
      if (kids.length > 0) {
        dict.set(PDFName.of("First"), kids[0]!);
        dict.set(PDFName.of("Last"), kids[kids.length - 1]!);
        // Closed: a long book's outline opens at its top level.
        dict.set(PDFName.of("Count"), ctx.obj(-kids.length));
      }
      dict.set(PDFName.of("Dest"), destination(item)!);
      ctx.assign(refs[i]!, dict);
    });
    return refs;
  };
  const rootRef = ctx.nextRef();
  const top = write(toc, rootRef);
  if (top.length === 0) return 0;
  ctx.assign(
    rootRef,
    ctx.obj({
      Type: "Outlines",
      First: top[0]!,
      Last: top[top.length - 1]!,
      Count: top.length,
    }),
  );
  out.catalog.set(PDFName.of("Outlines"), rootRef);
  return written;
}
