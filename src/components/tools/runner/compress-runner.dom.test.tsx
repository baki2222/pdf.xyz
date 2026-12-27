// @vitest-environment jsdom
// @native-canvas
/**
 * The Compress runner, driven with real files and judged on what a person
 * reads and can press.
 *
 * Two defects (audit 2026-09-27), both invisible to every test that existed,
 * because none rendered this runner:
 *
 *  1. ANY encrypted PDF was refused as "password-protected" — including the
 *     common owner-password-only file (bank statements, e-invoices) that opens
 *     in every viewer with no prompt. The refusal returned before the secure
 *     worker panel mounted, so the one path that could still compress the file
 *     was hidden behind a false claim. The fixtures here are REALLY encrypted
 *     (`src/tests/encrypted-pdf.ts`), because the question is what a reader
 *     can open, and a stub /Encrypt dict opens in nothing.
 *
 *  2. The "lossless, no quality lost" repack re-serialises the whole file,
 *     which invalidates every digital signature in it, and nothing looked.
 *     The fixtures carry a real /ByteRange (`src/tests/signed-pdf.ts`).
 *
 * No module is mocked (see `src/tests/mock-isolation.test.ts`). The worker
 * status endpoint is the one network call; it is answered at `fetch`.
 */
import type { ReactNode } from "react";
import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { PDFDocument, PDFName, StandardFonts } from "pdf-lib";
import { removedLine } from "@/lib/pdf/compress-cleanup";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AppRouterContext } from "next/dist/shared/lib/app-router-context.shared-runtime";
import {
  __setHandoffStoreForTests,
  claimHandoff,
  HandoffStore,
  MemoryHandoffBackend,
} from "@/lib/handoff";
import { takeCarriedHandoff } from "@/lib/handoff/carry";
import { continueTargetsFor } from "@/lib/intent/next-steps";
import {
  analyzePdf,
  IMAGE_HEAVY_SHARE,
  LOSSLESS_MIN_RATIO,
} from "@/lib/pdf/analyze";
import { getToolBySlug, tools } from "@/lib/tools";
import compressContent from "@/lib/tools/content/compress-pdf";
import {
  DEFAULT_IMAGE_QUALITY,
  IMAGE_QUALITY_HINT,
  IMAGE_QUALITY_LABELS,
  IMAGE_QUALITY_LEVELS,
  imageQualityNotApplied,
} from "@/lib/pdf/compress-image-quality";
import {
  compressPictureLostMessage,
  losslessRepack,
  type NativeCompressor,
} from "@/lib/workers/compression/engine";
import { PictureLostError } from "@/lib/workers/page-pictures/lost-error";
import {
  PICTURES_KEPT_NOTE,
  PICTURES_KEPT_UNCHANGED,
} from "@/lib/pdf/pictures-kept-copy";
import { createLocalDevAdapter } from "@/lib/workers/local-dev";
import type { WorkerStatus } from "@/lib/workers/status";
import { DevWorkerStore } from "@/lib/workers/store";
import { encryptPdf } from "@/tests/encrypted-pdf";
import { LOCKED_PDF_COPY } from "@/lib/pdf/encryption";
import {
  BATCH_RESTRICTED_NOTE,
  BATCH_TARGET_NOTE,
  batchTargetAlreadyFits,
} from "@/lib/pdf/compress-batch-copy";
import { useWorkerStatus } from "../use-worker-status";
import {
  colourImagePdf,
  noisePhotoPdf,
} from "@/lib/workers/compression/colour-image-pdf";
import { makeSignedPdf } from "@/tests/signed-pdf";
import { dropSheetsLive } from "@/tests/drop-sheets-live";
import {
  CompressRunner,
  UNLOCK_TOOL_HREF,
  qualityChipTitle,
} from "./compress-runner";
import {
  DEEP_COMPRESSION_PRESETS,
  DEEP_MONO_MIN_DPI,
} from "@/lib/pdf/offered-kinds";
import { nativeArgs } from "@/lib/workers/compression/native";
import { ToolRunProvider } from "./tool-context";
import {
  PRESET_ALREADY_SMALLER_TITLE,
  TARGET_SIZE_LABELS,
  TARGET_SIZE_PRESETS,
} from "@/lib/pdf/compress-target";
import { getGuideBySlug } from "@/lib/guides";

/**
 * The timeout every wait in this file passes (CI-flake lane 3): its panels'
 * lazy chunks load cold per file in the native-canvas project, where waits have
 * outrun the 1 s default on CI (sign-runner's took 1855 ms in run 44931945692).
 *
 * CI: the wait-headroom blocks of the 5 instrumented runs (44917160721,
 * 44924793701, 44931945692, 44938151052, 44941026100) list no wait in this file
 * above 500 ms, half the 1 s default most of them ran under. Its slowest test
 * took 3701 ms (run 44081302425, a passing run, "owner-password only: says
 * RESTRICTED"; 3564 and 3119 ms in two more passing runs; 108 CI runs, passing
 * and failing, to 11-21), longer than WAIT_MS itself, so the test does not
 * bound its waits at all and only the headroom blocks do. 3 s is 6x the waits
 * seen (five samples; re-harvest before tightening), and stays below every
 * test's own timeout, so a wait that times out fails with its DOM dump.
 */
const WAIT_MS = 3_000;

const router = {
  back: () => {},
  forward: () => {},
  refresh: () => {},
  push: () => {},
  replace: () => {},
  prefetch: () => {},
  hmrRefresh: () => {},
};

const withRouter = (children: ReactNode) => (
  <AppRouterContext.Provider value={router as never}>
    {children}
  </AppRouterContext.Provider>
);

/** A worker that can run deep compression, so the run button is on screen. */
const DEEP_READY = {
  mode: "local-dev",
  localDevOnly: true,
  detail: "local dev server",
  compress: { lossless: true, deep: true, engines: ["ghostscript"] },
} as unknown as WorkerStatus;

function answerWorkerStatus(status: WorkerStatus | null = DEEP_READY) {
  vi.stubGlobal(
    "fetch",
    vi.fn(async () =>
      status
        ? new Response(JSON.stringify(status), { status: 200 })
        : new Response("", { status: 503 }),
    ),
  );
}

afterEach(() => {
  vi.unstubAllGlobals();
});

/**
 * A secure worker reached over `fetch`, running the REAL local-dev adapter: the
 * same file-soundness gate, processor registry, compression engine (with its
 * real page check) and artifact-manifest gate the async executor runs. The one
 * stand-in is the native binary, which `native` plays. Returns every body the
 * runner uploaded, so a test can compare them with the file it dropped.
 */
function answerWithLocalWorker(
  native: NativeCompressor,
  /** Rewrites the created job as the browser receives it (an older worker). */
  rewriteJob?: (job: Record<string, unknown>) => Record<string, unknown>,
) {
  const store = new DevWorkerStore();
  const adapter = createLocalDevAdapter({
    store,
    compressionDeps: {
      tools: { ghostscript: true, qpdf: false, mutool: false },
      native,
    },
  });
  const uploads: Uint8Array[] = [];
  /** The `options` of every job the browser created, as it sent them. */
  const jobs: Record<string, unknown>[] = [];
  const json = (value: unknown, status = 200) =>
    new Response(JSON.stringify(value), { status });
  const reply = <T,>(
    out:
      | { ok: true; status: number; value: T }
      | { ok: false; error: { status: number; body: unknown } },
  ) =>
    out.ok
      ? json(out.value, out.status)
      : json(out.error.body, out.error.status);

  vi.stubGlobal(
    "fetch",
    vi.fn(
      async (url: string, init?: { method?: string; body?: ArrayBuffer }) => {
        const body = init?.body ? new Uint8Array(init.body) : new Uint8Array();
        const parsed = () => JSON.parse(new TextDecoder().decode(body));
        if (url === "/api/worker/status") return json(DEEP_READY);
        if (url === "/api/uploads" && init?.method === "POST") {
          return reply(await adapter.createUploadSession(parsed()));
        }
        const upload = /^\/api\/uploads\/local\/([^/]+)$/.exec(url);
        if (upload && init?.method === "PUT") {
          uploads.push(body);
          const put = store.putBytes(upload[1]!, body);
          return put.ok ? json({}) : json({ error: put.reason }, 400);
        }
        if (url === "/api/jobs" && init?.method === "POST") {
          jobs.push((parsed() as { options: Record<string, unknown> }).options);
          const created = await adapter.createJob(parsed());
          return reply(
            rewriteJob && created.ok
              ? {
                  ...created,
                  value: rewriteJob(
                    created.value as unknown as Record<string, unknown>,
                  ) as unknown as typeof created.value,
                }
              : created,
          );
        }
        const artifact = /^\/api\/artifacts\/local\/([^/]+)$/.exec(url);
        if (artifact) {
          const got = store.retrieveArtifact(artifact[1]!);
          return got.lifecycle === "live"
            ? new Response(got.artifact.bytes.slice().buffer as ArrayBuffer)
            : json({}, 404);
        }
        throw new Error(`unexpected request in test: ${url}`);
      },
    ),
  );
  return { uploads, jobs };
}

/** Text a person would read — several pages, no object streams (so the repack shrinks it). */
async function plainPdf(pages = 3): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  for (let i = 0; i < pages; i++) {
    doc.addPage([300, 300]).drawText(`Statement page ${i + 1}`, {
      x: 20,
      y: 150,
      size: 14,
      font,
    });
  }
  return doc.save({ useObjectStreams: false });
}

const asFile = (bytes: Uint8Array, name: string) =>
  new File([bytes.slice().buffer as ArrayBuffer], name, {
    type: "application/pdf",
  });

async function drop(container: HTMLElement, files: File[]) {
  await dropSheetsLive(container);
  const input = container.querySelector('input[type="file"]');
  expect(input, "the runner offers a file picker").not.toBeNull();
  fireEvent.drop(input!.closest("label")!, { dataTransfer: { files } });
}

/**
 * The runner, plus the phase of the worker status it reads, so a test can
 * wait until the status has been ANSWERED before it asserts an absence.
 */
function WithStatusPhase() {
  const { phase } = useWorkerStatus();
  return (
    <>
      <output data-testid="status-phase">{phase}</output>
      <CompressRunner />
    </>
  );
}

const WORKER_PANEL = "Deep image compression (secure server)";

