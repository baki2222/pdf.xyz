// @vitest-environment jsdom
/**
 * OCR PDF's "Clean up noisy scans" (audit ocr-pdf#7), pressed as a person
 * presses it: the panel, the REAL browser client, and the job the REAL
 * processor registry runs through the REAL native runner, so the assertion is
 * on the argv OCRmyPDF would be started with. Played: the network hops, the
 * subprocess and the temp files. Then the language picker's search and groups
 * (audit platform#7), in the same panel.
 */
import { InToolPage } from "@/tests/in-tool-page";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { getToolBySlug } from "@/lib/tools";
import type { Job } from "@/lib/jobs/types";
import { OCR_LANGUAGE_CODES } from "@/lib/jobs/ocr";
import {
  OCR_CLEAN_HINT,
  OCR_CLEAN_LABEL,
  OCR_CLEAN_UNAVAILABLE,
} from "@/lib/jobs/ocr-clean";
import { sanitizeJobResults } from "@/lib/jobs/results";
import type { WorkerStatus } from "@/lib/workers/status";
import { getProviderReadiness } from "@/lib/workers/providers";
import { resolveDaemonReadiness } from "@/lib/workers/daemon/readiness";
import { resolveAiReadiness } from "@/lib/workers/ai/readiness";
import { resetTelemetry } from "@/lib/telemetry/track";
import { createProcessorRegistry } from "@/lib/workers/processor";
import {
  createNativeOcrRunner,
  type NativeOcrFs,
} from "@/lib/workers/ocr-native";
import type { NativeOcrConfig } from "@/lib/workers/ocr-native-config";
import { readyFileInput } from "@/tests/worker-ready";
import { PDFDocument } from "pdf-lib";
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
  ocrClean: true,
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

