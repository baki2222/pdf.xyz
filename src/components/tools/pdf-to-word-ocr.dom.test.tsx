// @vitest-environment jsdom
/**
 * PDF to Word's "Recognise text in scans (OCR)", pressed as a person presses
 * it: the panel, the REAL browser client, and the job the REAL processor
 * registry runs from the options the client sent — OCR processor first, then
 * the export. Played: the network hops, OCRmyPDF (marked bytes) and poppler's
 * flow (words only in the bytes OCR produced).
 */
import { InToolPage } from "@/tests/in-tool-page";
import { afterEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import JSZip from "jszip";
import { getToolBySlug } from "@/lib/tools";
import type { Job } from "@/lib/jobs/types";
import { buildOcrResultMeta, REDO_OCR_SCOPE } from "@/lib/jobs/ocr";
import { sanitizeJobResults } from "@/lib/jobs/results";
import { OCR_CLEAN_LABEL } from "@/lib/jobs/ocr-clean";
import { WORD_OCR_LABEL } from "@/lib/jobs/pdf-office-export";
import type { WorkerStatus } from "@/lib/workers/status";
import { getProviderReadiness } from "@/lib/workers/providers";
import { resolveDaemonReadiness } from "@/lib/workers/daemon/readiness";
import { resolveAiReadiness } from "@/lib/workers/ai/readiness";
import { resetTelemetry } from "@/lib/telemetry/track";
import {
  createProcessorRegistry,
  type OcrRunner,
} from "@/lib/workers/processor";
import type { PdfFlowExtractor } from "@/lib/workers/pdf-office-export/engine";
import { noPictures } from "@/tests/page-scan-stubs";
import { readyFileInput } from "@/tests/worker-ready";
import { PdfOfficeExportWorkerPanel } from "./pdf-office-export-worker-panel";
import { TableExtractWorkerPanel } from "./table-extract-worker-panel";

type OcrTool =
  "pdf-to-word" | "pdf-to-excel" | "pdf-to-powerpoint" | "extract-tables";
const providers = getProviderReadiness("remote-configured");

function status(ocrAvailable: boolean): WorkerStatus {
  return {
    mode: "remote-configured",
    enabled: true,
    localDevOnly: false,
    detail: "A server backend is configured.",
    compress: { lossless: false, deep: false, engines: [] },
    scan: { active: false, detail: "not scanned" },
    ocr: ocrAvailable
      ? {
          available: true,
          engine: "ocrmypdf",
          languages: ["eng", "deu"],
          detail: "OCR ready on ocrmypdf.",
        }
      : {
          available: false,
          engine: null,
          languages: [],
          detail: "OCR isn't enabled on this server.",
        },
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
}

const SCAN = new Uint8Array([0x25, 0x50, 0x44, 0x46, 0x2d, 0x31]);
const SEARCHABLE = new TextEncoder().encode("%PDF-1.7 searchable");
const WORDS = "Scanned receipt total 41.20 recognised by OCR";
const TABLE_WORD = "Recognised-receipt";

const extractFlow: PdfFlowExtractor = async (bytes) => ({
  pageCount: 1,
  pages: [
    {
      pageNumber: 1,
      paragraphs: Buffer.from(bytes).equals(Buffer.from(SEARCHABLE))
        ? [[WORDS]]
        : [],
    },
  ],
});

/** The job the worker runs for a POST body, through the real registry. */
function worker() {
  const ocrAsked: unknown[] = [];
  const runner: OcrRunner = async ({ options }) => {
    ocrAsked.push(options.languages);
    return {
      artifacts: [
        {
          filename: "x.pdf",
          contentType: "application/pdf",
          bytes: SEARCHABLE,
        },
      ],
      meta: buildOcrResultMeta({
        engine: "ocrmypdf",
        languages: options.languages,
        outputMode: options.outputMode,
        producedSearchablePdf: true,
        producedTextSidecar: false,
        pageCount: 1,
      }),
    };
  };
  const registry = createProcessorRegistry({
    ocr: {
      runner,
      engines: { ocrmypdf: true, tesseract: false },
      installedLanguages: ["eng", "deu"],
    },
    pdfOfficeExport: {
      // poppler `-layout`, played as the flow is: words only after OCR.
      extract: async (bytes) => {
        const text = Buffer.from(bytes).equals(Buffer.from(SEARCHABLE))
          ? WORDS
          : "";
        return {
          pageCount: 1,
          pages: [{ pageNumber: 1, text, characterCount: text.length }],
          text,
          characterCount: text.length,
          hasText: text.length > 0,
        };
      },
      extractFlow,
      scanPages: noPictures,
    },
    // A table only in OCR's output: header row, one row of the words.
    tableExtract: {
      extractLayout: async (bytes) => ({
        pageCount: 1,
        pages: [
          {
            pageNumber: 1,
            width: 400,
            height: 300,
            items: Buffer.from(bytes).equals(Buffer.from(SEARCHABLE))
              ? [
                  { text: "Item", x: 50, y: 100, width: 20, height: 10 },
                  { text: "Total", x: 250, y: 100, width: 20, height: 10 },
                  { text: TABLE_WORD, x: 50, y: 80, width: 60, height: 10 },
                  { text: "41.20", x: 250, y: 80, width: 20, height: 10 },
                ]
              : [],
          },
        ],
      }),
    },
  });
  return { registry, ocrAsked };
}

function stubNetwork(
  ocrAvailable: boolean,
  tool: OcrTool = "pdf-to-word",
  ocrClean = false,
) {
  const { registry, ocrAsked } = worker();
  const sent: Record<string, unknown>[] = [];
  let output: Uint8Array | undefined;
  const json = (body: unknown) => ({
    ok: true,
    status: 200,
    json: async () => body,
    arrayBuffer: async () => new ArrayBuffer(0),
  });
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init?: { body?: ArrayBuffer }) => {
      if (url === "/api/worker/status")
        return json({ ...status(ocrAvailable), ocrClean });
      if (url === "/api/uploads")
        return json({
          sessionId: "s1",
          tool,
          slots: [
            {
              fileId: "f1",
              filename: "receipt.pdf",
              url: "/upload/f1",
              method: "PUT",
              headers: {},
            },
          ],
        });
      if (url === "/upload/f1") return json({});
      if (url === "/api/jobs") {
        const body = JSON.parse(
          new TextDecoder().decode(init!.body as ArrayBuffer),
        );
        sent.push(body.options);
        const result = await registry.resolve(tool)!.process({
          tool,
          options: body.options,
          inputs: [
            {
              fileId: "f1",
              filename: "receipt.pdf",
              contentType: "application/pdf",
              bytes: SCAN,
            },
          ],
        });
        const base = {
          jobId: "job_1",
          tool,
          capability: "worker",
          progress: 100,
          createdAt: "2026-10-24T00:00:00.000Z",
          updatedAt: "2026-10-24T00:00:00.000Z",
        };
        if (!result.ok)
          return json({ ...base, status: "failed", error: result.error });
        output = result.artifacts[0]!.bytes;
        return json({
          ...base,
          status: "completed",
          artifacts: [
            {
              artifactId: "a1",
              filename: result.artifacts[0]!.filename,
              contentType: result.artifacts[0]!.contentType,
              bytes: output.byteLength,
              url: "/download/a1",
              expiresAt: "2026-10-24T01:00:00.000Z",
            },
          ],
          results: sanitizeJobResults(result.results),
        } as unknown as Job);
      }
      if (url === "/download/a1")
        return { ...json({}), arrayBuffer: async () => output!.slice().buffer };
      throw new Error(`unexpected fetch ${url}`);
    }),
  );
  return { sent, ocrAsked, output: () => output };
}

