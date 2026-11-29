/**
 * The book, the reader and the verdict that show a note link and a
 * table-of-contents entry land on the EXACT page of their target (audit
 * wave 2 epub-to-pdf#2), shared by the real-Chromium test
 * (`anchors.chromium.test.ts`) and the daemon's start-up proof
 * ({@link provesEpubAnchorLinks}, heartbeat `epubAnchorLinks`).
 *
 * The book puts its targets deep in long chapters, so "the chapter's first
 * page" and "the target's page" are different pages: chapter one links to
 * `notes.xhtml#n9`, which sits after many filler lines; the contents points
 * at `deep.xhtml#deep`, a heading after many filler lines. Read at the
 * point of consumption: the PDF's text (pdf.js, `./proof`) says where each
 * target is printed, and the link annotation's and the bookmark's
 * destination say where they open.
 */
import JSZip from "jszip";
import { pageOfMark, readEpubPdf, type EpubPdfReading } from "./proof";
import type { EpubRenderDeps } from "./engine";
import { proveThroughExecutorOrder } from "../capability-chain";
import { createProcessorRegistry } from "../processor";

export const EPUB_ANCHOR_MARKS = {
  opening: "Cobaltwick opening chapter",
  link: "Footnote nine link",
  notesStart: "Notes start Thistlemoor",
  note: "Note nine anchor Brindlecress",
  deepStart: "Deep chapter Saffronvale",
  heading: "Deep heading Wrenmarsh",
  tocEntry: "The deep heading",
} as const;

/** Filler lines before each target: enough to push it past its first page. */
export const EPUB_ANCHOR_FILLER_LINES = 90;

const filler = (label: string) =>
  Array.from(
    { length: EPUB_ANCHOR_FILLER_LINES },
    (_, k) => `<p>${label} filler line ${k + 1}.</p>`,
  ).join("");

const xhtml = (title: string, body: string) =>
  `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE html>
<html xmlns="http://www.w3.org/1999/xhtml" lang="en"><head><meta charset="utf-8"/><title>${title}</title></head><body>${body}</body></html>`;

/** The anchors book: three linear chapters and a nav document. */
export async function epubAnchorBook(): Promise<Uint8Array> {
  const m = EPUB_ANCHOR_MARKS;
  const zip = new JSZip();
  zip.file("mimetype", "application/epub+zip", { compression: "STORE" });
  zip.file(
    "META-INF/container.xml",
    `<?xml version="1.0" encoding="UTF-8"?><container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container"><rootfiles><rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/></rootfiles></container>`,
  );
  zip.file(
    "OEBPS/content.opf",
    `<?xml version="1.0" encoding="UTF-8"?>
<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="uid"><metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:identifier id="uid">urn:uuid:5b6c2a1e-6a0f-4f7e-9d2b-3c4d5e6f7a8b</dc:identifier><dc:title>Anchor proof</dc:title><dc:language>en</dc:language><meta property="dcterms:modified">2026-11-29T00:00:00Z</meta></metadata><manifest><item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/><item id="one" href="one.xhtml" media-type="application/xhtml+xml"/><item id="deep" href="deep.xhtml" media-type="application/xhtml+xml"/><item id="notes" href="notes.xhtml" media-type="application/xhtml+xml"/></manifest><spine><itemref idref="one"/><itemref idref="deep"/><itemref idref="notes"/></spine></package>`,
  );
  zip.file(
    "OEBPS/nav.xhtml",
    xhtml(
      "Contents",
      `<nav xmlns:epub="http://www.idpf.org/2007/ops" epub:type="toc"><ol><li><a href="one.xhtml">Opening</a></li><li><a href="deep.xhtml#deep">${m.tocEntry}</a></li><li><a href="notes.xhtml">Notes</a></li></ol></nav>`,
    ),
  );
  zip.file(
    "OEBPS/one.xhtml",
    xhtml(
      "One",
      `<h1>${m.opening}</h1><p><a href="notes.xhtml#n9">${m.link}</a></p>`,
    ),
  );
  zip.file(
    "OEBPS/deep.xhtml",
    xhtml(
      "Deep",
      `<h1>${m.deepStart}</h1>${filler("Deep")}<h2 id="deep">${m.heading}</h2><p>After the heading.</p>`,
    ),
  );
  zip.file(
    "OEBPS/notes.xhtml",
    xhtml(
      "Notes",
      `<h1>${m.notesStart}</h1>${filler("Notes")}<p id="n9">${m.note}</p><p>After the note.</p>`,
    ),
  );
  return zip.generateAsync({ type: "uint8array", compression: "DEFLATE" });
}

