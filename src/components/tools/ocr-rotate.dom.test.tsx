// @vitest-environment jsdom
/**
 * OCR PDF's "Turn pages upright", pressed as a person presses it: the
 * panel, the REAL browser client, and the job the REAL processor registry
 * runs from the options the client sent — through the REAL native runner, so
 * the assertion is on the argv OCRmyPDF (or Tesseract) would be started
 * with. Played: the network hops, the subprocess (its argv recorded, its
 * output a minimal PDF) and the temp-file operations.
 *
 * The composed chain is the point (house rule: verify the chain, not the
 * unit): `nativeOcrArgs` emitting `--rotate-pages` is tested on its own in
 * `ocr-native.test.ts`, and that says nothing about whether ticking the box
 * gets the flag (and its threshold, without which it turned nothing in the
 * live image) to the engine. Copied in shape from `ocr-deskew.dom.test.tsx`.
 */
import { InToolPage } from "@/tests/in-tool-page";
import { afterEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { getToolBySlug } from "@/lib/tools";
import type { Job } from "@/lib/jobs/types";
import { OCR_LANGUAGE_CODES } from "@/lib/jobs/ocr";
import { sanitizeJobResults } from "@/lib/jobs/results";
import type { WorkerStatus } from "@/lib/workers/status";
import { getProviderReadiness } from "@/lib/workers/providers";
import { resolveDaemonReadiness } from "@/lib/workers/daemon/readiness";
import { resolveAiReadiness } from "@/lib/workers/ai/readiness";
import { resetTelemetry } from "@/lib/telemetry/track";
import { createProcessorRegistry } from "@/lib/workers/processor";
import {
  OCR_ROTATE_PAGES_THRESHOLD,
  createNativeOcrRunner,
  type NativeOcrFs,
} from "@/lib/workers/ocr-native";
import type { NativeOcrConfig } from "@/lib/workers/ocr-native-config";
import { readyFileInput } from "@/tests/worker-ready";
import { JPEG_30X20 } from "@/tests/jpeg-fixtures";
import { OcrWorkerPanel } from "./ocr-worker-panel";

const ocrTool = getToolBySlug("ocr-pdf")!;
const providers = getProviderReadiness("remote-configured");

const STATUS: WorkerStatus = {
  mode: "remote-configured",
  enabled: true,
  localDevOnly: false,
  detail: "A server backend is configured.",
  compress: { lossless: false, deep: false, engines: [] },
  scan: { active: false, detail: "not scanned" },
  ocr: {
    available: true,
    engine: "ocrmypdf",
    languages: [...OCR_LANGUAGE_CODES],
    detail: "OCR ready on ocrmypdf.",
  },
  security: {
    available: false,
    operations: ["protect", "unlock"],
    detail: "not here",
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

const CONFIG: NativeOcrConfig = {
  enabled: true,
  binaries: { ocrmypdf: "ocrmypdf", tesseract: "tesseract" },
  overridden: { ocrmypdf: false, tesseract: false },
  timeoutMs: 60_000,
  maxInputBytes: 10 * 1024 * 1024,
  maxOutputBytes: 10 * 1024 * 1024,
};

/** Minimal bytes that satisfy the runner's structural PDF check. */
const OUT_PDF = new TextEncoder().encode(
  `%PDF-1.7\n${"x".repeat(64)}\n%%EOF\n`,
);

const memFs: NativeOcrFs = {
  mkdtemp: async (prefix) => `${prefix}job1`,
  writeFile: async () => {},
  readFile: async () => OUT_PDF,
  rm: async () => {},
};

/** The worker: the real registry, the real native runner, a recorded exec. */
function worker() {
  const argv: { command: string; args: readonly string[] }[] = [];
  const runner = createNativeOcrRunner(CONFIG, {
    resolveOnPath: () => true,
    fs: memFs,
    countPages: async () => 1,
    exec: async (command, args) => {
      argv.push({ command, args });
    },
  });
  const registry = createProcessorRegistry({
    ocr: {
      runner,
      engines: { ocrmypdf: true, tesseract: true },
      installedLanguages: [...OCR_LANGUAGE_CODES],
    },
  });
  return { processor: registry.resolve("ocr-pdf")!, argv };
}

function stubNetwork(contentType: string) {
  const { processor, argv } = worker();
  const sent: Record<string, unknown>[] = [];
  const failures: string[] = [];
  const json = (body: unknown) => ({
    ok: true,
    status: 200,
    json: async () => body,
    arrayBuffer: async () => new ArrayBuffer(0),
  });
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init?: { body?: ArrayBuffer }) => {
      if (url === "/api/worker/status") return json(STATUS);
      if (url === "/api/uploads")
        return json({
          sessionId: "s1",
          tool: "ocr-pdf",
          slots: [
            {
              fileId: "f1",
              filename: "scan",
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
        const result = await processor.process({
          tool: "ocr-pdf",
          options: body.options,
          inputs: [
            {
              fileId: "f1",
              filename: "scan",
              contentType,
              bytes: new Uint8Array([1, 2, 3]),
            },
          ],
        });
        const base = {
          jobId: "job_1",
          tool: "ocr-pdf",
          capability: "worker",
          progress: 100,
          createdAt: "2026-11-01T00:00:00.000Z",
          updatedAt: "2026-11-01T00:00:00.000Z",
        };
        if (!result.ok) {
          failures.push(result.error.message);
          return json({ ...base, status: "failed", error: result.error });
        }
        return json({
          ...base,
          status: "completed",
          artifacts: result.artifacts.map((a, i) => ({
            artifactId: `a${i}`,
            filename: a.filename,
            contentType: a.contentType,
            bytes: a.bytes.byteLength,
            url: `/download/a${i}`,
            expiresAt: "2026-11-01T01:00:00.000Z",
          })),
          results: sanitizeJobResults(result.results),
        } as unknown as Job);
      }
      if (url.startsWith("/download/"))
        return { ...json({}), arrayBuffer: async () => OUT_PDF.slice().buffer };
      throw new Error(`unexpected fetch ${url}`);
    }),
  );
  return { sent, argv, failures };
}

async function addFile(
  name: string,
  type: string,
  bytes: Uint8Array = new Uint8Array([1, 2, 3]),
) {
  render(
    <InToolPage tool={ocrTool}>
      <OcrWorkerPanel tool={ocrTool} />
    </InToolPage>,
  );
  const input = await vi.waitFor(() => {
    const found = readyFileInput();
    if (!found) throw new Error("no file input yet");
    return found;
  });
  fireEvent.change(input, {
    target: { files: [new File([bytes.slice()], name, { type })] },
  });
  await screen.findByText(name);
}

const rotateBox = () =>
  screen.getByRole("checkbox", { name: /turn pages upright/i });
const deskewBox = () =>
  screen.getByRole("checkbox", { name: /straighten crooked pages/i });
const redoBox = () =>
  screen.getByRole("checkbox", { name: /redo existing ocr/i });
/** Run waits for the look for a signature, as a reader's press does. */
const run = async () => {
  const button = screen.getByRole("button", { name: /recognize text/i });
  await vi.waitFor(() => expect(button).not.toHaveAttribute("aria-disabled"), {
    timeout: 10_000,
  });
  fireEvent.click(button);
};

/** `--rotate-pages`, followed by the threshold flag and its value. */
function expectRotateFlags(args: readonly string[]) {
  expect(args.filter((a) => a === "--rotate-pages")).toHaveLength(1);
  const at = args.indexOf("--rotate-pages-threshold");
  expect(at).toBeGreaterThan(-1);
  expect(args[at + 1]).toBe(String(OCR_ROTATE_PAGES_THRESHOLD));
}

const jobInput = (options: Record<string, unknown>, contentType: string) => ({
  tool: "ocr-pdf",
  options,
  inputs: [
    {
      fileId: "f1",
      filename: contentType === "image/png" ? "photo.png" : "scan.pdf",
      contentType,
      bytes: new Uint8Array([1, 2, 3]),
    },
  ],
});

afterEach(() => {
  resetTelemetry();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  document.body.innerHTML = "";
});

describe("OCR PDF: Turn pages upright, panel → job → processor → argv", () => {
  it("control: off by default, and OCRmyPDF is started without --rotate-pages", async () => {
    const net = stubNetwork("application/pdf");
    await addFile("scan.pdf", "application/pdf");
    expect(rotateBox()).not.toBeChecked();
    await run();
    await screen.findByText(/OCR complete/);
    expect(net.sent).toEqual([expect.objectContaining({ rotatePages: false })]);
    expect(net.argv).toHaveLength(1);
    expect(net.argv[0]!.command).toBe("ocrmypdf");
    expect(net.argv[0]!.args.some((a) => a.startsWith("--rotate-pages"))).toBe(
      false,
    );
    // The job's own report, under the download: its own chunk since
    // 2026-12-23, so the panel has to bring it.
    expect(await screen.findByText("Recognition summary")).toBeInTheDocument();
    expect(
      screen.getByText(/^Recognized as/).textContent,
      "the summary names the language this job was sent with",
    ).toContain("English");
  });

  it("ticked: the job carries rotatePages and OCRmyPDF gets --rotate-pages with its threshold, beside --skip-text", async () => {
    const net = stubNetwork("application/pdf");
    await addFile("scan.pdf", "application/pdf");
    fireEvent.click(rotateBox());
    expect(rotateBox()).toBeChecked();
    expect(
      screen.getByText(/turn pages upright$/, { selector: "p" }),
    ).toBeInTheDocument();
    await run();
    await screen.findByText(/OCR complete/);
    expect(net.sent).toEqual([
      expect.objectContaining({ rotatePages: true, redoOcr: false }),
    ]);
    expect(net.argv).toHaveLength(1);
    const args = net.argv[0]!.args;
    expectRotateFlags(args);
    expect(args).toContain("--skip-text");
  });

  it("pairs with Redo existing OCR: neither box blocks the other, and both flags reach OCRmyPDF", async () => {
    const net = stubNetwork("application/pdf");
    await addFile("scan.pdf", "application/pdf");
    fireEvent.click(rotateBox());
    fireEvent.click(redoBox());
    expect(rotateBox()).not.toHaveAttribute("aria-disabled");
    expect(redoBox()).not.toHaveAttribute("aria-disabled");
    expect(rotateBox()).toBeChecked();
    expect(redoBox()).toBeChecked();
    await run();
    await screen.findByText(/OCR complete/);
    expect(net.sent).toEqual([
      expect.objectContaining({ rotatePages: true, redoOcr: true }),
    ]);
    expectRotateFlags(net.argv[0]!.args);
    expect(net.argv[0]!.args).toContain("--redo-ocr");
  });

  it("pairs with Straighten crooked pages: both flags reach OCRmyPDF", async () => {
    const net = stubNetwork("application/pdf");
    await addFile("scan.pdf", "application/pdf");
    fireEvent.click(deskewBox());
    fireEvent.click(rotateBox());
    expect(rotateBox()).not.toHaveAttribute("aria-disabled");
    expect(deskewBox()).toBeChecked();
    expect(rotateBox()).toBeChecked();
    await run();
    await screen.findByText(/OCR complete/);
    expect(net.sent).toEqual([
      expect.objectContaining({ rotatePages: true, deskew: true }),
    ]);
    expectRotateFlags(net.argv[0]!.args);
    expect(net.argv[0]!.args).toContain("--deskew");
  });

  // INVERTED 2026-11-22 (audit ocr-pdf#2). Until then this test pinned the
  // defect: "an image is read by Tesseract as it is: the box is off for it,
  // with the reason, and no rotation travels". A photo with the box ticked
  // now goes as a one-page PDF made in the browser, so OCRmyPDF turns it.
  it("a photo with Turn ticked is sent as a PDF made in the browser, and OCRmyPDF gets --rotate-pages", async () => {
    // The worker reads what the browser declared: a PDF.
    const net = stubNetwork("application/pdf");
    await addFile("photo.jpg", "image/jpeg", JPEG_30X20);
    expect(rotateBox()).not.toHaveAttribute("aria-disabled");
    fireEvent.click(rotateBox());
    expect(rotateBox()).toBeChecked();
    await run();
    await screen.findByText(/OCR complete/);
    const reserve = vi
      .mocked(globalThis.fetch)
      .mock.calls.find(([url]) => url === "/api/uploads")!;
    const body = JSON.parse(
      new TextDecoder().decode(reserve[1]!.body as ArrayBuffer),
    ) as { files: { contentType: string; filename: string }[] };
    expect(body.files[0]).toMatchObject({
      contentType: "application/pdf",
      filename: "photo.pdf",
    });
    expect(net.sent).toEqual([expect.objectContaining({ rotatePages: true })]);
    expect(net.argv[0]!.command).toBe("ocrmypdf");
    expectRotateFlags(net.argv[0]!.args);
  });

  it("a forged job asking an image to be turned is read as it is: Tesseract gets no rotation", async () => {
    const { processor, argv } = worker();
    const forged = await processor.process(
      jobInput({ languages: ["eng"], rotatePages: true }, "image/png"),
    );
    expect(forged.ok).toBe(true);
    await waitFor(() => expect(argv).toHaveLength(1));
    expect(argv[0]!.command).toBe("tesseract");
    expect(argv[0]!.args.some((a) => /rotate|osd|psm/i.test(a))).toBe(false);
    // Positive control: the same options on a PDF do reach OCRmyPDF.
    const pdf = await processor.process(
      jobInput({ languages: ["eng"], rotatePages: true }, "application/pdf"),
    );
    expect(pdf.ok).toBe(true);
    await waitFor(() => expect(argv).toHaveLength(2));
    expect(argv[1]!.command).toBe("ocrmypdf");
    expectRotateFlags(argv[1]!.args);
  });

  it("a forged non-boolean is refused before any engine starts", async () => {
    const { processor, argv } = worker();
    const result = await processor.process(
      jobInput({ languages: ["eng"], rotatePages: "yes" }, "application/pdf"),
    );
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.message).toMatch(/rotatePages/);
    expect(argv).toEqual([]);
  });
});