async function addFile(tool: OcrTool = "pdf-to-word") {
  const catalogTool = getToolBySlug(tool)!;
  render(
    tool === "extract-tables" ? (
      <InToolPage tool={catalogTool}>
        <TableExtractWorkerPanel tool={catalogTool} />
      </InToolPage>
    ) : (
      <InToolPage tool={catalogTool}>
        <PdfOfficeExportWorkerPanel tool={catalogTool} />
      </InToolPage>
    ),
  );
  const input = await vi.waitFor(() => {
    const found = readyFileInput();
    if (!found) throw new Error("no file input yet");
    return found;
  });
  fireEvent.change(input, {
    target: {
      files: [new File([SCAN], "receipt.pdf", { type: "application/pdf" })],
    },
  });
}

afterEach(() => {
  resetTelemetry();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  document.body.innerHTML = "";
});

describe("PDF to Word: Recognise text in scans (OCR)", () => {
  it("control: off by default — the request carries no options and the scan is refused for having no text", async () => {
    const net = stubNetwork(true);
    await addFile();
    expect(
      screen.getByRole("checkbox", {
        name: new RegExp(WORD_OCR_LABEL.replace(/[()]/g, "\\$&")),
      }),
    ).not.toBeChecked();
    fireEvent.click(screen.getByRole("button", { name: /export docx/i }));
    await waitFor(() => expect(net.sent).toHaveLength(1));
    expect(net.sent[0]).toEqual({});
    expect(net.ocrAsked).toEqual([]);
    expect(
      (await screen.findAllByText(/no selectable text/i)).length,
    ).toBeGreaterThan(0);
  });

  it("on: the language picker appears, the chosen languages travel, and the DOCX holds the recognised words", async () => {
    const net = stubNetwork(true);
    await addFile();
    fireEvent.click(
      screen.getByRole("checkbox", { name: /recognise text in scans/i }),
    );
    const group = await screen.findByRole("group", { name: "OCR languages" });
    // Narrowed by the worker's report, exactly as on OCR PDF.
    expect(
      group.querySelectorAll("[aria-disabled=true]").length,
    ).toBeGreaterThan(0);
    fireEvent.click(screen.getByRole("button", { name: "German" }));
    fireEvent.click(screen.getByRole("button", { name: /export docx/i }));
    await screen.findByText("Your DOCX file is ready.");
    expect(net.sent[0]).toMatchObject({ ocr: true });
    expect(net.ocrAsked).toEqual([
      (net.sent[0] as { languages: string[] }).languages,
    ]);
    expect((net.sent[0] as { languages: string[] }).languages).toContain("deu");
    const zip = await JSZip.loadAsync(net.output()!);
    const xml = await zip.file("word/document.xml")!.async("string");
    expect(xml).toContain(WORDS);
  });

  it("a worker without OCR: the switch says so and Export waits — nothing uploads", async () => {
    const net = stubNetwork(false);
    await addFile();
    fireEvent.click(
      screen.getByRole("checkbox", { name: /recognise text in scans/i }),
    );
    expect(
      await screen.findByText(/OCR isn't enabled on this server/),
    ).toBeInTheDocument();
    const run = screen.getByRole("button", { name: /export docx/i });
    expect(run).toHaveAttribute("aria-disabled", "true");
    fireEvent.click(run);
    expect(net.sent).toEqual([]);
  });
});

/**
 * Audit pdf-to-excel#2 (2026-11-08): the same switch on PDF to Excel. Until
 * then a scan was refused and the panel sent the visitor to OCR PDF and back.
 */
describe("PDF to Excel: Recognise text in scans (OCR)", () => {
  it("control: off by default — no options travel and the scan is refused", async () => {
    const net = stubNetwork(true, "pdf-to-excel");
    await addFile("pdf-to-excel");
    fireEvent.click(screen.getByRole("button", { name: /export xlsx/i }));
    await waitFor(() => expect(net.sent).toHaveLength(1));
    expect(net.sent[0]).toEqual({});
    expect(net.ocrAsked).toEqual([]);
  });

  it("on: the chosen languages travel, and the XLSX holds the recognised words", async () => {
    const net = stubNetwork(true, "pdf-to-excel");
    await addFile("pdf-to-excel");
    fireEvent.click(
      screen.getByRole("checkbox", {
        name: new RegExp(WORD_OCR_LABEL.replace(/[()]/g, "\\$&")),
      }),
    );
    await screen.findByRole("group", { name: "OCR languages" });
    fireEvent.click(screen.getByRole("button", { name: "German" }));
    fireEvent.click(screen.getByRole("button", { name: /export xlsx/i }));
    await screen.findByText("Your XLSX file is ready.");
    expect(net.sent[0]).toMatchObject({ ocr: true });
    expect((net.sent[0] as { languages: string[] }).languages).toContain("deu");
    expect(net.ocrAsked).toHaveLength(1);
    const zip = await JSZip.loadAsync(net.output()!);
    const parts = Object.keys(zip.files).filter(
      (n) => n.startsWith("xl/") && n.endsWith(".xml"),
    );
    const xml = (
      await Promise.all(parts.map((n) => zip.file(n)!.async("string")))
    ).join("");
    expect(xml).toContain(WORDS);
  });
});

/**
 * Audit pdf-to-powerpoint#4 (2026-11-08): the same switch on PDF to
 * PowerPoint. A scan converted as pictures before, and still does with the
 * switch off; on, OCR runs first in the same job.
 */
describe("PDF to PowerPoint: Recognise text in scans (OCR)", () => {
  it("control: off by default — no options travel and OCR never runs", async () => {
    const net = stubNetwork(true, "pdf-to-powerpoint");
    await addFile("pdf-to-powerpoint");
    fireEvent.click(screen.getByRole("button", { name: /export pptx/i }));
    await screen.findByText("Your PPTX file is ready.");
    expect(net.sent[0]).toEqual({});
    expect(net.ocrAsked).toEqual([]);
  });

  it("on: the chosen languages travel to OCR, run first in the same job", async () => {
    const net = stubNetwork(true, "pdf-to-powerpoint");
    await addFile("pdf-to-powerpoint");
    fireEvent.click(
      screen.getByRole("checkbox", {
        name: new RegExp(WORD_OCR_LABEL.replace(/[()]/g, "\\$&")),
      }),
    );
    await screen.findByRole("group", { name: "OCR languages" });
    fireEvent.click(screen.getByRole("button", { name: "German" }));
    fireEvent.click(screen.getByRole("button", { name: /export pptx/i }));
    await screen.findByText("Your PPTX file is ready.");
    expect(net.sent[0]).toMatchObject({ ocr: true });
    expect(net.ocrAsked).toEqual([
      (net.sent[0] as { languages: string[] }).languages,
    ]);
    expect((net.sent[0] as { languages: string[] }).languages).toContain("deu");
  });
});

/**
 * Audit pdf-to-word#3 (2026-11-08): OCR PDF's "Turn pages upright",
 * "Straighten crooked pages" and "Redo existing OCR" beside the switch, sent
 * with the job and run by OCRmyPDF. Until then the OCR pass carried only
 * languages, so these were always off.
 */
describe("PDF to Word: OCR PDF's page choices beside the switch", () => {
  it("control: the choices appear only with OCR on, and an untouched request carries none of them", async () => {
    const net = stubNetwork(true);
    await addFile();
    expect(
      screen.queryByRole("checkbox", { name: /^Turn pages upright/ }),
    ).toBeNull();
    fireEvent.click(
      screen.getByRole("checkbox", { name: /recognise text in scans/i }),
    );
    expect(
      await screen.findByRole("checkbox", { name: /^Turn pages upright/ }),
    ).not.toBeChecked();
    fireEvent.click(screen.getByRole("button", { name: /export docx/i }));
    await screen.findByText("Your DOCX file is ready.");
    expect(Object.keys(net.sent[0]!).sort()).toEqual(["languages", "ocr"]);
  });

  it("ticked: Turn pages upright and Straighten travel with the job, and Redo waits while Straighten is on", async () => {
    const net = stubNetwork(true);
    await addFile();
    fireEvent.click(
      screen.getByRole("checkbox", { name: /recognise text in scans/i }),
    );
    fireEvent.click(
      await screen.findByRole("checkbox", { name: /^Turn pages upright/ }),
    );
    fireEvent.click(
      screen.getByRole("checkbox", { name: "Straighten crooked pages" }),
    );
    const redo = screen.getByRole("checkbox", { name: /^Redo existing OCR/ });
    expect(redo).toHaveAttribute("aria-disabled", "true");
    fireEvent.click(redo);
    expect(redo).not.toBeChecked();
    fireEvent.click(screen.getByRole("button", { name: /export docx/i }));
    await screen.findByText("Your DOCX file is ready.");
    expect(net.sent[0]).toMatchObject({
      ocr: true,
      rotatePages: true,
      deskew: true,
    });
    expect(net.sent[0]).not.toHaveProperty("redoOcr");
  });

  // Audit ocr-pdf#7 (2026-12-23), on each panel that has the switch.
  it.each(
    (
      [
        ["pdf-to-word", /export docx/i],
        ["pdf-to-excel", /export xlsx/i],
        ["pdf-to-powerpoint", /export pptx/i],
        ["extract-tables", /extract tables/i],
      ] as const
    ).flatMap(([tool, button]) =>
      [true, false].map((proven) => ({ tool, button, proven })),
    ),
  )(
    "$tool, worker proves it: $proven. Clean up noisy scans travels only then",
    async ({ tool, button, proven }) => {
      const net = stubNetwork(true, tool, proven);
      await addFile(tool);
      fireEvent.click(
        screen.getByRole("checkbox", { name: /recognise text in scans/i }),
      );
      const clean = await screen.findByRole("checkbox", {
        name: OCR_CLEAN_LABEL,
      });
      fireEvent.click(clean);
      if (proven) expect(clean).toBeChecked();
      else expect(clean).not.toBeChecked();
      fireEvent.click(screen.getByRole("button", { name: button }));
      await waitFor(() => expect(net.sent).toHaveLength(1));
      if (proven)
        expect(net.sent[0]).toMatchObject({ ocr: true, cleanScan: true });
      else expect(net.sent[0]).not.toHaveProperty("cleanScan");
    },
  );

  it("Redo existing OCR travels on its own", async () => {
    const net = stubNetwork(true);
    await addFile();
    fireEvent.click(
      screen.getByRole("checkbox", { name: /recognise text in scans/i }),
    );
    fireEvent.click(
      await screen.findByRole("checkbox", { name: /^Redo existing OCR/ }),
    );
    const straighten = screen.getByRole("checkbox", {
      name: "Straighten crooked pages",
    });
    expect(straighten).toHaveAttribute("aria-disabled", "true");
    // The guard, not only the attribute (review, 2026-11-08): a click on the
    // waiting box does not tick it, and nothing extra travels.
    fireEvent.click(straighten);
    expect(straighten).not.toBeChecked();
    fireEvent.click(screen.getByRole("button", { name: /export docx/i }));
    await screen.findByText("Your DOCX file is ready.");
    expect(net.sent[0]).toMatchObject({ ocr: true, redoOcr: true });
    expect(net.sent[0]).not.toHaveProperty("deskew");
  });

  it("each of Straighten and Redo says why it waits for the other, and is named by its label alone", async () => {
    stubNetwork(true);
    await addFile();
    fireEvent.click(
      screen.getByRole("checkbox", { name: /recognise text in scans/i }),
    );
    const redo = await screen.findByRole("checkbox", {
      name: "Redo existing OCR",
    });
    const straighten = screen.getByRole("checkbox", {
      name: "Straighten crooked pages",
    });
    expect(redo).toHaveAccessibleDescription(
      /Not with Straighten crooked pages\./,
    );
    expect(straighten).toHaveAccessibleDescription(
      /Not with Redo existing OCR\./,
    );
  });

  it("Redo says exactly which old text it replaces and which it keeps (2026-11-08)", async () => {
    // Until then the hint said "that text is removed", and production kept
    // a stale layer beside the scan's words (REDO_OCR_LAYER_OUTCOMES).
    stubNetwork(true);
    await addFile();
    fireEvent.click(
      screen.getByRole("checkbox", { name: /recognise text in scans/i }),
    );
    const redo = await screen.findByRole("checkbox", {
      name: "Redo existing OCR",
    });
    expect(redo).toHaveAccessibleDescription(
      expect.stringContaining(REDO_OCR_SCOPE),
    );
    expect(redo).not.toHaveAccessibleDescription(/that text is removed/);
  });
});

/**
 * Audit extract-tables#3 (2026-11-08): the same switch on Extract Tables.
 * Until then a scan failed with "Run OCR PDF first" and the visitor went to
 * OCR PDF and back.
 */
describe("Extract Tables: Recognise text in scans (OCR)", () => {
  it("control: off by default — no options travel and OCR never runs", async () => {
    const net = stubNetwork(true, "extract-tables");
    await addFile("extract-tables");
    fireEvent.click(screen.getByRole("button", { name: /extract tables/i }));
    await waitFor(() => expect(net.sent).toHaveLength(1));
    expect(net.sent[0]).toEqual({});
    expect(net.ocrAsked).toEqual([]);
  });

  it("on: the chosen languages and a page choice travel, and the ZIP's CSV holds the recognised table", async () => {
    const net = stubNetwork(true, "extract-tables");
    await addFile("extract-tables");
    fireEvent.click(
      screen.getByRole("checkbox", { name: /recognise text in scans/i }),
    );
    await screen.findByRole("group", { name: "OCR languages" });
    fireEvent.click(screen.getByRole("button", { name: "German" }));
    fireEvent.click(
      screen.getByRole("checkbox", { name: /^Turn pages upright/ }),
    );
    fireEvent.click(screen.getByRole("button", { name: /extract tables/i }));
    await screen.findAllByText(/Your tables are ready/);
    expect(net.sent[0]).toMatchObject({ ocr: true, rotatePages: true });
    expect((net.sent[0] as { languages: string[] }).languages).toContain("deu");
    expect(net.ocrAsked).toHaveLength(1);
    const zip = await JSZip.loadAsync(net.output()!);
    const csvs = Object.keys(zip.files).filter((n) => n.endsWith(".csv"));
    expect(csvs.length).toBeGreaterThan(0);
    const csv = (
      await Promise.all(csvs.map((n) => zip.file(n)!.async("string")))
    ).join("");
    expect(csv).toContain(TABLE_WORD);
  });
});