describe("Compress: an encrypted PDF", { timeout: 30_000 }, () => {
  it("owner-password only: says RESTRICTED, never 'password', and keeps the worker path", async () => {
    answerWorkerStatus();
    const bytes = await encryptPdf(await plainPdf(3), {
      userPassword: "",
      ownerPassword: "owner-secret",
    });
    const { container } = render(withRouter(<CompressRunner />));
    await drop(container, [asFile(bytes, "statement.pdf")]);

    const notice = await screen.findByRole(
      "status",
      { name: /permission restrictions/i },
      { timeout: 10_000 },
    );
    expect(notice).toHaveTextContent(/opens without a password/i);
    // The claim that was false: this file has no password.
    expect(container).not.toHaveTextContent(/password-protected/i);
    expect(container).not.toHaveTextContent(/needs a password/i);
    // Unlock needs a password to submit, so it is a dead end for this file.
    expect(
      screen.queryByRole("link", { name: /unlock/i }),
      "Unlock cannot help a file with no password",
    ).toBeNull();
    // The page count came from a reader that could open it.
    expect(container).toHaveTextContent("3 pages");
    // The in-browser repack cannot rewrite it, so it is not offered…
    expect(
      screen.queryByRole("button", { name: /download optimized/i }),
    ).toBeNull();
    // …and the secure worker, which can, is mounted and runnable.
    expect(screen.getByText(WORKER_PANEL)).toBeInTheDocument();
    const run = await screen.findByRole(
      "button",
      {
        name: /compress images on our server/i,
      },
      { timeout: WAIT_MS },
    );
    expect(run).not.toHaveAttribute("aria-disabled", "true");
    // Signatures cannot be inspected in an encrypted file; say so, don't guess.
    expect(container).toHaveTextContent(
      /can.t check an encrypted file for digital signatures/i,
    );
  });

  it("owner-password only: does not promise the worker can process it", async () => {
    // The first version said the worker "opens files the way a PDF viewer
    // does" — a capability no job had shown. Until one does on the production
    // image, the notice has to leave room for the worker saying no.
    answerWorkerStatus();
    const bytes = await encryptPdf(await plainPdf(2), {
      userPassword: "",
      ownerPassword: "owner-secret",
      objectStreams: true,
    });
    const { container } = render(withRouter(<CompressRunner />));
    await drop(container, [asFile(bytes, "statement.pdf")]);
    const notice = await screen.findByRole(
      "status",
      { name: /permission restrictions/i },
      { timeout: 10_000 },
    );
    expect(notice).toHaveTextContent(
      /may not be able to process an encrypted file/i,
    );
    expect(notice).not.toHaveTextContent(/the way a PDF viewer does/i);
  });

  it("owner-password only, object streams: RUNS the worker with the file's own bytes, and a no-shrink run hands back the original — never 'unreadable'", async () => {
    // The composed chain the button stands for: runner -> upload -> local-dev
    // worker (soundness gate, processor, engine page check, manifest gate) ->
    // job -> what the person reads. The fixture has its page tree inside an
    // encrypted object stream — a modern bank statement — which pdf-lib cannot
    // count, and the engine plays Ghostscript failing to shrink a text-only
    // file. Before the engine fix this read "The compression engine produced
    // an unreadable PDF." about the person's own file.
    let engineSaw: Uint8Array | null = null;
    const { uploads } = answerWithLocalWorker(async (input) => {
      engineSaw = input;
      return input.slice();
    });
    const bytes = await encryptPdf(await plainPdf(3), {
      userPassword: "",
      ownerPassword: "owner-secret",
      objectStreams: true,
    });
    const { container } = render(withRouter(<CompressRunner />));
    await drop(container, [asFile(bytes, "statement.pdf")]);

    const run = await screen.findByRole(
      "button",
      { name: /compress images on our server/i },
      { timeout: 10_000 },
    );
    fireEvent.click(run);

    const done = await screen.findByRole(
      "group",
      { name: /finished with no size reduction/i },
      { timeout: 10_000 },
    );
    expect(done).toHaveTextContent(/couldn.t shrink this file further/i);
    expect(container).not.toHaveTextContent(/unreadable/i);
    expect(screen.queryByRole("alert")).toBeNull();

    // What went over the wire, and what the engine was handed, is the file the
    // person dropped — byte for byte, not a re-encoding of it.
    expect(uploads).toHaveLength(1);
    expect(Buffer.from(uploads[0]!).equals(Buffer.from(bytes))).toBe(true);
    expect(engineSaw, "the engine never ran").not.toBeNull();
    expect(Buffer.from(engineSaw!).equals(Buffer.from(bytes))).toBe(true);
  });

  it("user password: says it needs a password, links to a real Unlock tool, offers no worker", async () => {
    answerWorkerStatus();
    const bytes = await encryptPdf(await plainPdf(2), {
      userPassword: "open-me",
      ownerPassword: "owner-secret",
    });
    const { container } = render(withRouter(<CompressRunner />));
    await drop(container, [asFile(bytes, "locked.pdf")]);

    const alert = await screen.findByRole("alert", {}, { timeout: 10_000 });
    expect(alert).toHaveTextContent(/needs a password to open/i);
    const link = screen.getByRole("link", { name: /unlock/i });
    expect(link.getAttribute("href")).toBe(UNLOCK_TOOL_HREF);
    const slug = UNLOCK_TOOL_HREF.replace(/^\/tools\//, "");
    expect(getToolBySlug(slug)?.name).toMatch(/unlock/i);
    // Ghostscript and qpdf cannot open it without the password either.
    expect(screen.queryByText(WORKER_PANEL)).toBeNull();
  });

  it("control: an unencrypted PDF gets the analysis and the lossless download", async () => {
    answerWorkerStatus();
    const { container } = render(withRouter(<CompressRunner />));
    await drop(container, [asFile(await plainPdf(3), "plain.pdf")]);
    await screen.findByRole(
      "button",
      { name: /download optimized pdf/i },
      {
        timeout: 10_000,
      },
    );
    expect(
      screen.queryByRole("status", { name: /permission restrictions/i }),
    ).toBeNull();
    expect(screen.getByText(WORKER_PANEL)).toBeInTheDocument();
  });
});

/*
 * INVERTED 2026-10-11. Until then `./compress-runner.test.ts` held a picked
 * file's stage to `stageHoldPx`: from the commit the file arrived in, a
 * layout effect set the stage's min-height to what was left of the screen
 * below it, capped at `STAGE_HOLD_REM`. That moved the content under the
 * runner at the pick, and a file dropped, pasted or handed over opens no
 * input window, so the move was counted (page CLS 0.0567 at 1280 x 900,
 * 0.1212 at 768 x 1024). The page holds the first screen now
 * (`data-first-screen`), and the stage only grows into it.
 */
describe(
  "Compress: the stage a picked file is analysed on",
  { timeout: 30_000 },
  () => {
    it("is never held by script — no state sets its height — and grows into the panel it is drawn in", async () => {
      // A screen with room for a hold, so one would show: jsdom lays
      // nothing out, and on a screen 0 px tall the old hold computed 0
      // and set nothing either — this test would have passed against it.
      const html = document.documentElement;
      const real = Object.getOwnPropertyDescriptor(html, "clientHeight");
      Object.defineProperty(html, "clientHeight", {
        configurable: true,
        value: 900,
      });
      try {
        answerWorkerStatus();
        const { container } = render(withRouter(<CompressRunner />));
        const heights: string[] = [];
        const states = new Set<string>();
        const read = () => {
          const stage = container.querySelector<HTMLElement>(
            "[data-compress-stage]",
          );
          if (!stage) return;
          heights.push(stage.style.minHeight);
          const text = stage.textContent ?? "";
          states.add(
            stage.querySelector('[aria-label^="Analysis complete"]')
              ? "analysis"
              : text.includes("Analyzing")
                ? "analyzing"
                : text.includes("Reading")
                  ? "reading"
                  : "other",
          );
        };
        const observer = new MutationObserver(read);
        observer.observe(container, {
          subtree: true,
          childList: true,
          attributes: true,
          attributeFilter: ["style"],
        });
        await drop(container, [asFile(await plainPdf(3), "plain.pdf")]);
        await screen.findByRole(
          "button",
          { name: /download optimized pdf/i },
          { timeout: 10_000 },
        );
        read();
        observer.disconnect();
        // Health: the stage was read through the run, to the analysis.
        expect(states.has("analysis"), [...states].join(", ")).toBe(true);
        expect(heights.length).toBeGreaterThan(1);
        expect(
          heights.filter(Boolean),
          "a state of the stage set its height",
        ).toEqual([]);
        expect(
          container.querySelector("[data-compress-stage]")!.classList,
        ).toContain("grow");
      } finally {
        if (real) Object.defineProperty(html, "clientHeight", real);
        else delete (html as { clientHeight?: number }).clientHeight;
      }
    });
  },
);

describe("Compress: a digitally signed PDF", { timeout: 30_000 }, () => {
  it("warns that the signatures will break, and gates both outputs behind a confirmation", async () => {
    answerWorkerStatus();
    const { container } = render(withRouter(<CompressRunner />));
    await drop(container, [
      asFile(await makeSignedPdf({ count: 2 }), "contract.pdf"),
    ]);

    const warning = await screen.findByRole(
      "group",
      { name: /digital signatures/i },
      { timeout: 10_000 },
    );
    expect(warning).toHaveTextContent(/2 digital signatures/);
    expect(warning).toHaveTextContent(/show as invalid/i);
    // The sentence that was false for this file.
    expect(container).not.toHaveTextContent(/no quality lost/i);

    // Neither output is one click away before the person has read that.
    expect(
      screen.queryByRole("button", { name: /download optimized pdf/i }),
    ).toBeNull();
    const run = await screen.findByRole(
      "button",
      {
        name: /compress images on our server/i,
      },
      { timeout: WAIT_MS },
    );
    expect(run).toHaveAttribute("aria-disabled", "true");

    fireEvent.click(within(warning).getByRole("checkbox"));
    expect(
      screen.getByRole("button", { name: /download optimized pdf/i }),
    ).toBeInTheDocument();
    expect(run).not.toHaveAttribute("aria-disabled", "true");
  });

  it("control: an unsigned PDF keeps 'no quality lost' and needs no confirmation", async () => {
    answerWorkerStatus();
    const { container } = render(withRouter(<CompressRunner />));
    await drop(container, [asFile(await plainPdf(3), "plain.pdf")]);
    await screen.findByRole(
      "button",
      { name: /download optimized pdf/i },
      {
        timeout: 10_000,
      },
    );
    expect(container).toHaveTextContent(/no quality lost/i);
    expect(
      screen.queryByRole("group", { name: /digital signatures/i }),
    ).toBeNull();
    expect(
      await screen.findByRole(
        "button",
        {
          name: /compress images on our server/i,
        },
        { timeout: WAIT_MS },
      ),
    ).not.toHaveAttribute("aria-disabled", "true");
  });
});

/**
 * A result with nothing saved still ENDS (2026-10-17). Until then the
 * Download and the ending (receipt, Continue with) were both inside
 * `canDownload &&`, so an already-lean file's analysis ended at "Analyze
 * another file" — and a merge carried here from Merge PDF, never downloaded,
 * could go nowhere (batch C review; `e2e/continue-chain.spec.ts` drives that
 * path in a browser). Now: the file as it came in, said to be unchanged,
 * and the ending carrying it.
 */
/*
 * Audit compress-pdf#7 (2026-11-06): the headline checked "the repack saved
 * 3%" BEFORE "images are 40% of the file", so a scan that was mostly images
 * but also carried a little structural overhead got "Lossless cleanup shrank
 * this file" and nothing pointing at the step that could shrink its images.
 */
describe(
  "Compress: an image-heavy PDF the repack also trims",
  { timeout: 30_000 },
  () => {
    /** Incompressible image pixels, plus text pages without object streams. */
    async function imageHeavyTrimmablePdf(): Promise<Uint8Array> {
      const doc = await PDFDocument.load(
        await noisePhotoPdf({ px: 96, inches: 2 }),
      );
      const font = await doc.embedFont(StandardFonts.Helvetica);
      for (let i = 0; i < 12; i++) {
        doc.addPage([300, 300]).drawText(`Scan note ${i + 1}`, {
          x: 20,
          y: 150,
          size: 14,
          font,
        });
      }
      return doc.save({ useObjectStreams: false });
    }

    it("keeps the lossless headline AND says the images are the bulk of the file", async () => {
      const bytes = await imageHeavyTrimmablePdf();
      // Health check: the fixture is what the test says it is.
      const { analysis } = await analyzePdf(bytes);
      const share = analysis.imageBytes / analysis.originalBytes;
      const saved =
        (analysis.originalBytes - analysis.optimizedBytes) /
        analysis.originalBytes;
      expect(share).toBeGreaterThanOrEqual(IMAGE_HEAVY_SHARE);
      expect(saved).toBeGreaterThanOrEqual(LOSSLESS_MIN_RATIO);

      answerWorkerStatus();
      const { container } = render(withRouter(<CompressRunner />));
      await drop(container, [asFile(bytes, "scan.pdf")]);
      const headline = await screen.findByRole(
        "group",
        { name: /analysis complete/i },
        { timeout: 10_000 },
      );
      expect(
        within(headline).getByText("Lossless cleanup shrank this file"),
      ).toBeInTheDocument();
      expect(headline).toHaveTextContent(
        `About ${Math.round(share * 100)}% of this file is images. Real size wins come from downsampling them, which runs on our secure server below.`,
      );
    });

    it("the page describes the rule the panel follows", () => {
      const intro = compressContent.intro.join(" ");
      expect(intro).toContain(
        `So whenever images make up ${Math.round(IMAGE_HEAVY_SHARE * 100)}% or more of the file, the analysis points you to the optional deep image compression step, even when the repack's own saving reaches the ${Math.round(LOSSLESS_MIN_RATIO * 100)}% that earns the lossless headline.`,
      );
    });

    it("control: a text-only file the repack trims gets no image advice", async () => {
      answerWorkerStatus();
      const { container } = render(withRouter(<CompressRunner />));
      await drop(container, [asFile(await plainPdf(3), "plain.pdf")]);
      const headline = await screen.findByRole(
        "group",
        { name: /analysis complete/i },
        { timeout: 10_000 },
      );
      expect(
        within(headline).getByText("Lossless cleanup shrank this file"),
      ).toBeInTheDocument();
      expect(headline).not.toHaveTextContent(/of this file is images/);
    });
  },
);

describe("Compress: an already-lean PDF", { timeout: 30_000 }, () => {
  /**
   * Lean, and NOT the repack's own bytes. Written with object streams, as
   * the repack writes, but with a producer and creator SHORTER than the
   * site's: the repack writes "pdf.xyz" into both, so its file is a few
   * bytes LONGER — nothing saved, the analysis "already lean" — and differs
   * from the input.
   *
   * WAS (until 2026-10-17) the site's own producer and creator, so the
   * repack wrote this file back byte for byte, and the test could not tell
   * the input from the repack: Download saving `result.optimized`, and
   * Continue with carrying it, both stayed green (PR #180 review). With
   * this fixture each is red.
   */
  async function leanPdf(): Promise<Uint8Array> {
    const doc = await PDFDocument.load(await plainPdf(2));
    doc.setProducer("p");
    doc.setCreator("c");
    return doc.save({ useObjectStreams: true });
  }

  const URL_STATICS = ["createObjectURL", "revokeObjectURL"] as const;
  const original = URL_STATICS.map(
    (key) => [key, Object.getOwnPropertyDescriptor(URL, key)] as const,
  );
  afterEach(() => {
    vi.restoreAllMocks();
    __setHandoffStoreForTests(null);
    for (const [key, descriptor] of original) {
      if (descriptor) Object.defineProperty(URL, key, descriptor);
      else Reflect.deleteProperty(URL, key);
    }
  });

  it("offers the file as it came in, byte for byte and said to be unchanged, with the receipt and Continue with carrying THAT file", async () => {
    answerWorkerStatus(null);
    const bytes = await leanPdf();
    // Health: the repack is no smaller, and it is not the input — so a
    // download or a carry of the repack is told from one of the input.
    const { optimized } = await analyzePdf(bytes);
    expect(optimized.byteLength).toBeGreaterThanOrEqual(bytes.byteLength);
    expect(Buffer.from(optimized).equals(Buffer.from(bytes))).toBe(false);

    __setHandoffStoreForTests(
      new HandoffStore({ backend: new MemoryHandoffBackend() }),
    );
    const pushes: string[] = [];
    const tool = getToolBySlug("compress-pdf")!;
    const { container } = render(
      <AppRouterContext.Provider
        value={
          { ...router, push: (href: string) => pushes.push(href) } as never
        }
      >
        <ToolRunProvider
          tool={{ slug: tool.slug, name: tool.name, category: tool.category }}
          plan={continueTargetsFor(tool, tools)}
        >
          <CompressRunner />
        </ToolRunProvider>
      </AppRouterContext.Provider>,
    );
    await drop(container, [asFile(bytes, "lean.pdf")]);
    // Health: the analysis found nothing to remove.
    await screen.findByRole(
      "heading",
      { name: "This PDF is already lean" },
      { timeout: 10_000 },
    );
    expect(screen.getByText("No change")).toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: /download optimized pdf/i }),
    ).toBeNull();

    const download = screen.getByRole("button", {
      name: /download unchanged pdf/i,
    });
    // The ending: the receipt, and Continue with carrying this file.
    const rows = await screen.findByRole(
      "group",
      { name: "Continue with" },
      { timeout: 10_000 },
    );
    const links = within(rows).getAllByRole("link");
    expect(links.length).toBeGreaterThan(0);
    for (const link of links)
      expect(link).toHaveTextContent("carries lean.pdf");
    expect(container.querySelector("[data-receipt]")).not.toBeNull();

    // DOWNLOAD saves the input's bytes, under its name.
    const blobs: Blob[] = [];
    Object.defineProperty(URL, "createObjectURL", {
      configurable: true,
      writable: true,
      value: (blob: Blob) => {
        blobs.push(blob);
        return "blob:compress-lean-test";
      },
    });
    Object.defineProperty(URL, "revokeObjectURL", {
      configurable: true,
      writable: true,
      value: () => {},
    });
    const names: string[] = [];
    vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(function (
      this: HTMLAnchorElement,
    ) {
      names.push(this.download);
    });
    fireEvent.click(download);
    await waitFor(() => expect(blobs).toHaveLength(1), { timeout: WAIT_MS });
    expect(names).toEqual(["lean.pdf"]);
    const saved = new Uint8Array(await blobs[0]!.arrayBuffer());
    expect(
      Buffer.from(saved).equals(Buffer.from(bytes)),
      "the download is not the file as it came in",
    ).toBe(true);

    // CONTINUE WITH carries the input's bytes: claimed as the next tool would.
    await act(async () => {
      fireEvent.click(links[0]!);
    });
    await waitFor(() => expect(pushes).toHaveLength(1), { timeout: WAIT_MS });
    // INVERTED 2026-10-20: the address no longer carries the token (its
    // payload fetch sent it to the server's logs); the tab does.
    expect(pushes[0]).toMatch(/^\/tools\/[a-z0-9-]+$/);
    const id = takeCarriedHandoff(pushes[0]!)!;
    const record = await claimHandoff(id);
    expect(record?.files.map((f) => f.name)).toEqual(["lean.pdf"]);
    const carried = new Uint8Array(await record!.files[0]!.blob.arrayBuffer());
    expect(
      Buffer.from(carried).equals(Buffer.from(bytes)),
      "Continue with does not carry the file as it came in",
    ).toBe(true);
  });
});