function stubNetwork(contentType: string, statusNow: WorkerStatus = STATUS) {
  const { processor, argv } = worker();
  const sent: Record<string, unknown>[] = [];
  const uploaded: { contentType: string | null; bytes: Uint8Array | null } = {
    contentType: null,
    bytes: null,
  };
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
      if (url === "/api/worker/status") return json(statusNow);
      if (url === "/api/uploads") {
        const reserve = JSON.parse(
          new TextDecoder().decode(init!.body as ArrayBuffer),
        ) as { files: { contentType: string }[] };
        uploaded.contentType = reserve.files[0]!.contentType;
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
      }
      if (url === "/upload/f1") {
        uploaded.bytes = new Uint8Array(init!.body as ArrayBuffer);
        return json({});
      }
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
              contentType: uploaded.contentType ?? contentType,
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
  return { sent, argv, failures, uploaded };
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

const box = (name: string | RegExp) => screen.getByRole("checkbox", { name });
const cleanBox = () => box(OCR_CLEAN_LABEL);
/** The way to white pages: Grayscale PDF, before OCR. */
const whitenFirst = () => screen.queryByText(/whitens yellow or gray paper/);
/** Run waits for the look for a signature, as a reader's press does. */
const run = async () => {
  const button = screen.getByRole("button", { name: /recognize text/i });
  await vi.waitFor(() => expect(button).not.toHaveAttribute("aria-disabled"), {
    timeout: 10_000,
  });
  fireEvent.click(button);
};

afterEach(() => {
  resetTelemetry();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  document.body.innerHTML = "";
});

describe("OCR PDF: Clean up noisy scans, panel → job → processor → argv", () => {
  it("control: off by default, the job carries no key, and OCRmyPDF is started without --clean", async () => {
    const net = stubNetwork("application/pdf");
    await addFile("scan.pdf", "application/pdf");
    expect(cleanBox()).not.toBeChecked();
    expect(cleanBox()).toHaveAccessibleDescription(OCR_CLEAN_HINT);
    expect(whitenFirst()).toBeInTheDocument();
    await run();
    await screen.findByText(/OCR complete/);
    expect(net.sent[0]).not.toHaveProperty("cleanScan");
    expect(net.argv[0]!.args.join(" ")).not.toMatch(/--clean/);
  });

  it("ticked beside Redo and Turn upright: all three reach OCRmyPDF, and never --clean-final", async () => {
    const net = stubNetwork("application/pdf");
    await addFile("scan.pdf", "application/pdf");
    fireEvent.click(cleanBox());
    fireEvent.click(box(/redo existing ocr/i));
    fireEvent.click(box(/turn pages upright/i));
    expect(cleanBox()).toBeChecked();
    expect(
      screen.getByText(/clean up noisy scans$/, { selector: "p" }),
    ).toBeInTheDocument();
    await run();
    await screen.findByText(/OCR complete/);
    expect(net.sent[0]).toMatchObject({ cleanScan: true, redoOcr: true });
    const args = net.argv[0]!.args;
    for (const flag of ["--clean", "--redo-ocr", "--rotate-pages"])
      expect(args).toContain(flag);
    expect(args).not.toContain("--clean-final");
  });

  it("beside Straighten too", async () => {
    const net = stubNetwork("application/pdf");
    await addFile("scan.pdf", "application/pdf");
    fireEvent.click(cleanBox());
    fireEvent.click(box(/straighten crooked pages/i));
    await run();
    await screen.findByText(/OCR complete/);
    expect(net.argv[0]!.args).toEqual(
      expect.arrayContaining(["--clean", "--deskew", "--skip-text"]),
    );
  });

  it("a photo with it ticked goes as a one-page PDF made here, and OCRmyPDF cleans it", async () => {
    const net = stubNetwork("image/jpeg");
    await addFile("photo.jpg", "image/jpeg", JPEG_30X20);
    // Grayscale PDF takes no photo, so it is not named to someone with one.
    expect(whitenFirst()).toBeNull();
    fireEvent.click(cleanBox());
    expect(
      await screen.findByText(/puts this photo on a PDF page/),
    ).toBeInTheDocument();
    await run();
    await screen.findByText(/OCR complete/);
    expect(net.uploaded.contentType).toBe("application/pdf");
    const doc = await PDFDocument.load(net.uploaded.bytes!);
    expect(doc.getPageCount()).toBe(1);
    expect(net.argv[0]!.command).toBe("ocrmypdf");
    expect(net.argv[0]!.args).toContain("--clean");
  });

  it.each([
    ["says no", { ...STATUS, ocrClean: false }],
    ["is older than the box", { ...STATUS, ocrClean: undefined }],
  ])(
    "a worker that %s: the box says so, cannot be ticked, and nothing travels",
    async (_name, statusNow) => {
      const net = stubNetwork("application/pdf", statusNow);
      await addFile("scan.pdf", "application/pdf");
      await waitFor(() =>
        expect(cleanBox()).toHaveAccessibleDescription(OCR_CLEAN_UNAVAILABLE),
      );
      expect(cleanBox()).toHaveAttribute("aria-disabled", "true");
      fireEvent.click(cleanBox());
      expect(cleanBox()).not.toBeChecked();
      await run();
      await screen.findByText(/OCR complete/);
      expect(net.sent[0]).not.toHaveProperty("cleanScan");
    },
  );
});

describe("the language picker: find one of many", () => {
  const group = () => screen.getByRole("group", { name: "OCR languages" });
  const chips = () =>
    within(group())
      .getAllByRole("button")
      .map((b) => b.textContent);
  const find = (value: string) =>
    fireEvent.change(
      screen.getByRole("searchbox", { name: "Find a language" }),
      { target: { value } },
    );

  it("lists every language once, under region headings", async () => {
    stubNetwork("application/pdf");
    await addFile("scan.pdf", "application/pdf");
    expect(chips()).toHaveLength(OCR_LANGUAGE_CODES.length);
    expect(new Set(chips()).size).toBe(OCR_LANGUAGE_CODES.length);
    expect(
      within(screen.getByRole("group", { name: "Europe" })).getByRole(
        "button",
        { name: "Czech" },
      ),
    ).toBeInTheDocument();
  });

  it("finds one by its own name, keeps the pick named above when it is filtered out, and sends it", async () => {
    const net = stubNetwork("application/pdf");
    await addFile("scan.pdf", "application/pdf");
    find("cestina");
    await waitFor(() => expect(chips()).toEqual(["Czech"]));
    fireEvent.click(screen.getByRole("button", { name: "Czech" }));
    find("ಕನ್ನಡ");
    expect(chips()).toEqual(["Kannada"]);
    expect(screen.getByText("Selected: English, Czech")).toBeInTheDocument();
    await run();
    await screen.findByText(/OCR complete/);
    expect(net.sent[0]!.languages).toEqual(["eng", "ces"]);
  });

  it("says so when nothing matches, and gives the list back when cleared", async () => {
    stubNetwork("application/pdf");
    await addFile("scan.pdf", "application/pdf");
    find("klingon");
    expect(within(group()).queryAllByRole("button")).toEqual([]);
    expect(
      screen.getByText("No language here matches “klingon”."),
    ).toBeInTheDocument();
    find("");
    expect(chips()).toHaveLength(OCR_LANGUAGE_CODES.length);
  });

  it("a pack the running worker lacks is shown, not offered, and a press changes nothing", async () => {
    stubNetwork("application/pdf", {
      ...STATUS,
      ocr: { ...STATUS.ocr, languages: ["eng", "deu"] },
    });
    await addFile("scan.pdf", "application/pdf");
    const czech = screen.getByRole("button", { name: "Czech" });
    await waitFor(() => expect(czech).toHaveAttribute("aria-disabled", "true"));
    fireEvent.click(czech);
    expect(czech).toHaveAttribute("aria-pressed", "false");
    expect(screen.getByText("Selected: English")).toBeInTheDocument();
  });
});
