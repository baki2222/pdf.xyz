import type { LeftOutEntry } from "@/lib/pdf/left-out-page";
import { leftOutIntro, leftOutUnnamed } from "./webpage-copy";

/**
 * Webpage to PDF's captured pages, joined into one PDF in the browser
 * (audit webpage-to-pdf#6), with Merge PDF's own engine: the order given,
 * the links and each page's own bookmarks kept, under one bookmark per web
 * page. What is missing is named on a last page. Everything heavy is loaded
 * when the join is asked for.
 */
export interface CapturedPage {
  address: string;
  blob: Blob;
}

/** The longest bookmark a page's title gives. */
const MAX_TITLE = 200;

/**
 * An address as Chromium shows it in place of a missing title: no scheme, no
 * "www.", no last slash, escapes written out. The real form keeps `%2F`; both
 * sides are read the same way here, so that does not matter.
 */
function shown(address: string): string {
  let text = address;
  try {
    text = decodeURIComponent(address);
  } catch {
    // A broken escape: compared as it stands.
  }
  return text.replace(/^https?:\/\/(?:www\.)?/, "").replace(/\/$/, "");
}

/** A page's bookmark: the title it gave itself, or its address. */
export function webpageBookmark(title: string, address: string): string {
  const said = [...title.replace(/[\s\p{Cc}]+/gu, " ").trim()];
  if (said.length === 0 || shown(said.join("")) === shown(address))
    return address;
  return said.length > MAX_TITLE
    ? `${said.slice(0, MAX_TITLE - 1).join("")}\u2026`
    : said.join("");
}

export async function joinWebpagePdfs(
  pages: readonly CapturedPage[],
  leftOut: readonly LeftOutEntry[] = [],
  /** Missing too, and only counted: past what one list reads. */
  unnamed = 0,
): Promise<Uint8Array> {
  const [{ mergePdfs }, { readPdfMetadata }] = await Promise.all([
    import("@/lib/pdf/engine"),
    import("@/lib/pdf/metadata"),
  ]);
  const files: Uint8Array[] = [];
  const bookmarks: string[] = [];
  for (const { address, blob } of pages) {
    const bytes = new Uint8Array(await blob.arrayBuffer());
    files.push(bytes);
    bookmarks.push(
      webpageBookmark((await readPdfMetadata(bytes)).title, address),
    );
  }
  if (leftOut.length > 0) {
    const [{ leftOutPdf, LEFT_OUT_TITLE }, { loadPdfLib }] = await Promise.all([
      import("@/lib/pdf/left-out-page"),
      import("@/lib/pdf/pdf-lib"),
    ]);
    const { PDFDocument } = await loadPdfLib();
    const first = await PDFDocument.load(files[0]!, { updateMetadata: false });
    files.push(
      await leftOutPdf(
        leftOut,
        leftOutIntro(pages.length, pages.length + leftOut.length + unnamed),
        first.getPage(0).getSize(),
        unnamed > 0 ? leftOutUnnamed(unnamed) : "",
      ),
    );
    bookmarks.push(LEFT_OUT_TITLE);
  }
  return mergePdfs(files, { fileBookmarks: bookmarks });
}