describe(
  "Compress: what the repack drops (audit compress-pdf#6)",
  { timeout: 30_000 },
  () => {
    it("says how many unused objects and thumbnails it dropped, read from the run", async () => {
      answerWorkerStatus(null);
      const doc = await PDFDocument.load(await plainPdf(2));
      const ctx = doc.context;
      const thumb = ctx.register(ctx.stream(new Uint8Array(4000), {}));
      doc.getPage(0).node.set(PDFName.of("Thumb"), thumb);
      ctx.register(ctx.stream(new Uint8Array(9000), {}));
      const bytes = await doc.save({ useObjectStreams: false });
      const { container } = render(withRouter(<CompressRunner />));
      await drop(container, [asFile(bytes, "bloated.pdf")]);
      expect(
        await screen.findByText(
          // One orphan and one thumbnail. Until the review of 36048d58 this
          // read { unreferenced: 2 }: the thumbnail's stream counted twice.
          removedLine({ thumbnails: 1, unreferenced: 1 })!,
          {},
          { timeout: 10_000 },
        ),
      ).toBeVisible();
    });

    it("control: a file with nothing to drop gets no such line", async () => {
      answerWorkerStatus(null);
      const { container } = render(withRouter(<CompressRunner />));
      await drop(container, [asFile(await plainPdf(2), "plain.pdf")]);
      await screen.findByRole(
        "group",
        { name: /analysis complete/i },
        { timeout: 10_000 },
      );
      expect(screen.queryByText(/the repack also dropped/i)).toBeNull();
    });
  },
);

