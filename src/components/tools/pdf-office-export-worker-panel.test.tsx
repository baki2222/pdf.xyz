// @vitest-environment jsdom
// @native-canvas
/**
 * The PDF to Office panel, driven through the REAL browser client over a
 * stubbed network, with job records built by the REAL worker processor and
 * the REAL persistence sanitizer.
 *
 * That chain is the point. The coverage notice renders from
 * `job.results.officeExport`; the processor has to set it, `sanitizeJobResults`
 * (a whitelist) has to keep it, and the client has to hand the job to the
 * panel. Each of those passing its own test proves nothing about the path,
 * and a partly scanned PDF used to "succeed" here with its scanned pages
 * silently missing. Likewise the next-step link on a failure keys on the job
 * error CODE the processor sets, so the failure cases run the processor too.
 */
import { InToolPage } from "@/tests/in-tool-page";
import { afterEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, within } from "@testing-library/react";
import { getToolBySlug } from "@/lib/tools";
import type { Job } from "@/lib/jobs/types";
import { sanitizeJobResults } from "@/lib/jobs/results";
import type { WorkerStatus } from "@/lib/workers/status";
import { getProviderReadiness } from "@/lib/workers/providers";
import { resolveDaemonReadiness } from "@/lib/workers/daemon/readiness";
import { resolveAiReadiness } from "@/lib/workers/ai/readiness";
import { resetTelemetry } from "@/lib/telemetry/track";
import { createPdfOfficeExportProcessor } from "@/lib/workers/processor/pdf-office-export";
import {
  PDF_TO_WORD_TOOL,
  runPdfOfficeExport,
  type PdfFlowExtractor,
  type PdfOfficeExportDeps,
} from "@/lib/workers/pdf-office-export/engine";
import { PdfTextExecError } from "@/lib/workers/pdf-text/errors";
import { rc4EncryptedPdf } from "@/tests/pdf-office-fixtures";
import { degrees, PDFDocument, StandardFonts } from "pdf-lib";
import { scanPdfPages } from "@/lib/workers/pdf-office-export/page-scan";
import { MAX_DOCX_PICTURES } from "@/lib/workers/pdf-office-export/picture-limits";
import {
  imageCaptionPdf,
  junkAfterEofPdf,
  linesPdf,
  repairStandIn,
  scannedPdf,
  undecodablePicturePdf,
} from "@/tests/pptx-fidelity-fixtures";
import { blankPages, noPictures } from "@/tests/page-scan-stubs";
import { noisePagesPdf, notePagesPdf } from "@/tests/docx-picture-fixtures";
import { flowStandIn } from "@/tests/poppler-flow-standin";
import {
  writeWithoutPlacement,
  writeWithoutPlacementOrTypefaces,
} from "@/tests/docx-without-placement";
import {
  docxRunStylesProbePdf,
  docxTypefacesProbePdf,
} from "@/lib/workers/pdf-office-export/capability";
import { PdfOfficeExportWorkerPanel } from "./pdf-office-export-worker-panel";
import * as popplerSamples from "@/tests/poppler-samples";
import { flowText } from "@/lib/workers/pdf-text/flow";
import { parseBboxFlow } from "@/lib/workers/pdf-text/parse";
import { docxDocumentOf } from "@/lib/workers/pdf-office-export/docx-layout";
import { docxPackage } from "@/lib/workers/pdf-office-export/docx-package";
import { readyFileInput } from "@/tests/worker-ready";

/**
 * The timeout every wait in this file passes (CI-flake lane 3): its panels'
 * lazy chunks load cold per file in the native-canvas project, where waits have
 * outrun the 1 s default on CI (sign-runner's took 1855 ms in run 44931945692).
 *
 * CI: the slowest test here took 1174 ms (run 43629904891, a failing run; 108
 * CI runs, passing and failing, to 11-21). A wait cannot outlast its test, so
 * 3 s is at least 2.5x any wait in it, and it stays below the test's own
 * timeout, so a wait that times out fails with its DOM dump.
 */
const WAIT_MS = 3_000;

const wordTool = getToolBySlug("pdf-to-word")!;
const providers = getProviderReadiness("remote-configured");

const READY: WorkerStatus = {
  mode: "remote-configured",
  enabled: true,
  localDevOnly: false,
  detail: "A server backend is configured.",
  compress: { lossless: false, deep: false, engines: [] },
  scan: { active: false, detail: "not scanned" },
  ocr: { available: false, engine: null, languages: [], detail: "off" },
  security: {
    available: true,
    operations: ["protect", "unlock"],
    detail: "qpdf runs on our secure server.",
  },
  providers: {
    ...providers,
    storage: { ...providers.storage, ready: true },
    queue: { ...providers.queue, ready: true },
  },
  daemon: { ...resolveDaemonReadiness({}), drainable: true },
  ai: resolveAiReadiness({}),
  pipeline: {
    verdict: "off",
    observed: false,
    drainable: false,
    detail: "no server observed",
  },
};

const SENTENCE = "A typed page with a full sentence of selectable text on it.";
const layoutExtract = async () => ({
  pageCount: 1,
  pages: [{ pageNumber: 1, text: SENTENCE, characterCount: SENTENCE.length }],
  text: SENTENCE,
  characterCount: SENTENCE.length,
  hasText: true,
});
function pages(...texts: string[]): PdfFlowExtractor {
  return async () => ({
    pageCount: texts.length,
    pages: texts.map((t, i) => ({
      pageNumber: i + 1,
      paragraphs: t ? [[t]] : [],
    })),
  });
}