/** Every page-to-page link annotation: the page it is on and the page it opens. */
export async function pdfPageLinks(
  pdf: Uint8Array,
): Promise<{ from: number; to: number }[]> {
  const lib = await import("pdf-lib");
  const { PDFName, PDFDict, PDFArray, PDFRef } = lib;
  const doc = await lib.PDFDocument.load(pdf);
  const pages = doc.getPages();
  const out: { from: number; to: number }[] = [];
  pages.forEach((page, from) => {
    const annots = page.node.lookupMaybe(PDFName.of("Annots"), PDFArray);
    for (let i = 0; i < (annots?.size() ?? 0); i += 1) {
      const dest = annots!
        .lookupMaybe(i, PDFDict)
        ?.lookupMaybe(PDFName.of("Dest"), PDFArray);
      const target = dest?.get(0);
      if (target instanceof PDFRef)
        out.push({ from, to: pages.findIndex((p) => p.ref === target) });
    }
  });
  return out;
}

/**
 * What is wrong with the anchors book's PDF, or [] when nothing is:
 *  - health: every mark is printed, and each target is NOT on its chapter's
 *    first page (else the check could not tell the two apart);
 *  - the link on the opening page opens the note's page;
 *  - the "deep heading" bookmark opens the heading's page.
 */
export function epubAnchorVerdict(
  reading: EpubPdfReading,
  links: readonly { from: number; to: number }[],
): string[] {
  const m = EPUB_ANCHOR_MARKS;
  const at = (mark: string) => pageOfMark(reading, mark);
  const problems: string[] = [];
  for (const mark of Object.values(m)) {
    if (mark === m.tocEntry) continue;
    if (at(mark) < 0) problems.push(`"${mark}" is not printed`);
  }
  if (problems.length > 0) return problems;
  if (at(m.note) === at(m.notesStart))
    problems.push("health: the note is on its chapter's first page");
  if (at(m.heading) === at(m.deepStart))
    problems.push("health: the heading is on its chapter's first page");
  const fromOpening = links.filter((l) => l.from === at(m.link));
  if (!fromOpening.some((l) => l.to === at(m.note)))
    problems.push(
      `the note link opens page ${fromOpening.map((l) => l.to + 1).join(", ") || "none"}, not the note's page ${at(m.note) + 1}`,
    );
  const flat = (nodes: EpubPdfReading["outline"]): EpubPdfReading["outline"] =>
    nodes.flatMap((n) => [n, ...flat(n.children)]);
  const bookmark = flat(reading.outline).find((n) => n.title === m.tocEntry);
  if (!bookmark || bookmark.page !== at(m.heading))
    problems.push(
      `the "${m.tocEntry}" bookmark opens page ${bookmark?.page === null || bookmark === undefined ? "none" : bookmark.page + 1}, not the heading's page ${at(m.heading) + 1}`,
    );
  return problems;
}

/**
 * Does THIS worker image's EPUB to PDF point a cross-file note link and a
 * table-of-contents entry at the exact page of their target (heartbeat
 * `epubAnchorLinks`)? The anchors book as a real job, in the executor's
 * order (soundness gate, the daemon's registry, artifact-manifest gate), on
 * the image's own Chromium, read back with pdf.js; true only when
 * {@link epubAnchorVerdict} finds nothing. No Chromium, any refusal or
 * throw: `false`. An image built before this key publishes nothing, and
 * the reader parses the absence as `false`.
 */
export async function provesEpubAnchorLinks(
  deps: EpubRenderDeps,
): Promise<boolean> {
  try {
    if (!deps.chromium) return false;
    const artifact = await proveThroughExecutorOrder({
      tool: "epub-to-pdf",
      input: {
        bytes: await epubAnchorBook(),
        filename: "anchors.epub",
        contentType: "application/epub+zip",
      },
      registry: createProcessorRegistry({ epubRender: deps }),
    });
    if (!artifact) return false;
    const verdict = epubAnchorVerdict(
      await readEpubPdf(artifact.bytes),
      await pdfPageLinks(artifact.bytes),
    );
    return verdict.length === 0;
  } catch {
    return false;
  }
}