describe("Compress batch", { timeout: 30_000 }, () => {
  // Batch plan: "One file keeps today's full single-file flow". Removing
  // files from a batch until one is left used to keep that file in a batch
  // of one — lossless only, labelled "Compress 1 PDF", with none of the
  // single-file analysis (review of P0b). It goes back to the single-file
  // panel, and focus goes with it rather than falling to the page.
  it("a Remove that leaves one file hands it to the single-file panel, with focus", async () => {
    answerWorkerStatus(null);
    const { container } = render(withRouter(<CompressRunner />));
    await drop(container, [
      asFile(await plainPdf(2), "a.pdf"),
      asFile(await plainPdf(2), "b.pdf"),
    ]);
    // The batch view is a lazy chunk (a skeleton until it loads); CI under
    // load took longer than findBy's 1 s default (2026-11-17, #353's run).
    const remove = await screen.findByRole(
      "button",
      { name: "Remove a.pdf" },
      { timeout: 10_000 },
    );
    remove.focus();
    fireEvent.click(remove);
    await waitFor(
      () =>
        expect(container.querySelector("[data-compress-stage]")).not.toBeNull(),
      { timeout: WAIT_MS },
    );
    expect(
      screen.queryByRole("list", { name: /files in this batch/i }),
    ).toBeNull();
    const stage = container.querySelector("[data-compress-stage]");
    expect(document.activeElement).toBe(stage);
    expect(
      await screen.findAllByText("b.pdf", {}, { timeout: WAIT_MS }),
    ).not.toHaveLength(0);
    expect(screen.queryByText("a.pdf")).toBeNull();
  });

  it("flags a signed file, keeps it out of Download all until confirmed, and names a restricted file honestly", async () => {
    answerWorkerStatus(null);
    const restricted = await encryptPdf(await plainPdf(1), {
      userPassword: "",
      ownerPassword: "owner-secret",
    });
    const { container } = render(withRouter(<CompressRunner />));
    await drop(container, [
      asFile(await plainPdf(2), "plain.pdf"),
      asFile(await makeSignedPdf(), "signed.pdf"),
      asFile(restricted, "restricted.pdf"),
    ]);
    // The scope banner no longer promises "no quality loss" unqualified.
    expect(container).not.toHaveTextContent(/no quality loss/i);

    fireEvent.click(
      await screen.findByRole(
        "button",
        { name: /compress 3 pdfs/i },
        { timeout: 10_000 },
      ),
    );
    await screen.findByText(/batch complete/i, {}, { timeout: 10_000 });

    const rows = within(
      screen.getByRole("list", { name: /files in this batch/i }),
    );
    const signedRow = rows.getByText("signed.pdf").closest("li")!;
    expect(signedRow).toHaveTextContent(
      /1 digital signature will show as invalid/i,
    );
    const restrictedRow = rows.getByText("restricted.pdf").closest("li")!;
    expect(restrictedRow).toHaveTextContent(/permission restrictions/i);
    expect(restrictedRow).not.toHaveTextContent(/password-protected/i);

    // Only the unsigned file is in the zip until the person opts the signed one in.
    expect(
      screen.getByRole("button", { name: /download all \(1\)/i }),
    ).toBeInTheDocument();
    expect(
      within(signedRow).queryByRole("button", { name: /download compressed/i }),
    ).toBeNull();
    fireEvent.click(
      screen.getByRole("checkbox", { name: /include 1 signed file/i }),
    );
    await waitFor(
      () =>
        expect(
          screen.getByRole("button", { name: /download all \(2\)/i }),
        ).toBeInTheDocument(),
      { timeout: WAIT_MS },
    );
    expect(
      within(signedRow).getByRole("button", { name: /download compressed/i }),
    ).toBeInTheDocument();
  });
});

describe(
  "Compress batch on our secure server (audit compress-pdf#5)",
  { timeout: 30_000 },
  () => {
    // Through the REAL local-dev adapter, as the single-file tests: only the
    // Ghostscript binary is played, so what each job asked for is read at
    // the engine, and what was uploaded is read at the upload.
    it("one Quality and Grayscale for every file, each uploaded and compressed in turn", async () => {
      const seen: { targetDpi: number; grayscale?: boolean }[] = [];
      const { uploads } = answerWithLocalWorker(async (_input, ctx) => {
        seen.push({
          targetDpi: ctx.options.targetDpi,
          grayscale: ctx.options.grayscale,
        });
        return colourImagePdf({ components: 1, size: 8 });
      });
      const a = await colourImagePdf({ components: 3, size: 8, pad: 90_000 });
      const b = await colourImagePdf({ components: 3, size: 8, pad: 70_000 });
      const { container } = render(withRouter(<CompressRunner />));
      await drop(container, [asFile(a, "a.pdf"), asFile(b, "b.pdf")]);

      const lossless = await screen.findByRole(
        "radio",
        {
          name: /in your browser/i,
        },
        { timeout: WAIT_MS },
      );
      expect(lossless).toBeChecked();
      fireEvent.click(
        await screen.findByRole(
          "radio",
          { name: /compress images on our server/i },
          { timeout: 10_000 },
        ),
      );
      expect(screen.getByText(/uploads each file/i)).toBeVisible();
      fireEvent.click(screen.getByRole("button", { name: "Extreme" }));
      fireEvent.click(screen.getByRole("checkbox", { name: /grayscale/i }));
      fireEvent.click(
        screen.getByRole("button", { name: /compress 2 pdfs on our server/i }),
      );
      await screen.findByText(/batch complete/i, {}, { timeout: 10_000 });

      expect(seen).toEqual([
        { targetDpi: 72, grayscale: true },
        { targetDpi: 72, grayscale: true },
      ]);
      // Each file went up as it was dropped, one job each.
      expect(uploads.map((u) => u.byteLength)).toEqual([
        a.byteLength,
        b.byteLength,
      ]);
      expect(
        screen.getByRole("button", { name: /download all \(2\)/i }),
      ).toBeInTheDocument();
      const rows = within(
        screen.getByRole("list", { name: /files in this batch/i }),
      );
      expect(
        rows.getByRole("button", { name: /download compressed a\.pdf/i }),
      ).toBeInTheDocument();
    });

    // Until 2026-12-27 such a row read "−0 B (0%)".
    it("a gray file that is not smaller says so in its row, and is there to download", async () => {
      const gray = await colourImagePdf({ components: 1, size: 24, pad: 8192 });
      answerWithLocalWorker(async () => gray);
      const { container } = render(withRouter(<CompressRunner />));
      const input = await colourImagePdf({ components: 3, size: 8 });
      expect(gray.byteLength).toBeGreaterThan(input.byteLength);
      await drop(container, [asFile(input, "a.pdf"), asFile(input, "b.pdf")]);
      fireEvent.click(
        await screen.findByRole(
          "radio",
          { name: /compress images on our server/i },
          { timeout: WAIT_MS },
        ),
      );
      fireEvent.click(screen.getByRole("checkbox", { name: /grayscale/i }));
      fireEvent.click(
        screen.getByRole("button", { name: /compress 2 pdfs on our server/i }),
      );
      await screen.findByText(/batch complete/i, {}, { timeout: 10_000 });
      expect(
        screen.getAllByText(/^Converted to grayscale, not smaller · \d/),
      ).toHaveLength(2);
      expect(document.body.textContent).not.toContain("−0 B");
      expect(
        screen.getByRole("button", { name: /download compressed a\.pdf/i }),
      ).toBeInTheDocument();
    });

    // Review of cb0eb82e: the deep batch uploaded every file without reading
    // its lock first. Ghostscript writes an unencrypted copy, so a restricted
    // file came back with its author's restrictions lifted, no owner password
    // given and no warning shown; a file that needs a password to open went
    // up for nothing. Both are now refused in the browser, as the lossless
    // batch refuses them, and nothing of theirs is uploaded.
    it("a locked file is refused in the browser and never uploaded; the plain file still runs", async () => {
      const { uploads } = answerWithLocalWorker(async () =>
        colourImagePdf({ components: 3, size: 8 }),
      );
      const plain = await colourImagePdf({
        components: 3,
        size: 8,
        pad: 60_000,
      });
      const restricted = await encryptPdf(await plainPdf(1), {
        userPassword: "",
        ownerPassword: "owner-secret",
      });
      const needsPassword = await encryptPdf(await plainPdf(1), {
        userPassword: "user-secret",
        ownerPassword: "owner-secret",
      });
      const { container } = render(withRouter(<CompressRunner />));
      await drop(container, [
        asFile(plain, "plain.pdf"),
        asFile(restricted, "restricted.pdf"),
        asFile(needsPassword, "locked.pdf"),
      ]);
      fireEvent.click(
        await screen.findByRole(
          "radio",
          { name: /compress images on our server/i },
          { timeout: 10_000 },
        ),
      );
      fireEvent.click(
        screen.getByRole("button", { name: /compress 3 pdfs on our server/i }),
      );
      await screen.findByText(/batch complete/i, {}, { timeout: 10_000 });

      // Only the plain file went up.
      expect(uploads).toHaveLength(1);
      expect(Buffer.from(uploads[0]!).equals(Buffer.from(plain))).toBe(true);
      const rows = within(
        screen.getByRole("list", { name: /files in this batch/i }),
      );
      const restrictedRow = rows.getByText("restricted.pdf").closest("li")!;
      expect(restrictedRow).toHaveTextContent(LOCKED_PDF_COPY.restricted);
      expect(restrictedRow).toHaveTextContent(BATCH_RESTRICTED_NOTE);
      expect(
        within(restrictedRow).queryByRole("button", {
          name: /download compressed/i,
        }),
      ).toBeNull();
      const lockedRow = rows.getByText("locked.pdf").closest("li")!;
      expect(lockedRow).toHaveTextContent(LOCKED_PDF_COPY["password-required"]);
      // The page says the same: until this review its FAQ said a batch on
      // our server "sends it there like any other file".
      const faq = compressContent.faqs.map((f) => f.a).join(" ");
      expect(faq).toContain(
        "both kinds fail in your browser before anything of them is uploaded",
      );
      expect(faq).not.toContain("like any other file");
    });

    it("the lossless batch stays the default and uploads nothing", async () => {
      const { uploads } = answerWithLocalWorker(async () =>
        colourImagePdf({ components: 3, size: 8 }),
      );
      const { container } = render(withRouter(<CompressRunner />));
      await drop(container, [
        asFile(await plainPdf(2), "one.pdf"),
        asFile(await plainPdf(3), "two.pdf"),
      ]);
      // The server option is offered (the worker is up)…
      await screen.findByRole(
        "radio",
        { name: /compress images on our server/i },
        { timeout: 10_000 },
      );
      fireEvent.click(
        screen.getByRole("button", { name: /^compress 2 pdfs$/i }),
      );
      await screen.findByText(/batch complete/i, {}, { timeout: 10_000 });
      // …and not taken unless chosen.
      expect(uploads).toHaveLength(0);
    });

    it("with no secure server, the batch offers only the lossless repack", async () => {
      answerWorkerStatus(null);
      const { container } = render(withRouter(<WithStatusPhase />));
      await drop(container, [
        asFile(await plainPdf(2), "one.pdf"),
        asFile(await plainPdf(3), "two.pdf"),
      ]);
      await screen.findByRole(
        "button",
        { name: /^compress 2 pdfs$/i },
        { timeout: WAIT_MS },
      );
      // First the status has to have been answered (the 503 is an error),
      // or the absence below is only "not loaded yet".
      expect(
        await screen.findByTestId("status-phase", {}, { timeout: 10_000 }),
      ).toBeInTheDocument();
      await waitFor(
        () =>
          expect(screen.getByTestId("status-phase")).toHaveTextContent("error"),
        { timeout: WAIT_MS },
      );
      expect(
        screen.queryByRole("radio", { name: /compress images on our server/i }),
      ).toBeNull();
    });

    // Review of cb0eb82e: the test above passed with the batch's gate
    // replaced by `true`, because a 503 hides the radio before the gate is
    // asked, and its wait passed on the first tick. Here the status LOADS
    // (200) and says the server cannot take the jobs, so only the gate
    // (canRunDeepCompression) can keep the radio away.
    it.each([
      [
        "local dev without native compression",
        {
          ...DEEP_READY,
          compress: { lossless: true, deep: false, engines: [] },
        },
      ],
      [
        "a deployed worker that is not drainable",
        {
          mode: "deployed",
          localDevOnly: false,
          providers: { storage: { ready: true }, queue: { ready: true } },
          daemon: { drainable: false },
          compress: { lossless: true, deep: false, engines: [] },
        },
      ],
    ])(
      "a loaded status that cannot take the jobs (%s) offers no server option",
      async (_name, status) => {
        answerWorkerStatus(status as unknown as WorkerStatus);
        const { container } = render(withRouter(<WithStatusPhase />));
        await drop(container, [
          asFile(await plainPdf(2), "one.pdf"),
          asFile(await plainPdf(3), "two.pdf"),
        ]);
        await screen.findByRole(
          "button",
          { name: /^compress 2 pdfs$/i },
          { timeout: WAIT_MS },
        );
        await waitFor(
          () =>
            expect(screen.getByTestId("status-phase")).toHaveTextContent(
              "ready",
            ),
          { timeout: 10_000 },
        );
        expect(
          screen.queryByRole("radio", {
            name: /compress images on our server/i,
          }),
        ).toBeNull();
      },
    );
  },
);