/**
 * Run the real processor, then shape its result the way the job API does.
 * The page reader is a stub that finds no picture unless one is given: the
 * input here is four bytes, not a PDF, so the stub flow IS the document.
 */
async function jobFrom(
  extractFlow: PdfFlowExtractor,
  input: Uint8Array = new Uint8Array([0x25, 0x50, 0x44, 0x46]),
  keepResults = true,
  scanPages: PdfOfficeExportDeps["scanPages"] = noPictures,
  limits?: PdfOfficeExportDeps["limits"],
): Promise<{ job: Job; output?: Uint8Array }> {
  const result = await createPdfOfficeExportProcessor({
    extract: layoutExtract,
    extractFlow,
    scanPages,
    ...(limits ? { limits } : {}),
  }).process({
    tool: "pdf-to-word",
    options: {},
    inputs: [
      {
        fileId: "f1",
        filename: "report.pdf",
        contentType: "application/pdf",
        bytes: input,
      },
    ],
  });
  const base = {
    jobId: "job_1",
    tool: "pdf-to-word",
    capability: "worker",
    progress: 100,
    createdAt: "2026-09-27T00:00:00.000Z",
    updatedAt: "2026-09-27T00:00:00.000Z",
  };
  if (!result.ok)
    return {
      job: { ...base, status: "failed", error: result.error } as unknown as Job,
    };
  const results = keepResults ? sanitizeJobResults(result.results) : undefined;
  return {
    job: {
      ...base,
      status: "completed",
      artifacts: [
        {
          artifactId: "a1",
          filename: result.artifacts[0]!.filename,
          contentType: result.artifacts[0]!.contentType,
          bytes: result.artifacts[0]!.bytes.byteLength,
          url: "/download/a1",
          expiresAt: "2026-09-27T01:00:00.000Z",
        },
      ],
      ...(results ? { results } : {}),
    } as unknown as Job,
    output: result.artifacts[0]!.bytes,
  };
}

/** The whole job lifecycle the client runs, answered in order. */
function stubNetwork(served: { job: Job; output?: Uint8Array }) {
  const json = (body: unknown) => ({
    ok: true,
    status: 200,
    json: async () => body,
    arrayBuffer: async () => new ArrayBuffer(0),
  });
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string) => {
      if (url === "/api/worker/status") return json(READY);
      if (url === "/api/uploads")
        return json({
          sessionId: "s1",
          tool: "pdf-to-word",
          slots: [
            {
              fileId: "f1",
              filename: "report.pdf",
              url: "/upload/f1",
              method: "PUT",
              headers: {},
            },
          ],
        });
      if (url === "/upload/f1") return json({});
      if (url === "/api/jobs") return json(served.job);
      if (url === "/download/a1")
        return {
          ...json({}),
          arrayBuffer: async () => served.output!.slice().buffer,
        };
      throw new Error(`unexpected fetch ${url}`);
    }),
  );
}

async function exportOnePdf() {
  render(
    <InToolPage tool={wordTool}>
      <PdfOfficeExportWorkerPanel tool={wordTool} />
    </InToolPage>,
  );
  const input = await vi.waitFor(
    () => {
      const found = readyFileInput();
      if (!found) throw new Error("no file input yet");
      return found;
    },
    { timeout: WAIT_MS },
  );
  fireEvent.change(input, {
    target: {
      files: [
        new File([new Uint8Array([0x25, 0x50, 0x44, 0x46])], "report.pdf", {
          type: "application/pdf",
        }),
      ],
    },
  });
  fireEvent.click(screen.getByRole("button", { name: /export docx/i }));
}

afterEach(() => {
  resetTelemetry();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  document.body.innerHTML = "";
});

/** Copy that promises the result will say WHICH pages were left out. */
const PROMISES_A_PAGE_LIST =
  /(tells?|shows?|lists?|names?) you (exactly )?which (ones|pages)/i;

