import { pdfjsLoadError } from "./engine-errors";
import { normalizeAngle } from "./rotation";
import type { Rotation } from "./types";
import { PDFJS_DOCUMENT_DEFAULTS } from "./wasm-assets";
import { sharedPdfWorker, withSharedWorker } from "./pdfjs-worker";

/**
 * The one loader for pdfjs, and the read-only questions only pdfjs can answer.
 *
 * pdf-lib and pdfjs disagree about exactly one population of files, and it is
 * a large one: PDFs with OWNER-ONLY ("permissions") encryption — an /Encrypt
 * dictionary with an empty user password. Every viewer opens them with no
 * prompt; bank statements, e-invoices, e-books and government forms ship this
 * way. pdf-lib cannot decrypt, so it refuses any /Encrypt at all; pdfjs
 * decrypts with the empty password and reads them like any other file.
 *
 * That split decides two things:
 *
 *  - Tools that only READ a PDF through pdfjs (to image, to text, to Markdown)
 *    read its page count and rotations here too, so an owner-only file is not
 *    refused by a pdf-lib preflight for a library the tool never uses.
 *  - Tools that WRITE through pdf-lib still cannot take the file — pdf-lib
 *    would copy ciphertext streams without their key — but the refusal is
 *    true now: `pdfLoadError` in `./engine` asks `./encryption`'s probe to
 *    tell "restricted" apart from "needs a password to open", which pdf-lib
 *    reports identically.
 */

export type PdfjsModule = typeof import("pdfjs-dist");

let browserPdfjs: PdfjsModule | null = null;

/**
 * Load pdfjs once. In a browser that is the main build with our locally
 * bundled worker — ONE worker for the page, which every document opens in
 * (`./pdfjs-worker`: two documents used to fetch and start the 361 KB-gz
 * worker script twice), and with the check that refuses a page whose
 * character map or decoder did not arrive (`./pdfjs-parts`). Where the DOM
 * geometry pdfjs's main build needs at import time is absent — Node (tests,
 * scripts) and jsdom have no `DOMMatrix` — it is the legacy build, which runs
 * there with its own fake worker, and is returned untouched. The legacy import is hidden from the bundlers: the
 * browser never takes that branch, and it must not become a chunk the browser
 * could fetch.
 */
export async function loadPdfjs(): Promise<PdfjsModule> {
  if (typeof globalThis.DOMMatrix === "undefined") {
    return (await import(
      /* webpackIgnore: true */ /* turbopackIgnore: true */ "pdfjs-dist/legacy/build/pdf.mjs"
    )) as PdfjsModule;
  }
  if (browserPdfjs) return browserPdfjs;
  // Asked for together: one after the other, each would be a round trip. NOT
  // through a module of ours that imports pdf.js at its top: the worker's
  // programs are built into one file each, that import became their first
  // line, and this build does not start under Node.
  const [main, { withPartCheck }] = await Promise.all([
    import("pdfjs-dist"),
    import("./pdfjs-parts"),
  ]);
  // Another caller got here first, while both waited.
  if (browserPdfjs) return browserPdfjs;
  const pdfjs = withPartCheck(main);
  pdfjs.GlobalWorkerOptions.workerSrc = new URL(
    "pdfjs-dist/build/pdf.worker.min.mjs",
    import.meta.url,
  ).toString();
  const shared = withSharedWorker(pdfjs);
  browserPdfjs = shared;
  // Start the page's worker now, not at the first open: every caller is about
  // to open a document, and `warmPdfjs` (in the runner kit) calls this loader
  // on file arrival precisely so the worker script is fetched before the run
  // button. A start that fails is forgotten (`./pdfjs-worker`) and reported
  // by the open that needed it, so it is not reported here.
  sharedPdfWorker(pdfjs.PDFWorker).promise.catch(() => {});
  return shared;
}

/**
 * Await a pdfjs loading task, releasing it and translating the failure when
 * the document does not open. Every `getDocument` caller goes through this, so
 * no tool can surface pdfjs's raw "No password given" again —
 * `pdfjs-open.test.ts` pairs every `getDocument` in shipped source with a call
 * to this.
 */
export async function awaitPdfjsDocument<T>(task: {
  promise: Promise<T>;
  destroy(): Promise<void>;
}): Promise<T> {
  try {
    return await task.promise;
  } catch (err) {
    await task.destroy().catch(() => {});
    // The engine's one translation of a pdf.js open failure: a password
    // refusal and an unreadable file become its typed errors; anything that
    // is not about the file (a worker that failed to start) passes unchanged.
    throw pdfjsLoadError(err);
  }
}

/**
 * Open `bytes` with pdfjs, after `./pdfjs-guard`'s preflight (which refuses,
 * typed, a file pdf.js cannot open in bounded memory or time), mapping known
 * open failures to engine errors. The guard's chunk and pdfjs are requested
 * together: chained, each would be a round trip of its own.
 */
async function openDocument(bytes: Uint8Array) {
  // Loaded on demand: this module is first-load.
  const guardModule = import("./pdfjs-guard");
  const pdfjsModule = loadPdfjs();
  pdfjsModule.catch(() => {});
  const guard = await guardModule;
  const preflight = await guard.preflightPdfjsOpen(bytes);
  const pdfjs = await pdfjsModule;
  // pdfjs may detach the buffer it is handed; the caller's bytes stay intact.
  const task = pdfjs.getDocument({
    data: bytes.slice(),
    ...PDFJS_DOCUMENT_DEFAULTS,
  });
  return { task, doc: await awaitPdfjsDocument(task), guard, preflight };
}

/**
 * Page count and each page's rotation, read through pdfjs — the preflight
 * for tools whose whole pipeline is pdfjs.
 */
export async function readPagesWithPdfjs(
  bytes: Uint8Array,
): Promise<{ pageCount: number; rotations: Rotation[] }> {
  const { task, doc, guard, preflight } = await openDocument(bytes);
  try {
    // A /Count of 0 or -1, and a page walk that fails (a /Kids cycle), get
    // the engine's typed refusal, not "-1 pages" or raw pdf.js text
    // (hostile CO-03, CO-11). A file past the board's page limit, or whose
    // page tree would cost the walk below past its bound (the preflight
    // counted the tree's /Kids), is refused before any page is fetched.
    const pageCount = guard.pdfjsBoardPageCount(
      doc.numPages,
      preflight.pageTree,
    );
    const rotations: Rotation[] = [];
    for (let i = 1; i <= pageCount; i++) {
      const page = await doc
        .getPage(i)
        .catch((err: unknown) => Promise.reject(guard.pdfjsPageError(err)));
      rotations.push(normalizeAngle(page.rotate));
      page.cleanup();
    }
    return { pageCount, rotations };
  } finally {
    await task.destroy().catch(() => {});
  }
}