describe(
  "Compress: Extreme and Grayscale on our secure server",
  { timeout: 30_000 },
  () => {
    // Through the REAL local-dev adapter (job-option parser, processor,
    // engine with its grayscale gate) — only the Ghostscript binary is played.
    async function runGray(engineOutput: Uint8Array) {
      const seen: { targetDpi?: number; grayscale?: boolean }[] = [];
      answerWithLocalWorker(async (_input, ctx) => {
        seen.push({
          targetDpi: ctx.options.targetDpi,
          grayscale: ctx.options.grayscale,
        });
        return engineOutput;
      });
      const input = await colourImagePdf({ components: 3, size: 24 });
      const { container } = render(withRouter(<CompressRunner />));
      await drop(container, [asFile(input, "photo.pdf")]);
      const run = await screen.findByRole(
        "button",
        { name: /compress images on our server/i },
        { timeout: 10_000 },
      );
      fireEvent.click(screen.getByRole("button", { name: "Extreme" }));
      fireEvent.click(screen.getByRole("checkbox", { name: /grayscale/i }));
      fireEvent.click(run);
      return { seen, input, container };
    }

    it("sends 72 DPI and grayscale to the engine, and a gray file that is NOT smaller still downloads", async () => {
      const gray = await colourImagePdf({ components: 1, size: 24, pad: 8192 });
      const { seen, input } = await runGray(gray);
      const card = await screen.findByText(
        /converted this file to grayscale/i,
        {},
        { timeout: 10_000 },
      );
      expect(gray.byteLength).toBeGreaterThan(input.byteLength);
      expect(card).toHaveTextContent(/did not get smaller/i);
      expect(seen).toEqual([{ targetDpi: 72, grayscale: true }]);
      expect(
        screen.getByRole("button", { name: /download compressed pdf/i }),
      ).toBeInTheDocument();
      // The no-gain note says the ORIGINAL came back; it must not show here.
      expect(
        screen.queryByRole("group", { name: /no size reduction/i }),
      ).toBeNull();
    });

    it("an engine that kept the colour is refused, with no download", async () => {
      const colour = await colourImagePdf({ components: 3, size: 8 });
      await runGray(colour);
      await screen.findByText(
        /did not convert this file to grayscale/i,
        {},
        { timeout: 10_000 },
      );
      expect(
        screen.queryByRole("button", { name: /download compressed pdf/i }),
      ).toBeNull();
    });
  },
);

describe(
  "Compress: Target size on our secure server (2026-10-31)",
  { timeout: 30_000 },
  () => {
    // Through the REAL local-dev adapter — job-option parser, processor,
    // engine and its ladder, the job record's sanitizer — with only the
    // Ghostscript binary played: a file about `dpi` KB (pdf-lib writes the
    // /Subject pad as UTF-16 hex, 4 B a character), so which rung shipped is
    // readable from the size.
    const KB = 1024;
    async function runTarget(choose: (() => void) | null, gray = false) {
      const seen: { targetDpi: number; grayscale?: boolean }[] = [];
      answerWithLocalWorker(async (_input, ctx) => {
        seen.push({
          targetDpi: ctx.options.targetDpi,
          grayscale: ctx.options.grayscale,
        });
        return colourImagePdf({
          components: ctx.options.grayscale ? 1 : 3,
          size: 8,
          pad: ctx.options.targetDpi * 256,
        });
      });
      const input = await colourImagePdf({
        components: 3,
        size: 8,
        pad: (600 * KB) / 4,
      });
      const { container } = render(withRouter(<CompressRunner />));
      await drop(container, [asFile(input, "scan.pdf")]);
      const run = await screen.findByRole(
        "button",
        { name: /compress images on our server/i },
        { timeout: 10_000 },
      );
      choose?.();
      if (gray)
        fireEvent.click(screen.getByRole("checkbox", { name: /grayscale/i }));
      fireEvent.click(run);
      return { seen, input };
    }

    it("No target is the default, and its run is today's: one engine run, no target sentence", async () => {
      const { seen } = await runTarget(null);
      await screen.findByRole(
        "button",
        { name: /download compressed pdf/i },
        { timeout: 10_000 },
      );
      expect(screen.getByRole("button", { name: "No target" })).toHaveAttribute(
        "aria-pressed",
        "true",
      );
      expect(seen).toEqual([{ targetDpi: 150, grayscale: false }]);
      expect(screen.queryByText(/your .* target/i)).toBeNull();
    });

    it("200 KB: the first rung that fits ships, and the panel says it is under", async () => {
      const { seen } = await runTarget(() =>
        fireEvent.click(screen.getByRole("button", { name: "200 KB" })),
      );
      const line = await screen.findByText(
        /under your 200 KB target/,
        {},
        { timeout: 10_000 },
      );
      // Top down from Balanced: 150 (~152 KB) is the first fit, so nothing
      // below it runs. (Was [72, 150] — floor first — until the real engine
      // showed sizes are not monotonic in DPI; see target-ladder.ts.)
      expect(seen.map((s) => s.targetDpi)).toEqual([150]);
      expect(line).toHaveTextContent(
        /^Now 15\d\.\d KB — under your 200 KB target\.$/,
      );
      expect(line).toHaveAttribute("data-target-met", "true");
      expect(
        screen.getByRole("button", { name: /download compressed pdf/i }),
      ).toBeInTheDocument();
    });

    it("a custom 40 KB: not met, the smallest still downloads, and the panel says so plainly", async () => {
      const { seen } = await runTarget(() => {
        fireEvent.click(screen.getByRole("button", { name: "Custom" }));
        fireEvent.change(
          screen.getByRole("textbox", { name: /custom target size in kb/i }),
          { target: { value: "40" } },
        );
      });
      const line = await screen.findByText(
        /above your 40 KB target/,
        {},
        { timeout: 10_000 },
      );
      // Every rung runs (was [72]: the floor-first shortcut, inverted the
      // same day), and the smallest file made — 72 DPI here — is returned.
      // Since audit compress-pdf#4 (2026-11-08) the floor is followed by
      // Low and Lowest image quality at 72 DPI (was [150, 120, 96, 72]);
      // this played engine ignores the level, so 72's file is the smallest.
      expect(seen.map((s) => s.targetDpi)).toEqual([150, 120, 96, 72, 72, 72]);
      expect(line).toHaveTextContent(
        /^The smallest we could make is 7\d\.\d KB, above your 40 KB target\. Try Grayscale, or split the file\.$/,
      );
      expect(line).toHaveAttribute("data-target-met", "false");
      expect(
        screen.getByRole("button", { name: /download compressed pdf/i }),
      ).toBeInTheDocument();
    });

    it("grayscale is sent only when ticked, on every rung", async () => {
      const { seen } = await runTarget(
        () => fireEvent.click(screen.getByRole("button", { name: "100 KB" })),
        true,
      );
      await screen.findByText(/100 KB target/, {}, { timeout: 10_000 });
      expect(seen.length).toBeGreaterThan(0);
      expect(seen.every((s) => s.grayscale === true)).toBe(true);
    });

    it("a preset the file is already under cannot be chosen, and an invalid custom value holds the run", async () => {
      answerWorkerStatus(DEEP_READY);
      const small = await colourImagePdf({
        components: 3,
        size: 8,
        pad: 60_000,
      });
      const { container } = render(withRouter(<CompressRunner />));
      await drop(container, [asFile(small, "small.pdf")]);
      const run = await screen.findByRole(
        "button",
        { name: /compress images on our server/i },
        { timeout: 10_000 },
      );
      expect(small.byteLength).toBeLessThan(500 * KB);
      expect(screen.getByRole("button", { name: "500 KB" })).toHaveAttribute(
        "aria-disabled",
        "true",
      );
      // Control: a preset under the file is offered.
      expect(
        screen.getByRole("button", { name: "100 KB" }),
      ).not.toHaveAttribute("aria-disabled");
      fireEvent.click(screen.getByRole("button", { name: "Custom" }));
      fireEvent.change(
        screen.getByRole("textbox", { name: /custom target size in kb/i }),
        { target: { value: "5" } },
      );
      expect(
        screen.getByText(/enter a whole number of kb from 20/i),
      ).toBeVisible();
      expect(run).toHaveAttribute("aria-disabled", "true");
    });
  },
);