describe("PDF to Word panel — pages that were not exported", () => {
  /*
   * CHANGED 2026-10-17, when Word began carrying pictures. This said "names
   * the scanned pages" and expected "No selectable text on pages 2–4", the
   * old engine's words for every page without text. Here the page reader
   * found no picture on those pages either, so they are NOT scans (a scan is
   * a picture) and nothing from them is in the file — which is what the
   * notice now says. A scan through the real reader is the block below.
   */
  it("names the pages that put nothing in the file, with a way to OCR them", async () => {
    // The reader saw four pages and nothing on them (since the review of
    // 2026-10-17 only a page SEEN empty is called empty).
    stubNetwork(
      await jobFrom(
        pages(SENTENCE, "", "", ""),
        undefined,
        true,
        blankPages(4),
      ),
    );
    await exportOnePdf();
    const notice = await screen.findByText(
      /Text found on 1 of 4 pages/,
      {},
      { timeout: WAIT_MS },
    );
    const box = notice.closest('[role="status"]') as HTMLElement;
    expect(box).not.toBeNull();
    expect(box).toHaveTextContent(
      /Pages 2–4 have no selectable text and no picture, so nothing from them is in this file/,
    );
    expect(box).not.toHaveTextContent(/look scanned/);
    expect(
      within(box).getByRole("link", { name: "Open OCR PDF" }),
    ).toHaveAttribute("href", "/tools/ocr-pdf");
    expect(screen.getByText(/Your DOCX file is ready/)).toBeInTheDocument();
  });

  it("names pages with only a stamp on them, hedged", async () => {
    stubNetwork(await jobFrom(pages(SENTENCE, "BATES 000124")));
    await exportOnePdf();
    const notice = await screen.findByText(
      /Text found on 2 of 2 pages/,
      {},
      { timeout: WAIT_MS },
    );
    expect(notice.closest('[role="status"]')).toHaveTextContent(
      /Page 2 has under 40 characters of selectable text\. If it is a scan/,
    );
  });

  it("POSITIVE CONTROL: says nothing when every page had text", async () => {
    stubNetwork(await jobFrom(pages(SENTENCE, SENTENCE)));
    await exportOnePdf();
    expect(
      await screen.findByText(
        /Your DOCX file is ready/,
        {},
        { timeout: WAIT_MS },
      ),
    ).toBeInTheDocument();
    expect(screen.queryByText(/Text found on/)).not.toBeInTheDocument();
  });

  it("says nothing — not 'every page had text' — when the worker did not report", async () => {
    // A worker image older than this page returns no block at all.
    stubNetwork(await jobFrom(pages(SENTENCE, "", ""), undefined, false));
    await exportOnePdf();
    expect(
      await screen.findByText(
        /Your DOCX file is ready/,
        {},
        { timeout: WAIT_MS },
      ),
    ).toBeInTheDocument();
    expect(screen.queryByText(/Text found on/)).not.toBeInTheDocument();
    // …and nothing else on the page promised it would. The panel's intro
    // used to say "the result tells you which ones" whatever worker ran the
    // job; against this worker that sentence was false. Only the notice,
    // which renders from the worker's own report, may name pages.
    expect(document.body.textContent).not.toMatch(PROMISES_A_PAGE_LIST);
  });

  it("POSITIVE CONTROL: the promise pattern catches the sentence the panel used to show", () => {
    expect(
      "Pages without selectable text (scans) are not included, and the result tells you which ones. Run OCR first to include them.",
    ).toMatch(PROMISES_A_PAGE_LIST);
  });
});

/**
 * Word keeps a scanned page's picture (since 2026-10-17), so its notice says
 * THAT — through the whole chain: the REAL page reader over a real PDF (a
 * typed page, a scanned page, a blank page; poppler's reading order stood in
 * for), the real processor, the persistence whitelist, the client, the panel.
 */
describe("PDF to Word panel — pages kept only as pictures", () => {
  async function threePagePdf(): Promise<Uint8Array> {
    const doc = await PDFDocument.create();
    const [typed, scan] = await Promise.all([
      PDFDocument.load((await linesPdf([[SENTENCE]])).pdf),
      PDFDocument.load((await scannedPdf()).pdf),
    ]);
    doc.addPage((await doc.copyPages(typed, [0]))[0]!);
    doc.addPage((await doc.copyPages(scan, [0]))[0]!);
    doc.addPage([720, 540]);
    return doc.save();
  }

  it("says the scanned page's picture is in the document, and only the blank page left nothing", async () => {
    stubNetwork(
      await jobFrom(flowStandIn, await threePagePdf(), true, scanPdfPages),
    );
    await exportOnePdf();
    const notice = await screen.findByText(
      /Text found on 1 of 3 pages/,
      {},
      { timeout: WAIT_MS },
    );
    const box = notice.closest('[role="status"]') as HTMLElement;
    expect(box).toHaveTextContent(
      /No selectable text on page 2, so only its pictures come through, and the words in them are not editable text/,
    );
    expect(box).toHaveTextContent(
      /Page 3 has no selectable text and no picture, so nothing from it is in this file/,
    );
    // The sentence that was true of the text-only document is not shown.
    expect(box).not.toHaveTextContent(/look scanned/);
    expect(
      within(box).getByRole("link", { name: "Open OCR PDF" }),
    ).toHaveAttribute("href", "/tools/ocr-pdf");
  }, 60_000);

  /**
   * The review of 2026-10-17, BLOCKING 1. The notice said a page had "no
   * selectable text and no picture" by subtraction — pages without text,
   * less the pages that came through as pictures — and so said it of a
   * page whose picture could not be decoded, and (while stencils were left
   * out) of a page that is a stencil scan. Only a page the worker SAW to be
   * empty may be called that, as PowerPoint's `emptySlideCount` is.
   */
  it("calls only the blank page empty — not a page whose picture was lost, nor a stencil scan", async () => {
    stubNetwork(
      await jobFrom(flowStandIn, await notePagesPdf(), true, scanPdfPages),
    );
    await exportOnePdf();
    const notice = await screen.findByText(
      /Text found on 1 of 4 pages/,
      {},
      { timeout: WAIT_MS },
    );
    const box = notice.closest('[role="status"]') as HTMLElement;
    expect(box).toHaveTextContent(
      /Page 4 has no selectable text and no picture, so nothing from it is in this file/,
    );
    expect(box).not.toHaveTextContent(
      /Pages [^.]*have no selectable text and no picture/,
    );
    expect(box).not.toHaveTextContent(
      /\d pages have no selectable text and no picture/,
    );
    // Page 3, a stencil scan, came through as its picture; page 2's picture
    // is named as not carried.
    expect(box).toHaveTextContent(
      /No selectable text on page 3, so only its pictures come through/,
    );
    expect(box).toHaveTextContent(/1 picture on page 2 is not in the document/);
  }, 60_000);

  /**
   * BLOCKING 4 of the same review: a document past what one conversion
   * carries keeps its text and says which pictures it left out, and why —
   * through the whole chain, the over-budget count crossing the sanitizer.
   */
  it("says which pictures were left out to keep the document within a conversion's limits, and that the text is all there", async () => {
    const { pdf } = await noisePagesPdf(6);
    stubNetwork(
      await jobFrom(flowStandIn, pdf, true, scanPdfPages, {
        maxOutputBytes: 350_000,
      }),
    );
    await exportOnePdf();
    const line = await screen.findByText(
      /are not in the document/,
      {},
      { timeout: WAIT_MS },
    );
    const box = line.closest('[role="status"]') as HTMLElement;
    expect(box).toHaveTextContent(
      new RegExp(
        `3 pictures on pages 4–6 are not in the document: they would have taken the document past what one conversion carries: ${MAX_DOCX_PICTURES.toLocaleString("en-US")} pictures, the size of one file, or the time one conversion may take\\. All of the text is there\\.`,
      ),
    );
    // Not the reasons that are not this one.
    expect(box).not.toHaveTextContent(
      /too large for our server|could not be decoded/,
    );
    expect(screen.getByText(/Your DOCX file is ready/)).toBeInTheDocument();
  }, 60_000);

  it("says what an OLDER worker's document did when its result has no picture fields", async () => {
    // A worker image from before 2026-10-17 wrote text alone, and its result
    // says nothing of pictures; the panel must not claim them.
    const served = await jobFrom(
      flowStandIn,
      await threePagePdf(),
      true,
      scanPdfPages,
    );
    const block = (
      served.job as unknown as {
        results: { officeExport: Record<string, unknown> };
      }
    ).results.officeExport;
    for (const key of [
      "picturePageCount",
      "pagesAsPictures",
      "picturesNotCarried",
      "picturesTooLarge",
      "pagesMissingPictures",
    ])
      delete block[key];
    stubNetwork(served);
    await exportOnePdf();
    const notice = await screen.findByText(
      /Text found on 1 of 3 pages/,
      {},
      { timeout: WAIT_MS },
    );
    expect(notice.closest('[role="status"]')).toHaveTextContent(
      /No selectable text on pages 2–3, so nothing from them is in this file/,
    );
  }, 60_000);
});