describe(
  "Compress: Image quality under Advanced (audit compress-pdf#4)",
  { timeout: 30_000 },
  () => {
    // Through the REAL local-dev adapter — parser, planner, engine, ladder —
    // with only the Ghostscript binary played, so what reaches the engine is
    // read at the engine.
    async function runWith(
      choose: () => void,
      rewriteJob?: Parameters<typeof answerWithLocalWorker>[1],
    ) {
      const seen: { targetDpi: number; imageQuality?: string }[] = [];
      answerWithLocalWorker(async (_input, ctx) => {
        seen.push({
          targetDpi: ctx.options.targetDpi,
          ...(ctx.options.imageQuality
            ? { imageQuality: ctx.options.imageQuality }
            : {}),
        });
        return colourImagePdf({ components: 3, size: 8 });
      }, rewriteJob);
      const input = await colourImagePdf({
        components: 3,
        size: 8,
        pad: 200_000,
      });
      const { container } = render(withRouter(<CompressRunner />));
      await drop(container, [asFile(input, "scan.pdf")]);
      const run = await screen.findByRole(
        "button",
        { name: /compress images on our server/i },
        { timeout: 10_000 },
      );
      choose();
      fireEvent.click(run);
      await screen.findByRole(
        "button",
        { name: /download compressed pdf/i },
        { timeout: 10_000 },
      );
      return seen;
    }

    it("is closed by default, Medium is chosen, and a default run sends no level", async () => {
      const seen = await runWith(() => {
        const toggle = screen.getByRole("button", {
          name: IMAGE_QUALITY_LABELS.disclosure,
        });
        expect(toggle).toHaveAttribute("aria-expanded", "false");
      });
      expect(seen).toEqual([{ targetDpi: 150 }]);
    });

    it("Advanced opens Image quality; Low reaches the engine", async () => {
      const seen = await runWith(() => {
        fireEvent.click(
          screen.getByRole("button", { name: IMAGE_QUALITY_LABELS.disclosure }),
        );
        const group = screen.getByRole("group", {
          name: IMAGE_QUALITY_LABELS.heading,
        });
        const chips = within(group).getAllByRole("button");
        expect(chips.map((c) => c.textContent)).toEqual(
          IMAGE_QUALITY_LEVELS.map((l) => l.label),
        );
        expect(
          within(group).getByRole("button", { name: "Medium" }),
        ).toHaveAttribute("aria-pressed", "true");
        expect(screen.getByText(IMAGE_QUALITY_HINT)).toBeVisible();
        fireEvent.click(within(group).getByRole("button", { name: "Low" }));
      });
      expect(seen).toEqual([{ targetDpi: 150, imageQuality: "low" }]);
      // This worker read the level, and its record says so: no warning.
      expect(screen.queryByText(imageQualityNotApplied("low"))).toBeNull();
    });

    it("a worker that did not read the level (an older image) is named, not passed off as Low", async () => {
      const pickLow = () => {
        fireEvent.click(
          screen.getByRole("button", { name: IMAGE_QUALITY_LABELS.disclosure }),
        );
        fireEvent.click(screen.getByRole("button", { name: "Low" }));
      };
      // The record as an image older than the option writes it.
      await runWith(pickLow, (job) => {
        const results = job.results as {
          compression: Record<string, unknown>;
        };
        const { imageQuality: _drop, ...compression } = results.compression;
        void _drop;
        return { ...job, results: { ...results, compression } };
      });
      expect(screen.getByText(imageQualityNotApplied("low"))).toBeVisible();
    });
  },
);

describe(
  "Compress: a picture the engine left out (2026-12-27)",
  { timeout: 30_000 },
  () => {
    // Through the REAL local-dev adapter: the engine takes the lossless file,
    // the processor writes the record, and the panel reads it. Only the
    // Ghostscript step is played, by what it throws for a lost picture.
    const lost: NativeCompressor = async () => {
      throw new PictureLostError(1);
    };
    // The lossless step writes the time into the file, and another second
    // packs to a byte or two more or less: a file that no repack makes smaller
    // is one only while the clock stands still.
    beforeEach(() => {
      vi.useFakeTimers({
        toFake: ["Date"],
        now: new Date("2026-12-27T09:00:00Z"),
      });
    });
    afterEach(() => {
      vi.useRealTimers();
    });
    async function run(files: File[], button: RegExp, gray = false, by = lost) {
      answerWithLocalWorker(by);
      const { container } = render(withRouter(<CompressRunner />));
      await drop(container, files);
      if (files.length > 1)
        fireEvent.click(
          await screen.findByRole(
            "radio",
            { name: /compress images on our server/i },
            { timeout: 10_000 },
          ),
        );
      const start = await screen.findByRole(
        "button",
        { name: button },
        { timeout: 10_000 },
      );
      if (gray)
        fireEvent.click(screen.getByRole("checkbox", { name: /grayscale/i }));
      fireEvent.click(start);
    }
    const loose = () =>
      colourImagePdf({ components: 3, size: 8, pad: 200_000 });
    /** One that another repack makes no smaller. */
    const packed = async (from = loose()) => {
      let file = await losslessRepack(await from);
      for (;;) {
        const next = await losslessRepack(file);
        if (next.length >= file.length) return file;
        file = next;
      }
    };

    it("the lossless file is offered, and the panel says why it is not smaller still", async () => {
      await run(
        [asFile(await loose(), "scan.pdf")],
        /compress images on our server/i,
      );
      expect(
        await screen.findByRole(
          "button",
          { name: /download compressed pdf/i },
          { timeout: 10_000 },
        ),
      ).toBeInTheDocument();
      expect(screen.getByText(PICTURES_KEPT_NOTE)).toBeVisible();
    });

    it("Grayscale is refused with the page, and nothing to download", async () => {
      await run(
        [asFile(await loose(), "scan.pdf")],
        /compress images on our server/i,
        true,
      );
      expect(
        await screen.findByText(
          compressPictureLostMessage(1, true),
          { exact: false },
          { timeout: 10_000 },
        ),
      ).toBeVisible();
      expect(
        screen.queryByRole("button", { name: /download compressed pdf/i }),
      ).toBeNull();
    });

    it("each row of a batch says it too, also where nothing got smaller", async () => {
      const tight = await packed();
      await run(
        [asFile(await loose(), "loose.pdf"), asFile(tight, "tight.pdf")],
        /compress 2 pdfs on our server/i,
      );
      await screen.findByText(/batch complete/i, {}, { timeout: 10_000 });
      const rows = screen.getByRole("list", { name: /files in this batch/i });
      const row = (name: string) => within(rows).getByText(name).closest("li")!;
      expect(row("loose.pdf")).toHaveTextContent(PICTURES_KEPT_NOTE);
      expect(row("tight.pdf")).toHaveTextContent(PICTURES_KEPT_UNCHANGED);
    });

    it("a file that cannot get smaller comes back, and is not called already efficient", async () => {
      const tight = await packed();
      await run([asFile(tight, "tight.pdf")], /compress images on our server/i);
      const note = await screen.findByText(
        PICTURES_KEPT_UNCHANGED,
        { exact: false },
        { timeout: 10_000 },
      );
      expect(note).toBeVisible();
      expect(screen.queryByText(/already efficient/i)).toBeNull();
    });

    // Until 2026-12-27 a server file a few bytes smaller was offered as
    // "shrank this file by 3 B (0%)". The end mark's line feeds are those bytes.
    const shorterBy =
      (tail: number): NativeCompressor =>
      async (input) =>
        input.slice(0, input.length - tail);
    const ending = async (feeds: number, from = loose()) => {
      const tight = await packed(from);
      const file = new Uint8Array(tight.length + feeds).fill(0x0a);
      file.set(tight);
      return file;
    };

    it.each([
      [3, false],
      [2000, true],
    ])("a server file %i bytes smaller: offered %s", async (tail, offered) => {
      await run(
        [asFile(await ending(tail), "tight.pdf")],
        /compress images on our server/i,
        false,
        shorterBy(tail),
      );
      expect(
        await screen.findByText(
          offered
            ? /^Our server shrank this file by 2\.0 KB/
            : /already efficient/i,
          {},
          { timeout: 10_000 },
        ),
      ).toBeVisible();
      expect(
        screen.queryAllByRole("button", { name: /download compressed pdf/i }),
      ).toHaveLength(offered ? 1 : 0);
    });

    /** 400 KB that nothing packs smaller. */
    const bulky = async () => {
      const doc = await PDFDocument.load(await loose());
      const noise = new Uint8Array(400_000);
      let v = 1;
      for (let i = 0; i < noise.length; i++)
        noise[i] = (v = (v * 48_271) % 2_147_483_647) >> 8;
      await doc.attach(noise, "noise.bin");
      return doc.save();
    };

    it("a small share of a large file is under 1%, not 0%", async () => {
      await run(
        [asFile(await ending(2000, bulky()), "large.pdf")],
        /compress images on our server/i,
        false,
        shorterBy(2000),
      );
      expect(
        await screen.findByText(
          /^Our server shrank this file by 2\.0 KB \(under 1%\)/,
          {},
          { timeout: 10_000 },
        ),
      ).toBeVisible();
      expect(document.body.textContent).not.toMatch(/\b0%/);
    });

    it("the rows of a batch are judged the same way", async () => {
      const names = ["a.pdf", "b.pdf"];
      await run(
        [
          asFile(await ending(3), names[0]!),
          asFile(await ending(3), names[1]!),
        ],
        /compress 2 pdfs on our server/i,
        false,
        shorterBy(3),
      );
      await screen.findByText(/batch complete/i, {}, { timeout: 10_000 });
      expect(
        screen.getAllByText("Nothing came out smaller — your file, unchanged"),
      ).toHaveLength(2);
    });
  },
);

// Review of audit compress-pdf#3 (2026-11-07): each Quality chip's title said
// `${dpi} DPI`, as if every image went there. Ghostscript keeps black-and-white
// images at DEEP_MONO_MIN_DPI or more, so the title names both.
describe("Quality chip titles say what the engine is sent", () => {
  it("names the colour/gray DPI and the black-and-white floor nativeArgs sends", () => {
    // Health check: there are levels to title.
    expect(DEEP_COMPRESSION_PRESETS.length).toBeGreaterThan(0);
    for (const { dpi } of DEEP_COMPRESSION_PRESETS) {
      const args = nativeArgs("ghostscript", "gs", "/i", "/o", dpi).args;
      const sent = (flag: string) =>
        args.find((a) => a.startsWith(`-d${flag}=`))?.split("=")[1];
      expect(sent("ColorImageResolution")).toBe(String(dpi));
      expect(sent("GrayImageResolution")).toBe(String(dpi));
      const title = qualityChipTitle(dpi);
      expect(title).toBe(
        `Colour and gray images: ${dpi} DPI. Black-and-white images: ${sent("MonoImageResolution")} DPI.`,
      );
    }
    // Positive control: at the lowest level the two numbers differ.
    const lowest = Math.min(...DEEP_COMPRESSION_PRESETS.map((p) => p.dpi));
    expect(qualityChipTitle(lowest)).toContain(`${DEEP_MONO_MIN_DPI} DPI`);
    expect(lowest).toBeLessThan(DEEP_MONO_MIN_DPI);
  });
});

/**
 * A size guide's `?size=` link (audit #2, 2026-11-17). The Compress size
 * guide's table links here with a size set "once you add a file, as long as
 * our server is available and your file is not already under it". The panel
 * mounts only after a file is added and the server is confirmed, so
 * that is when the link is read; it never sets a size the reader could not
 * have chosen, and never one the Custom box would warn about.
 */
describe("Compress: a size guide's ?size= link", { timeout: 30_000 }, () => {
  const KB = 1024;
  const at = (search: string) =>
    window.history.replaceState({}, "", `/tools/compress-pdf${search}`);
  afterEach(() => at(""));

  /** A PDF of about `kb` KB, without object streams so the pad stays its size. */
  async function pdfOfAbout(kb: number): Promise<Uint8Array> {
    const doc = await PDFDocument.create();
    doc.addPage([200, 200]);
    doc.setSubject("x".repeat((kb * KB) / 4));
    return doc.save({ useObjectStreams: false });
  }

  async function open(search: string, kb: number) {
    at(search);
    answerWorkerStatus();
    const { container } = render(withRouter(<CompressRunner />));
    const bytes = kb > 0 ? await pdfOfAbout(kb) : await plainPdf();
    await drop(container, [asFile(bytes, "scan.pdf")]);
    await screen.findByRole(
      "button",
      { name: /compress images on our server/i },
      { timeout: 10_000 },
    );
    const group = within(screen.getByRole("group", { name: "Target size" }));
    return {
      bytes,
      chip: (name: string) => group.getByRole("button", { name }),
      box: () => screen.queryByRole("textbox", { name: /custom target size/i }),
    };
  }
  const hint = () => screen.queryByText(/^Enter a whole number of KB/);

  it("?size=200kb with a bigger file: the 200 KB chip is pressed", async () => {
    const { chip } = await open("?size=200kb", 2200);
    expect(chip("200 KB")).toHaveAttribute("aria-pressed", "true");
    expect(chip("No target")).toHaveAttribute("aria-pressed", "false");
  });

  it("?size=2mb with a bigger file: Custom, the box shows 2048, no warning", async () => {
    const { chip, box } = await open("?size=2mb", 2200);
    expect(chip("Custom")).toHaveAttribute("aria-pressed", "true");
    expect(box()).toHaveValue("2048");
    expect(hint()).toBeNull();
  });

  it("?size=200kb with a file already under it: nothing set, no hint", async () => {
    const { chip, bytes } = await open("?size=200kb", 0);
    expect(bytes.byteLength).toBeLessThan(200 * KB);
    expect(chip("No target")).toHaveAttribute("aria-pressed", "true");
    expect(chip("200 KB")).toHaveAttribute("aria-pressed", "false");
    expect(hint()).toBeNull();
  });

  it("?size=2mb with a file already under it: nothing set, no box, no hint", async () => {
    const { chip, box } = await open("?size=2mb", 0);
    expect(chip("No target")).toHaveAttribute("aria-pressed", "true");
    expect(box()).toBeNull();
    expect(hint()).toBeNull();
  });

  it.each(["?size=150kb", "?size=300kb", "?size=junk", ""])(
    "%s: No target, as without a link (control)",
    async (search) => {
      const { chip } = await open(search, 2200);
      expect(chip("No target")).toHaveAttribute("aria-pressed", "true");
    },
  );

  it("the reader's click wins over the link", async () => {
    const { chip } = await open("?size=200kb", 2200);
    fireEvent.click(chip("500 KB"));
    expect(chip("500 KB")).toHaveAttribute("aria-pressed", "true");
    expect(chip("200 KB")).toHaveAttribute("aria-pressed", "false");
  });

  // The size guide says "A size your file is already under cannot be
  // chosen." This is what makes it true: every preset at or above the
  // file is disabled and titled so, and a Custom value at or above it is
  // refused with the warning, so the run waits.
  it("a size the file is already under cannot be chosen, as the guide says", async () => {
    const guide = getGuideBySlug("how-to-compress-a-pdf-to-100-kb")!;
    const sentence = "A size your file is already under cannot be chosen.";
    const text = [
      ...guide.steps,
      ...guide.sections.flatMap((s) => s.body),
    ].join(" ");
    expect(text).toContain(sentence);
    const { chip, box, bytes } = await open("", 300);
    const under = TARGET_SIZE_PRESETS.filter(
      (p) => p.bytes >= bytes.byteLength,
    );
    const over = TARGET_SIZE_PRESETS.filter((p) => p.bytes < bytes.byteLength);
    // Health check: the file sits between presets, so both sides are tested.
    expect(under.length).toBeGreaterThan(0);
    expect(over.length).toBeGreaterThan(0);
    for (const p of under) {
      expect(chip(p.label)).toHaveAttribute("aria-disabled", "true");
      expect(chip(p.label)).toHaveAttribute(
        "title",
        PRESET_ALREADY_SMALLER_TITLE,
      );
      fireEvent.click(chip(p.label));
      expect(chip(p.label)).toHaveAttribute("aria-pressed", "false");
    }
    for (const p of over)
      expect(chip(p.label)).not.toHaveAttribute("aria-disabled");
    fireEvent.click(chip("Custom"));
    fireEvent.change(box()!, {
      target: { value: String(Math.ceil(bytes.byteLength / KB)) },
    });
    expect(hint()).not.toBeNull();
  });
});