/**
 * 2026-11-15: each word keeps its bold, italics, size and colour, and a page
 * whose words came through with none of it is named beside the download —
 * through the whole chain: the engine counts it, the sanitizer carries it,
 * the panel says it.
 */
describe("PDF to Word panel — pages without their formatting", () => {
  it("names a page the reader ran out of time for, and says the text is all there", async () => {
    stubNetwork(
      await jobFrom(
        flowStandIn,
        await docxRunStylesProbePdf(),
        true,
        scanPdfPages,
        { scanTimeoutMs: -1 },
      ),
    );
    await exportOnePdf();
    const line = await screen.findByText(
      /came through in Word.s default style/,
      {},
      { timeout: WAIT_MS },
    );
    // CHANGED 2026-11-15 (review round 1): this said "Page 1 came through
    // in Word's default style, without its bold, italics, sizes and
    // colours: our server could not read how that page draws its words
    // within what one conversion allows, or the words are text recognised
    // by OCR, which has no formatting to keep." — two reasons, false for a
    // page whose turned or right-to-left lines the matcher declined, and a
    // page was named only when NONE of its words matched.
    expect(line.closest('[role="status"]')).toHaveTextContent(
      /Some or all of the words on page 1 came through in Word's default style, without their bold, italics, sizes and colours\. Either our server could not read how that page draws its words within what one conversion allows, or the words are text recognised by OCR, which has no formatting to keep, or we could not tell for certain which formatting a word is drawn in \(one whose colour changes partway through, say, or text drawn turned, right to left, or over other text\) and left it plain rather than guess\. All of the text is there\./,
    );
  }, 60_000);

  it("names a page read in full whose turned words the matcher declined, with the reason that is true of it", async () => {
    // An upright page whose only text is one turned line in three faces:
    // read in time, no OCR, and every word plain by design.
    const doc = await PDFDocument.create();
    const regular = await doc.embedFont(StandardFonts.Helvetica);
    const bold = await doc.embedFont(StandardFonts.HelveticaBold);
    const page = doc.addPage([612, 792]);
    let y = 100;
    for (const [t, font] of [
      ["before", regular],
      ["middle", bold],
      ["after", regular],
    ] as const) {
      page.drawText(t, { x: 300, y, size: 12, font, rotate: degrees(90) });
      y += font.widthOfTextAtSize(`${t} `, 12);
    }
    stubNetwork(
      await jobFrom(flowStandIn, await doc.save(), true, scanPdfPages),
    );
    await exportOnePdf();
    const line = await screen.findByText(
      /came through in Word.s default style/,
      {},
      { timeout: WAIT_MS },
    );
    expect(line.closest('[role="status"]')).toHaveTextContent(
      /words on page 1 came through[^]*or we could not tell for certain which formatting a word is drawn in \(one whose colour changes partway through, say, or text drawn turned/,
    );
  }, 60_000);

  it("POSITIVE CONTROL: a page read in time says nothing about formatting", async () => {
    stubNetwork(
      await jobFrom(
        flowStandIn,
        await docxRunStylesProbePdf(),
        true,
        scanPdfPages,
      ),
    );
    await exportOnePdf();
    await screen.findByText(
      /Your DOCX file is ready/,
      {},
      { timeout: WAIT_MS },
    );
    expect(
      screen.queryByText(/came through in Word.s default style/),
    ).not.toBeInTheDocument();
  }, 60_000);

  it("says nothing of formatting for an OLDER worker's result, which has no such field", async () => {
    const served = await jobFrom(
      flowStandIn,
      await docxRunStylesProbePdf(),
      true,
      scanPdfPages,
      { scanTimeoutMs: -1 },
    );
    const block = (
      served.job as unknown as {
        results: { officeExport: Record<string, unknown> };
      }
    ).results.officeExport;
    // Health: the field was there to delete.
    expect(block.formattingMissingPageCount).toBe(1);
    for (const key of [
      "formattingMissingPageCount",
      "pagesWithoutFormatting",
      "unmatchedWords",
    ])
      delete block[key];
    stubNetwork(served);
    await exportOnePdf();
    await screen.findByText(
      /Your DOCX file is ready/,
      {},
      { timeout: WAIT_MS },
    );
    expect(
      screen.queryByText(/came through in Word.s default style/),
    ).not.toBeInTheDocument();
  }, 60_000);
});

/**
 * Review round 2 (2026-11-15) of #28 slice 2: over the output limit the
 * Word tables are the first thing to go, back to tabbed rows — and the note
 * beside the download now says so. Until then the worker counted them
 * (`tables.asTabs`) and nothing read the count, while the page said a
 * one-line table "comes through as a Word table". Through the whole chain:
 * the engine counts, the sanitizer carries, the panel says.
 */
describe("PDF to Word panel — tables written as text to fit the size limit", () => {
  const invoice = () =>
    flowText(parseBboxFlow(popplerSamples.SURROUNDED_INVOICE_BBOX));
  const sizes = async () => {
    const scan = {
      pageCount: 0,
      pages: [],
      undecodedImages: 0,
      tooLargeImages: 0,
    };
    return {
      withTables: (await docxPackage(docxDocumentOf(invoice(), scan))).bytes
        .byteLength,
      tabbed: (
        await docxPackage(docxDocumentOf(invoice(), scan, { tables: false }))
      ).bytes.byteLength,
    };
  };

  it("says one table came through as lines of text, and that the text is all there", async () => {
    const { withTables, tabbed } = await sizes();
    // Health: the table form costs bytes the tabbed form does not.
    expect(withTables).toBeGreaterThan(tabbed);
    stubNetwork(
      await jobFrom(async () => invoice(), undefined, true, noPictures, {
        maxOutputBytes: tabbed + Math.floor((withTables - tabbed) / 2),
      }),
    );
    await exportOnePdf();
    const line = await screen.findByText(
      /came through as lines of text/,
      {},
      { timeout: WAIT_MS },
    );
    expect(line.closest('[role="status"]')).toHaveTextContent(
      /One table came through as lines of text, its cells separated by tabs, rather than as a Word table: with it the file would have been larger than one conversion can deliver\. All of the text is there\./,
    );
  }, 60_000);

  it("POSITIVE CONTROL: with room for the table, the note says nothing of it", async () => {
    const { withTables } = await sizes();
    stubNetwork(
      await jobFrom(async () => invoice(), undefined, true, noPictures, {
        maxOutputBytes: withTables,
      }),
    );
    await exportOnePdf();
    await screen.findByText(
      /Your DOCX file is ready/,
      {},
      { timeout: WAIT_MS },
    );
    expect(
      screen.queryByText(/came through as lines of text/),
    ).not.toBeInTheDocument();
  }, 60_000);
});

/**
 * 2026-12-26: over the output limit the paragraphs' places go first, and the
 * note beside the download says so, or the page's words about margins,
 * indents and alignment would be false of that file. Through the whole
 * chain, as the fonts below; the limit is measured, never typed.
 */
describe("PDF to Word panel — places left out to fit the size limit", () => {
  const PLACELESS = /too large to keep each paragraph.s place/;
  const run = async (short: number) => {
    const pdf = await docxTypefacesProbePdf();
    const full = await runPdfOfficeExport(PDF_TO_WORD_TOOL, pdf, {
      extractFlow: flowStandIn,
      scanPages: scanPdfPages,
    });
    if (!full.ok) throw new Error(full.message);
    stubNetwork(
      await jobFrom(flowStandIn, pdf, true, scanPdfPages, {
        maxOutputBytes: full.output.byteLength - short,
      }),
    );
    await exportOnePdf();
    await screen.findByText(
      /Your DOCX file is ready/,
      {},
      { timeout: WAIT_MS },
    );
  };

  // "the left margin" until 2026-12-27: Arabic starts at the right one.
  it("says the paragraphs start at the margin, and that the text is all there", async () => {
    await run(1);
    expect(
      screen.getByText(PLACELESS).closest('[role="status"]'),
    ).toHaveTextContent(
      /This document was too large to keep each paragraph's place; they all start at the margin\. All of the text is there\./,
    );
    // The fonts fitted, so nothing is said of them.
    expect(
      screen.queryByText(/too large to name each word/),
    ).not.toBeInTheDocument();
  }, 60_000);

  it("POSITIVE CONTROL: with room for them, the note says nothing", async () => {
    await run(0);
    expect(screen.queryByText(PLACELESS)).not.toBeInTheDocument();
  }, 60_000);
});

/**
 * #28 slice 4 (2026-11-15): over the output limit each word's font name is
 * the first thing to go after the paragraphs' places (2026-12-26), and the note beside the download says the
 * document opens in Word's default font — otherwise the page's "set in a
 * font that comes with Windows or Office" would be false of that download.
 * Through the whole chain: the engine drops and reports, the sanitizer
 * carries, the panel says. The limit is measured, never typed.
 */
describe("PDF to Word panel — fonts left out to fit the size limit", () => {
  const sizes = async () => {
    const pdf = await docxTypefacesProbePdf();
    const deps = { extractFlow: flowStandIn, scanPages: scanPdfPages };
    // CHANGED 2026-12-26: without the paragraphs' places, which go before the
    // fonts now; until then this was the free file.
    const full = await runPdfOfficeExport(PDF_TO_WORD_TOOL, pdf, {
      ...deps,
      writeDocx: writeWithoutPlacement,
    });
    // The same job, its writer handed every word without its typeface too.
    const bare = await runPdfOfficeExport(PDF_TO_WORD_TOOL, pdf, {
      ...deps,
      writeDocx: writeWithoutPlacementOrTypefaces,
    });
    if (!full.ok) throw new Error(full.message);
    if (!bare.ok) throw new Error(bare.message);
    return { pdf, full: full.output.byteLength, bare: bare.output.byteLength };
  };

  it("says the document opens in Word's default font, and that the text is all there", async () => {
    const { pdf, full, bare } = await sizes();
    // Health: the font names cost bytes.
    expect(full).toBeGreaterThan(bare);
    stubNetwork(
      await jobFrom(flowStandIn, pdf, true, scanPdfPages, {
        maxOutputBytes: bare + Math.floor((full - bare) / 2),
      }),
    );
    await exportOnePdf();
    const line = await screen.findByText(
      /too large to name each word/,
      {},
      { timeout: WAIT_MS },
    );
    expect(line.closest('[role="status"]')).toHaveTextContent(
      /This document was too large to name each word's font; it opens in Word's default font\. All of the text is there\./,
    );
  }, 60_000);

  it("POSITIVE CONTROL: with room for the fonts, the note says nothing of them", async () => {
    const { pdf, full } = await sizes();
    stubNetwork(
      await jobFrom(flowStandIn, pdf, true, scanPdfPages, {
        maxOutputBytes: full,
      }),
    );
    await exportOnePdf();
    await screen.findByText(
      /Your DOCX file is ready/,
      {},
      { timeout: WAIT_MS },
    );
    expect(
      screen.queryByText(/too large to name each word/),
    ).not.toBeInTheDocument();
  }, 60_000);
});

describe("PDF to Word panel — failures link the tool that fixes them", () => {
  const refused: PdfFlowExtractor = async () => {
    throw new PdfTextExecError({
      exitCode: 1,
      killed: false,
      outputTooLarge: false,
    });
  };

  it("sends a password-protected PDF to Unlock PDF", async () => {
    stubNetwork(
      await jobFrom(
        refused,
        rc4EncryptedPdf({ userPassword: "pw", ownerPassword: "owner" }),
      ),
    );
    await exportOnePdf();
    expect(
      await screen.findByRole("alert", {}, { timeout: WAIT_MS }),
    ).toHaveTextContent(/password-protected/);
    expect(
      screen.getByRole("link", { name: "Open Unlock PDF" }),
    ).toHaveAttribute("href", "/tools/unlock-pdf");
  });

  it("sends a PDF with no text to OCR PDF", async () => {
    stubNetwork(await jobFrom(pages("", "")));
    await exportOnePdf();
    await screen.findByRole("alert", {}, { timeout: WAIT_MS });
    expect(screen.getByRole("link", { name: "Open OCR PDF" })).toHaveAttribute(
      "href",
      "/tools/ocr-pdf",
    );
  });

  it("POSITIVE CONTROL: a retryable failure links nothing", async () => {
    stubNetwork(
      await jobFrom(async () => {
        throw new Error("the run did not finish");
      }),
    );
    await exportOnePdf();
    await screen.findByRole("alert", {}, { timeout: WAIT_MS });
    expect(screen.queryByRole("link", { name: /^Open / })).toBeNull();
  });
});

/**
 * PowerPoint keeps a page with no text, as pictures (since 2026-10-10), so
 * its notice says THAT — through the same chain as above: the REAL page
 * reader over a real PDF (a typed page, a scanned page, a blank page), the
 * real processor, the persistence whitelist, the client, the panel.
 */
describe("PDF to PowerPoint panel — pages kept only as pictures", () => {
  const pptxTool = getToolBySlug("pdf-to-powerpoint")!;

  async function threePagePdf(): Promise<Uint8Array> {
    const doc = await PDFDocument.create();
    const [typed, scan] = await Promise.all([
      PDFDocument.load((await linesPdf([[SENTENCE]])).pdf),
      PDFDocument.load((await scannedPdf()).pdf),
    ]);
    doc.addPage((await doc.copyPages(typed, [0]))[0]!);
    doc.addPage((await doc.copyPages(scan, [0]))[0]!);
    doc.addPage([720, 540]);
    return doc.save();
  }

  async function pptxJob(keepPictureFields: boolean) {
    const result = await createPdfOfficeExportProcessor({
      extract: layoutExtract,
      extractFlow: pages(SENTENCE),
      scanPages: scanPdfPages,
    }).process({
      tool: "pdf-to-powerpoint",
      options: {},
      inputs: [
        {
          fileId: "f1",
          filename: "report.pdf",
          contentType: "application/pdf",
          bytes: await threePagePdf(),
        },
      ],
    });
    if (!result.ok) throw new Error(result.error.message);
    const sanitized = sanitizeJobResults(result.results)!;
    // An older worker's result: the same coverage, no picture fields.
    if (!keepPictureFields && sanitized.officeExport) {
      delete sanitized.officeExport.picturePageCount;
      delete sanitized.officeExport.pagesAsPictures;
    }
    return {
      job: {
        jobId: "job_1",
        tool: "pdf-to-powerpoint",
        capability: "worker",
        progress: 100,
        createdAt: "2026-10-10T00:00:00.000Z",
        updatedAt: "2026-10-10T00:00:00.000Z",
        status: "completed",
        artifacts: [
          {
            artifactId: "a1",
            filename: result.artifacts[0]!.filename,
            contentType: result.artifacts[0]!.contentType,
            bytes: result.artifacts[0]!.bytes.byteLength,
            url: "/download/a1",
            expiresAt: "2026-10-10T01:00:00.000Z",
          },
        ],
        results: sanitized,
      } as unknown as Job,
      output: result.artifacts[0]!.bytes,
    };
  }

  async function exportPptx() {
    render(
      <InToolPage tool={pptxTool}>
        <PdfOfficeExportWorkerPanel tool={pptxTool} />
      </InToolPage>,
    );
    const input = await vi.waitFor(
      () => {
        const found = readyFileInput();
        if (!found) throw new Error("no file input yet");
        return found;
      },
      { timeout: WAIT_MS },
    );
    fireEvent.change(input, {
      target: {
        files: [
          new File([new Uint8Array([0x25, 0x50, 0x44, 0x46])], "report.pdf", {
            type: "application/pdf",
          }),
        ],
      },
    });
    fireEvent.click(screen.getByRole("button", { name: /export pptx/i }));
  }

  it("says the scanned page is on its slide as a picture, and the blank one empty", async () => {
    stubNetwork(await pptxJob(true));
    await exportPptx();
    const notice = await screen.findByText(
      /Text found on 1 of 3 pages/,
      {},
      { timeout: WAIT_MS },
    );
    const box = notice.closest('[role="status"]') as HTMLElement;
    expect(box).toHaveTextContent(
      /No selectable text on page 2, so its slide carries the page as a picture/,
    );
    expect(box).toHaveTextContent(/One page has nothing on it/);
    // The sentence that was true of the text-only deck is not shown.
    expect(box).not.toHaveTextContent(/nothing from (it|them) is in this file/);
    expect(
      within(box).getByRole("link", { name: "Open OCR PDF" }),
    ).toHaveAttribute("href", "/tools/ocr-pdf");
  });

  it("says what an OLDER worker's deck did when its result has no picture fields", async () => {
    // A worker image from before 2026-10-10 left such pages empty, and its
    // result says nothing of pictures; the panel must not claim them.
    stubNetwork(await pptxJob(false));
    await exportPptx();
    const notice = await screen.findByText(
      /Text found on 1 of 3 pages/,
      {},
      { timeout: WAIT_MS },
    );
    expect(notice.closest('[role="status"]')).toHaveTextContent(
      /nothing from them is in this file/,
    );
  });
});

/**
 * A picture the worker could not carry is SAID, never turned into "nothing
 * on it". Until 2026-10-11 such a picture left no trace in the result: a page
 * whose only content was a picture pdf.js could not decode (or one past its
 * pixel ceiling) was counted with the blank pages — "2 pages have nothing on
 * them" — and a page with text kept its picture's loss to itself. Through
 * the same chain as above: the real page reader, processor, persistence
 * whitelist, client and panel.
 */
describe("PDF to PowerPoint panel — pictures that are not on their slides", () => {
  const pptxTool = getToolBySlug("pdf-to-powerpoint")!;

  async function pptxJobFor(
    pdf: Uint8Array,
    scanPages: typeof scanPdfPages = scanPdfPages,
    extra: Partial<PdfOfficeExportDeps> = {},
  ) {
    const result = await createPdfOfficeExportProcessor({
      extract: layoutExtract,
      extractFlow: pages(SENTENCE),
      scanPages,
      ...extra,
    }).process({
      tool: "pdf-to-powerpoint",
      options: {},
      inputs: [
        {
          fileId: "f1",
          filename: "report.pdf",
          contentType: "application/pdf",
          bytes: pdf,
        },
      ],
    });
    if (!result.ok) throw new Error(result.error.message);
    return {
      job: {
        jobId: "job_1",
        tool: "pdf-to-powerpoint",
        capability: "worker",
        progress: 100,
        createdAt: "2026-10-11T00:00:00.000Z",
        updatedAt: "2026-10-11T00:00:00.000Z",
        status: "completed",
        artifacts: [
          {
            artifactId: "a1",
            filename: result.artifacts[0]!.filename,
            contentType: result.artifacts[0]!.contentType,
            bytes: result.artifacts[0]!.bytes.byteLength,
            url: "/download/a1",
            expiresAt: "2026-10-11T01:00:00.000Z",
          },
        ],
        results: sanitizeJobResults(result.results)!,
      } as unknown as Job,
      output: result.artifacts[0]!.bytes,
    };
  }

  async function exportPptx() {
    render(
      <InToolPage tool={pptxTool}>
        <PdfOfficeExportWorkerPanel tool={pptxTool} />
      </InToolPage>,
    );
    const input = await vi.waitFor(
      () => {
        const found = readyFileInput();
        if (!found) throw new Error("no file input yet");
        return found;
      },
      { timeout: WAIT_MS },
    );
    fireEvent.change(input, {
      target: {
        files: [
          new File([new Uint8Array([0x25, 0x50, 0x44, 0x46])], "report.pdf", {
            type: "application/pdf",
          }),
        ],
      },
    });
    fireEvent.click(screen.getByRole("button", { name: /export pptx/i }));
  }

  it("a page whose only picture could not be decoded is named as such, and only the blank page is called empty", async () => {
    stubNetwork(await pptxJobFor((await undecodablePicturePdf()).pdf));
    await exportPptx();
    const notice = await screen.findByText(
      /Text found on 1 of 3 pages/,
      {},
      { timeout: WAIT_MS },
    );
    const box = notice.closest('[role="status"]') as HTMLElement;
    expect(box).toHaveTextContent(
      /1 picture on page 2 is not on its slide: its image data could not be decoded/,
    );
    expect(box).toHaveTextContent(/One page has nothing on it/);
    expect(box).not.toHaveTextContent(/2 pages have nothing on them/);
  });

  it("a picture too large for the worker is named even when every page has text", async () => {
    // The decode budget, lowered for the test so a 480 × 300 photo is over it.
    const lowBudget: typeof scanPdfPages = (bytes, options) =>
      scanPdfPages(bytes, { ...options, pageDecodeBudgetBytes: 100_000 });
    stubNetwork(await pptxJobFor((await imageCaptionPdf()).pdf, lowBudget));
    await exportPptx();
    const sentence = await screen.findByText(
      /1 picture on page 1 is not on its slide/,
      {},
      { timeout: WAIT_MS },
    );
    const box = sentence.closest('[role="status"]') as HTMLElement;
    expect(box).toHaveTextContent(/it was too large for our server to carry/);
    // No page lacks text, so nothing about text or OCR is said.
    expect(box).not.toHaveTextContent(/Text found on/);
    expect(
      within(box).queryByRole("link", { name: "Open OCR PDF" }),
    ).toBeNull();
  });

  /*
   * 2026-10-11: a PDF the page reader cannot read is rebuilt first, the way
   * Repair PDF does, and converted from the rebuilt copy (a stand-in for
   * qpdf here). The deck is the rebuilt file's; the reader is told, beside
   * the download, so a slide that differs from the PDF is not a mystery.
   */
  it("a damaged PDF rebuilt before conversion is said so beside the download", async () => {
    const pdf = junkAfterEofPdf((await imageCaptionPdf()).pdf);
    stubNetwork(
      await pptxJobFor(pdf, scanPdfPages, { repairPdf: repairStandIn }),
    );
    await exportPptx();
    const sentence = await screen.findByText(
      /looked damaged/,
      {},
      { timeout: WAIT_MS },
    );
    const box = sentence.closest('[role="status"]') as HTMLElement;
    expect(box).toHaveTextContent(
      /rebuilt it first, the way Repair PDF does, and converted the rebuilt copy/,
    );
  });

  it("POSITIVE CONTROL: an intact PDF says nothing about rebuilding", async () => {
    stubNetwork(await pptxJobFor((await imageCaptionPdf()).pdf));
    await exportPptx();
    await screen.findByText(
      /Your PPTX file is ready/,
      {},
      { timeout: WAIT_MS },
    );
    expect(screen.queryByText(/looked damaged/)).toBeNull();
  });
});

describe("PDF to Excel panel — “One sheet per page” (audit pdf-to-excel#3)", () => {
  const excelTool = getToolBySlug("pdf-to-excel")!;
  async function optionsSent(tick: boolean) {
    stubNetwork({
      job: {
        jobId: "job_1",
        tool: "pdf-to-excel",
        capability: "worker",
        progress: 100,
        status: "failed",
        error: { code: "internal_error", message: "x", retryable: true },
        createdAt: "2026-09-27T00:00:00.000Z",
        updatedAt: "2026-09-27T00:00:00.000Z",
      } as unknown as Job,
    });
    render(
      <InToolPage tool={excelTool}>
        <PdfOfficeExportWorkerPanel tool={excelTool} />
      </InToolPage>,
    );
    const box = screen.getByRole("checkbox", { name: /One sheet per page/ });
    expect(box).not.toBeChecked();
    if (tick) fireEvent.click(box);
    const input = await vi.waitFor(
      () => {
        const found = readyFileInput();
        if (!found) throw new Error("no file input yet");
        return found;
      },
      { timeout: WAIT_MS },
    );
    fireEvent.change(input, {
      target: {
        files: [
          new File([new Uint8Array([0x25, 0x50, 0x44, 0x46])], "r.pdf", {
            type: "application/pdf",
          }),
        ],
      },
    });
    fireEvent.click(screen.getByRole("button", { name: /export xlsx/i }));
    await screen.findByRole("alert", {}, { timeout: WAIT_MS });
    const calls = (fetch as unknown as ReturnType<typeof vi.fn>).mock.calls;
    const create = calls.find(([url]) => url === "/api/jobs");
    if (!create) throw new Error("no job was created");
    return (
      JSON.parse(
        new TextDecoder().decode((create[1] as { body: ArrayBuffer }).body),
      ) as { options: Record<string, unknown> }
    ).options;
  }

  it("ticked, the job asks for a sheet per page", async () => {
    expect(await optionsSent(true)).toEqual({ sheetPerPage: true });
  });

  it("left alone, the job sends the empty bag it always did", async () => {
    expect(await optionsSent(false)).toEqual({});
  });

  it("PDF to Word has no such box", () => {
    render(
      <InToolPage tool={wordTool}>
        <PdfOfficeExportWorkerPanel tool={wordTool} />
      </InToolPage>,
    );
    expect(
      screen.queryByRole("checkbox", { name: /One sheet per page/ }),
    ).toBeNull();
  });
});