describe(
  "Compress batch on our secure server: Target size and Image quality (audit backlog #15)",
  { timeout: 30_000 },
  () => {
    // Until this, a deep batch offered only Quality and Grayscale, though the
    // single-file panel and the worker both took a target and a JPEG level.
    // Through the REAL local-dev adapter (option parser, ladder, job record),
    // with only Ghostscript played: its file is about `dpi` KB, so which rung
    // shipped is readable from the size (as the single-file target tests).
    const KB = 1024;
    const DASH = String.fromCodePoint(0x2014);
    const native: NativeCompressor = async (_input, ctx) =>
      colourImagePdf({
        components: ctx.options.grayscale ? 1 : 3,
        size: 8,
        pad: ctx.options.targetDpi * 256,
      });

    async function startDeepBatch(
      files: File[],
      rewriteJob?: Parameters<typeof answerWithLocalWorker>[1],
    ) {
      const worker = answerWithLocalWorker(native, rewriteJob);
      const { container } = render(withRouter(<CompressRunner />));
      await drop(container, files);
      fireEvent.click(
        await screen.findByRole(
          "radio",
          { name: /compress images on our server/i },
          { timeout: 10_000 },
        ),
      );
      return worker;
    }

    function pickLow() {
      fireEvent.click(
        screen.getByRole("button", { name: IMAGE_QUALITY_LABELS.disclosure }),
      );
      fireEvent.click(screen.getByRole("button", { name: "Low" }));
    }

    const rowOf = (name: string) =>
      within(screen.getByRole("list", { name: /files in this batch/i }))
        .getByText(name)
        .closest("li")!;

    const bigPdf = () =>
      colourImagePdf({ components: 3, size: 8, pad: (600 * KB) / 4 });

    it("every file is sent the level; the target only to a file it is under, and the row that already fits says so", async () => {
      const big = await bigPdf();
      const small = await colourImagePdf({
        components: 3,
        size: 8,
        pad: (150 * KB) / 4,
      });
      // Health check: the fixtures sit either side of the target.
      expect(big.byteLength).toBeGreaterThan(200 * KB);
      expect(small.byteLength).toBeLessThanOrEqual(200 * KB);
      const { jobs } = await startDeepBatch([
        asFile(big, "big.pdf"),
        asFile(small, "small.pdf"),
      ]);
      fireEvent.click(screen.getByRole("button", { name: "200 KB" }));
      expect(
        screen.getByText(BATCH_TARGET_NOTE, { exact: false }),
      ).toBeVisible();
      pickLow();
      fireEvent.click(
        screen.getByRole("button", { name: /compress 2 pdfs on our server/i }),
      );
      await screen.findByText(/batch complete/i, {}, { timeout: 10_000 });

      expect(jobs).toEqual([
        {
          profile: "deep",
          targetDpi: 150,
          targetBytes: 200 * KB,
          imageQuality: "low",
        },
        // The worker refuses a target a file already fits (`invalid_target`),
        // so it is left off this row rather than failing it.
        { profile: "deep", targetDpi: 150, imageQuality: "low" },
      ]);
      const bigLine = within(rowOf("big.pdf")).getByText(
        /under your 200 KB target/,
      );
      expect(bigLine.textContent).toMatch(
        new RegExp(`^Now 15\\d\\.\\d KB ${DASH} under your 200 KB target\\.$`),
      );
      expect(bigLine).toHaveAttribute("data-target-met", "true");
      const smallRow = rowOf("small.pdf");
      // This played worker's copy of the small file is no smaller, so the
      // file ships as it came in. Until review of 4f590499 this line pinned
      // the row "your file, unchanged · Already fits your 200 KB target, so
      // it was compressed at your Quality setting." (it was not compressed);
      // inverted, not deleted.
      expect(smallRow).toHaveTextContent(/your file, unchanged/);
      expect(smallRow).toHaveTextContent(
        batchTargetAlreadyFits(200 * KB, small.byteLength, true).text,
      );
      expect(smallRow).not.toHaveTextContent(/compressed at your Quality/);
      // Never told it met a target it was not sent.
      expect(smallRow).not.toHaveTextContent(/under your 200 KB target/);
      // This worker read the level, and its record says so: no warning.
      expect(screen.queryByText(imageQualityNotApplied("low"))).toBeNull();
    });

    it("No target and Medium are the defaults, and a default batch sends what it always did", async () => {
      const big = await bigPdf();
      // The record a default run writes: no `imageQuality`, since the worker
      // records the level only when one other than Medium was asked for.
      const records: Record<string, unknown>[] = [];
      const { jobs } = await startDeepBatch(
        [asFile(big, "a.pdf"), asFile(big, "b.pdf")],
        (job) => {
          records.push(
            (job.results as { compression: Record<string, unknown> })
              .compression,
          );
          return job;
        },
      );
      expect(screen.getByRole("button", { name: "No target" })).toHaveAttribute(
        "aria-pressed",
        "true",
      );
      expect(
        screen.getByRole("button", { name: IMAGE_QUALITY_LABELS.disclosure }),
      ).toHaveAttribute("aria-expanded", "false");
      fireEvent.click(
        screen.getByRole("button", { name: /compress 2 pdfs on our server/i }),
      );
      await screen.findByText(/batch complete/i, {}, { timeout: 10_000 });
      expect(jobs).toEqual([
        { profile: "deep", targetDpi: 150 },
        { profile: "deep", targetDpi: 150 },
      ]);
      expect(screen.queryByText(/your .* target/i)).toBeNull();
      // Health check: the records were read, and carry no level.
      expect(records.length).toBeGreaterThanOrEqual(2);
      expect(records.every((c) => !("imageQuality" in c))).toBe(true);
      // So Medium is not said to be ignored by a worker that read it.
      for (const name of ["a.pdf", "b.pdf"]) {
        const row = rowOf(name);
        expect(row).toHaveTextContent(/smaller|unchanged|KB/);
        expect(row).not.toHaveTextContent(
          imageQualityNotApplied(DEFAULT_IMAGE_QUALITY),
        );
      }
      expect(document.querySelector("li .text-warn")).toBeNull();
    });

    it("a missed target is said plainly on its row, and the smallest file still downloads", async () => {
      const big = await bigPdf();
      await startDeepBatch([asFile(big, "a.pdf"), asFile(big, "b.pdf")]);
      fireEvent.click(screen.getByRole("button", { name: "Custom" }));
      fireEvent.change(
        screen.getByRole("textbox", { name: /custom target size in kb/i }),
        { target: { value: "40" } },
      );
      fireEvent.click(
        screen.getByRole("button", { name: /compress 2 pdfs on our server/i }),
      );
      await screen.findByText(/batch complete/i, {}, { timeout: 10_000 });
      const line = within(rowOf("a.pdf")).getByText(/above your 40 KB target/);
      expect(line).toHaveTextContent(
        /^The smallest we could make is 7\d\.\d KB, above your 40 KB target\. Try Grayscale, or split the file\.$/,
      );
      expect(line).toHaveAttribute("data-target-met", "false");
      expect(
        screen.getByRole("button", { name: /download compressed a\.pdf/i }),
      ).toBeInTheDocument();
    });

    it("a missed target on a Grayscale batch does not suggest Grayscale", async () => {
      const big = await bigPdf();
      const { jobs } = await startDeepBatch([
        asFile(big, "a.pdf"),
        asFile(big, "b.pdf"),
      ]);
      fireEvent.click(screen.getByRole("button", { name: "Custom" }));
      fireEvent.change(
        screen.getByRole("textbox", { name: /custom target size in kb/i }),
        { target: { value: "40" } },
      );
      fireEvent.click(screen.getByRole("checkbox", { name: /grayscale/i }));
      fireEvent.click(
        screen.getByRole("button", { name: /compress 2 pdfs on our server/i }),
      );
      await screen.findByText(/batch complete/i, {}, { timeout: 10_000 });
      // Health check: the run was a Grayscale one.
      expect(jobs.every((o) => o.grayscale === true)).toBe(true);
      const line = within(rowOf("a.pdf")).getByText(/above your 40 KB target/);
      expect(line).toHaveTextContent(/Try splitting the file\.$/);
      expect(line).not.toHaveTextContent(/Try Grayscale/);
      expect(line).toHaveAttribute("data-target-met", "false");
    });

    it("an invalid custom size holds the run and says what to type", async () => {
      const big = await bigPdf();
      const { jobs } = await startDeepBatch([
        asFile(big, "a.pdf"),
        asFile(big, "b.pdf"),
      ]);
      fireEvent.click(screen.getByRole("button", { name: "Custom" }));
      fireEvent.change(
        screen.getByRole("textbox", { name: /custom target size in kb/i }),
        { target: { value: "5" } },
      );
      const said = screen.getAllByText(/^enter a whole number of kb/i);
      expect(said[0]).toBeVisible();
      // In plain words: the floor, and the ceiling as a size a reader knows,
      // never the engine's raw KB figure ("2,097,152" until review of
      // 4f590499, which wrapped mid-number at 375 px).
      for (const el of said) {
        expect(el.textContent).toMatch(/\b20 KB\b/);
        expect(el.textContent).toMatch(/\b2 GB\b/);
        expect(el.textContent).not.toMatch(/\d{4,}|\d,\d{3}/);
      }
      const run = screen.getByRole("button", {
        name: /compress 2 pdfs on our server/i,
      });
      expect(run).toHaveAttribute("aria-disabled", "true");
      fireEvent.click(run);
      expect(jobs).toEqual([]);
      // Control: a valid size frees it.
      fireEvent.change(
        screen.getByRole("textbox", { name: /custom target size in kb/i }),
        { target: { value: "300" } },
      );
      expect(run).not.toHaveAttribute("aria-disabled");
    });

    it("a worker that did not apply the target or the level (an older image) is named on the row", async () => {
      const big = await bigPdf();
      // The record as an image older than both options writes it.
      await startDeepBatch(
        [asFile(big, "a.pdf"), asFile(big, "b.pdf")],
        (job) => {
          const results = job.results as {
            compression: Record<string, unknown>;
          };
          const {
            imageQuality: _q,
            target: _t,
            ...compression
          } = results.compression;
          void _q;
          void _t;
          return { ...job, results: { ...results, compression } };
        },
      );
      fireEvent.click(screen.getByRole("button", { name: "200 KB" }));
      pickLow();
      fireEvent.click(
        screen.getByRole("button", { name: /compress 2 pdfs on our server/i }),
      );
      await screen.findByText(/batch complete/i, {}, { timeout: 10_000 });
      const row = rowOf("a.pdf");
      expect(row).toHaveTextContent(
        /did not apply your 200 KB target to this run/,
      );
      expect(row).toHaveTextContent(imageQualityNotApplied("low"));
      expect(row.textContent).not.toContain(`${DASH} under your 200 KB target`);
    });

    it("the page says what a deep batch offers, in the panel's own words", () => {
      const batch = compressContent.useCases!.find((u) =>
        /folder of invoices/i.test(u.title),
      )!.body;
      expect(batch).toContain(TARGET_SIZE_LABELS.heading);
      expect(batch).toContain(IMAGE_QUALITY_LABELS.heading);
      expect(batch).toContain(BATCH_TARGET_NOTE);
      // The claim this replaced: only Quality and Grayscale.
      expect(batch).not.toMatch(/one Quality and Grayscale/i);
    });
  },
);

describe(
  "Compress batch: a file that fit the target, made bigger by Grayscale (audit backlog #15)",
  { timeout: 30_000 },
  () => {
    it("is not told it still fits: the row reads the gray copy it hands back", async () => {
      const KB = 1024;
      const { jobs } = answerWithLocalWorker(async () =>
        colourImagePdf({ components: 1, size: 8, pad: (260 * KB) / 4 }),
      );
      const small = await colourImagePdf({
        components: 3,
        size: 8,
        pad: (150 * KB) / 4,
      });
      const { container } = render(withRouter(<CompressRunner />));
      await drop(container, [asFile(small, "a.pdf"), asFile(small, "b.pdf")]);
      fireEvent.click(
        await screen.findByRole(
          "radio",
          { name: /compress images on our server/i },
          { timeout: 10_000 },
        ),
      );
      fireEvent.click(screen.getByRole("button", { name: "200 KB" }));
      fireEvent.click(screen.getByRole("checkbox", { name: /grayscale/i }));
      fireEvent.click(
        screen.getByRole("button", { name: /compress 2 pdfs on our server/i }),
      );
      await screen.findByText(/batch complete/i, {}, { timeout: 10_000 });
      expect(jobs.every((o) => o.targetBytes === undefined)).toBe(true);
      expect(jobs).toHaveLength(2);
      const row = within(
        screen.getByRole("list", { name: /files in this batch/i }),
      )
        .getByText("a.pdf")
        .closest("li")!;
      const line = within(row).getByText(/grayscale copy is/);
      expect(line).toHaveAttribute("data-target-met", "false");
      expect(line).toHaveTextContent(/above it\.$/);
      expect(row).not.toHaveTextContent(/^.*Already fits/);
    });

    it("a file that fit and came back unchanged is not said to be compressed", async () => {
      const KB = 1024;
      // The server's copy is bigger, so (no Grayscale) the original ships.
      const { jobs } = answerWithLocalWorker(async () =>
        colourImagePdf({ components: 3, size: 8, pad: (260 * KB) / 4 }),
      );
      const small = await colourImagePdf({
        components: 3,
        size: 8,
        pad: (150 * KB) / 4,
      });
      expect(small.byteLength).toBeLessThanOrEqual(200 * KB);
      const { container } = render(withRouter(<CompressRunner />));
      await drop(container, [asFile(small, "a.pdf"), asFile(small, "b.pdf")]);
      fireEvent.click(
        await screen.findByRole(
          "radio",
          { name: /compress images on our server/i },
          { timeout: 10_000 },
        ),
      );
      fireEvent.click(screen.getByRole("button", { name: "200 KB" }));
      fireEvent.click(
        screen.getByRole("button", { name: /compress 2 pdfs on our server/i }),
      );
      await screen.findByText(/batch complete/i, {}, { timeout: 10_000 });
      expect(jobs).toHaveLength(2);
      expect(jobs.every((o) => o.targetBytes === undefined)).toBe(true);
      const row = within(
        screen.getByRole("list", { name: /files in this batch/i }),
      )
        .getByText("a.pdf")
        .closest("li")!;
      // Health check: this row is the kept original.
      expect(row).toHaveTextContent(/your file, unchanged/);
      const line = within(row).getByText(/200 KB target/);
      expect(line).toHaveAttribute("data-target-met", "true");
      expect(line).toHaveTextContent(/^Already fits your 200 KB target\.$/);
      expect(row).not.toHaveTextContent(/compressed/i);
    });
  },
);
