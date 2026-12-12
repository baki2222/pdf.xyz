// @vitest-environment jsdom
// @native-canvas
/**
 * The worker batches (batch plan P3), through each page's OWN panel: the
 * module the tool page mounts (`ownPanelModules`, read from the page's
 * dispatch), two real Files on its file input, the batch's Run, and the
 * network the real job client meets (`stubJobNetwork`).
 *
 * The SET is the registration (`WORKER_BATCH_TOOLS`), and each slug's panel
 * is found from the page, never typed — so a registered tool whose panel
 * never forks to the batch fails here (CLAUDE.md: verify the composed
 * chain; loading a module is not running it). HTML to PDF is the negative
 * control: it shares EPUB to PDF's panel and stays one file at a time.
 *
 * For every registered tool, two files make:
 *   - the batch view, not the single-file panel;
 *   - exactly two jobs, each of today's exact shape (this tool, ONE input);
 *   - one telemetry outcome per file, reported by the batch's adapter; the
 *     job client's own reporting is off for a batch's attempts;
 *   - nothing written to `useWorkerJob`'s sessionStorage resume key.
 */
import { InToolPage } from "@/tests/in-tool-page";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import type { ComponentType } from "react";
import { LiveRegion, resetAnnouncer } from "@/components/a11y/live-region";
import { resetUnsavedForTests, unsavedLabels } from "@/lib/intent/unsaved";
import { WORKER_JOB_STORAGE_PREFIX } from "@/lib/workers/job-resume-key";
import { WORKER_BATCH_TOOLS, type WorkerBatchSlug } from "@/lib/batch/tools";
import { BATCH_LIMITS, overCountReason } from "@/lib/batch/limits";
import {
  WORKER_BATCH_PAUSED,
  workerBatchJobsSentence,
} from "@/lib/batch/worker-copy";
import { RATE_LIMITS } from "@/lib/jobs/types";
import { getToolBySlug } from "@/lib/tools";
import type { Tool } from "@/lib/tools/types";
import type { WorkerStatus } from "@/lib/workers/status";
import {
  configureTelemetry,
  resetTelemetry,
  type RedactedEvent,
} from "@/lib/telemetry/track";
import { enterToolPage } from "@/lib/telemetry/tool-outcome";
import { stubJobNetwork } from "@/tests/stub-job-network";
import { signedPdf } from "@/tests/signed-pdf";
import { USER_PASSWORD_PDF_BASE64 } from "@/tests/fixtures-encrypted";
import { PDFDocument } from "pdf-lib";
import { ownPanelModules } from "@/tests/tool-panel-modules";
import { observeFor } from "@/tests/time-bound";
import { BATCH_VIEW_LOADED } from "./batch-view";
import { signedSkipReason } from "./worker-batch-runner";

const READY = {
  mode: "remote-configured",
  enabled: true,
  localDevOnly: false,
  detail: "remote",
  compress: { lossless: false, deep: false, engines: [] },
  // Available, with one pack: OCR PDF's batch (batch plan P5) waits on the
  // panel's own check, as every other tool's does.
  ocr: {
    available: true,
    engine: "tesseract",
    languages: ["eng"],
    detail: "on",
  },
  scan: { active: false, detail: "not scanned" },
  security: { available: true, operations: [], detail: "qpdf" },
  providers: {
    storage: { ready: true },
    queue: { ready: true },
    processor: { ready: true },
  },
  daemon: { drainable: true, detail: "ready" },
  ai: { ready: false },
  pipeline: { verdict: "off", observed: false, drainable: false, detail: "" },
} as unknown as WorkerStatus;

const EXTENSION: Record<string, { ext: string; type: string }> = {
  PDF: { ext: "pdf", type: "application/pdf" },
  DOCX: {
    ext: "docx",
    type: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  },
  XLSX: {
    ext: "xlsx",
    type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  },
  PPTX: {
    ext: "pptx",
    type: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
  },
  EPUB: { ext: "epub", type: "application/epub+zip" },
  HTML: { ext: "html", type: "text/html" },
};

/** A file this tool takes, by its first catalogue format. */
function fileFor(tool: Tool, name: string, bytes?: Uint8Array): File {
  const format = tool.accept.find((f) => f in EXTENSION);
  if (!format) throw new Error(`${tool.slug}: no fixture for ${tool.accept}`);
  const { ext, type } = EXTENSION[format]!;
  return new File(
    [(bytes ?? new TextEncoder().encode("%PDF-1.7\n%%EOF\n")) as BlobPart],
    `${name}.${ext}`,
    { type },
  );
}

const { bySlug } = ownPanelModules();

async function panelFor(slug: string): Promise<ComponentType<{ tool: Tool }>> {
  const panel = bySlug.get(slug);
  if (!panel || panel.dispatch !== "worker")
    throw new Error(`${slug}: its page mounts no worker panel`);
  const mod = (await import(/* @vite-ignore */ panel.file)) as Record<
    string,
    ComponentType<{ tool: Tool }>
  >;
  const Panel = mod[panel.name];
  if (!Panel) throw new Error(`${panel.file} exports no ${panel.name}`);
  return Panel;
}

/**
 * Every wait here that passed none of its own: each panel's lazy chunks
 * (cold per file in the native-canvas project), Run's readiness, and the
 * effects that move focus or release the page's hold after a render.
 *
 * CI: the slowest test in this file took 1100 ms (the rate-limit test, run
 * 43629904891, a failing run; 108 CI runs, passing and failing, to 11-21);
 * the slowest wait the wait-headroom block saw, 1004 ms, is that test's end
 * message, which waits out the stub's 1 s Retry-After (run 44917160721;
 * `RESUMED_END_MS`). 3 s is 2.7x the slowest test.
 */
const WAIT_MS = 3_000;
/**
 * A batch's end message: 5 s on main, the same as vitest's 5 s default for
 * the whole test — a tie the test's own timer could win, losing the wait's
 * DOM dump. Kept; every test here now runs under 20 s, set on the describe
 * at the foot of the file, above every wait it holds.
 */
const BATCH_END_MS = 5_000;
/** The stubbed limit's `Retry-After`, in seconds (the rate-limit test). */
const RATE_LIMIT_RETRY_AFTER_S = 1;
/**
 * The end of a batch paused by that limit. The batch resumes at
 * now + Retry-After x 1000 (`worker-batch.ts`, resumeAt), so the wait is
 * the stub's pause plus ordinary work. CI: this wait took 947, 990 and
 * 1004 ms (wait-headroom, the last in run 44917160721), i.e. the 1 s pause
 * plus little; 1 s + WAIT_MS = 4 s is 4.0x that, and below the describe's
 * 20 s. A literal, so the wait-headroom reporter can read it; the
 * rate-limit test asserts it still leaves WAIT_MS beyond the stub's pause.
 */
const RESUMED_END_MS = 4_000;

let events: RedactedEvent[] = [];
let leave: () => void = () => {};
let storageWrites: string[] = [];
const originalSetItem = Storage.prototype.setItem;
beforeEach(() => {
  events = [];
  storageWrites = [];
  configureTelemetry((e) => events.push(e));
  Storage.prototype.setItem = function (key: string, value: string) {
    storageWrites.push(key);
    return originalSetItem.call(this, key, value);
  };
});
afterEach(() => {
  cleanup();
  leave();
  resetTelemetry();
  resetAnnouncer();
  resetUnsavedForTests();
  Storage.prototype.setItem = originalSetItem;
  try {
    sessionStorage.clear();
  } catch {
    // jsdom always has it; nothing to clear otherwise.
  }
  vi.unstubAllGlobals();
});

const outcomes = () =>
  events
    .map((e) => e.name)
    .filter((n) => n === "tool_completed" || n === "tool_failed");

/** Every job completes with an artifact of its own. */
function network() {
  let n = 0;
  return stubJobNetwork(READY, () => {
    n += 1;
    return {
      status: "completed",
      artifact: {
        artifact: {
          artifactId: `art_${n}`,
          filename: `out-${n}.pdf`,
          contentType: "application/pdf",
          bytes: 8,
          url: `/__art/${n}`,
          expiresAt: new Date(0).toISOString(),
        },
        bytes: new TextEncoder().encode("%PDF-out"),
      },
    };
  });
}

/**
 * A network whose n-th reservation (1-based) is refused for one second by
 * the hourly upload limit, and whose PUTs can be held.
 */
function limitedNetwork(
  script: { refuseReservation?: number; holdPut?: Promise<void> } = {},
) {
  let reservations = 0;
  let jobs = 0;
  let puts = 0;
  const json = (value: unknown, status = 200, headers = {}) =>
    new Response(JSON.stringify(value), {
      status,
      headers: { "content-type": "application/json", ...headers },
    });
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = init?.method ?? "GET";
      if (url.includes("/api/worker/status")) return json(READY);
      if (url === "/api/uploads") {
        reservations += 1;
        if (reservations === script.refuseReservation)
          return json(
            { error: { code: "rate_limited", message: "Too many." } },
            429,
            { "Retry-After": String(RATE_LIMIT_RETRY_AFTER_S) },
          );
        return json({
          slots: [
            {
              fileId: `f${reservations}`,
              url: "/__put",
              method: "PUT",
              headers: {},
            },
          ],
        });
      }
      if (url === "/__put") {
        puts += 1;
        if (script.holdPut) await script.holdPut;
        return json({});
      }
      if (url === "/api/jobs" && method === "POST") {
        jobs += 1;
        return json({
          jobId: `job_${jobs}`,
          status: "completed",
          artifacts: [
            {
              artifactId: `a${jobs}`,
              filename: `out-${jobs}.pdf`,
              contentType: "application/pdf",
              bytes: 8,
              url: `/__art/${jobs}`,
              expiresAt: new Date(0).toISOString(),
            },
          ],
        });
      }
      if (url.startsWith("/__art/")) return new Response("%PDF-out");
      throw new Error(`unexpected ${method} ${url}`);
    }),
  );
  return {
    reservations: () => reservations,
    jobs: () => jobs,
    puts: () => puts,
  };
}

async function dropTwo(slug: string, files?: File[]) {
  const tool = getToolBySlug(slug)!;
  leave = enterToolPage({ toolSlug: slug, capability: "secure-worker" });
  const Panel = await panelFor(slug);
  const view = render(
    <InToolPage tool={tool}>
      <Panel tool={tool} />
    </InToolPage>,
  );
  const input = await waitFor(
    () => {
      const el = document.querySelector<HTMLInputElement>('input[type="file"]');
      expect(el).not.toBeNull();
      return el!;
    },
    { timeout: WAIT_MS },
  );
  fireEvent.change(input, {
    target: {
      files: files ?? [fileFor(tool, "first"), fileFor(tool, "second")],
    },
  });
  return { tool, view };
}

const SLUGS = Object.keys(WORKER_BATCH_TOOLS) as WorkerBatchSlug[];

/**
 * Batch plan P4: Protect's and Unlock's Run waits for a password, typed
 * once for every file (`security-batch.dom.test.tsx` holds the rest).
 */
async function twoFilesFor(slug: WorkerBatchSlug): Promise<File[] | undefined> {
  // Each is looked at in the browser first (`classifyPdfAccess`): Unlock
  // sends only a locked PDF, Protect only one that is not encrypted.
  const tool = getToolBySlug(slug)!;
  if (slug === "unlock-pdf") {
    const locked = Buffer.from(USER_PASSWORD_PDF_BASE64, "base64");
    return [fileFor(tool, "first", locked), fileFor(tool, "second", locked)];
  }
  if (slug === "protect-pdf") {
    const doc = await PDFDocument.create();
    doc.addPage([200, 200]);
    const plain = await doc.save();
    return [fileFor(tool, "first", plain), fileFor(tool, "second", plain)];
  }
  return undefined;
}

function typeTheSecrets(slug: WorkerBatchSlug) {
  const set = (label: string, value: string) => {
    const input = [
      ...document.querySelectorAll<HTMLInputElement>("input"),
    ].find((el) => el.labels?.[0]?.textContent === label);
    if (!input) throw new Error(`${slug}: no field labelled ${label}`);
    fireEvent.change(input, { target: { value } });
  };
  if (slug === "unlock-pdf") set("Current password", "batch-pw");
  if (slug === "protect-pdf") {
    set("New password", "batch-pw");
    set("Confirm password", "batch-pw");
  }
}

describe("every registered worker batch, through its page's own panel", () => {
  it("health: the registration holds P3's ten tools, P4's two and P5's OCR PDF, and each page mounts a worker panel", () => {
    expect(SLUGS.length).toBe(13);
    for (const slug of SLUGS)
      expect(bySlug.get(slug)?.dispatch, slug).toBe("worker");
  });

  for (const slug of SLUGS) {
    it(`${slug}: two files open the batch, and Run sends two of today's single jobs`, async () => {
      const net = network();
      const { tool, view } = await dropTwo(slug, await twoFilesFor(slug));
      await waitFor(
        () =>
          expect(
            view.container.querySelector(`[data-chunk="${BATCH_VIEW_LOADED}"]`),
          ).not.toBeNull(),
        { timeout: WAIT_MS },
      );
      const { verb, noun } = WORKER_BATCH_TOOLS[slug];
      // The sentence before Run, from the constants.
      expect(view.container.textContent).toContain(workerBatchJobsSentence(2));
      expect(view.container.textContent).toContain(
        `${RATE_LIMITS.jobsPerHourPerClient} server jobs an hour`,
      );
      const run = await screen.findByRole(
        "button",
        {
          name: `${verb} 2 ${noun[1]}`,
        },
        { timeout: WAIT_MS },
      );
      typeTheSecrets(slug);
      // Run waits for the panel's own check.
      await waitFor(() => expect(run).not.toHaveAttribute("aria-disabled"), {
        timeout: WAIT_MS,
      });
      fireEvent.click(run);
      await screen.findByText(
        "Batch complete. 2 done, 0 failed.",
        {},
        { timeout: BATCH_END_MS },
      );
      expect(net.jobBodies).toHaveLength(2);
      for (const body of net.jobBodies) {
        expect(body.tool).toBe(tool.slug);
        expect(body.inputs).toHaveLength(1);
      }
      expect(net.uploads()).toBe(2);
      expect(outcomes()).toEqual(["tool_completed", "tool_completed"]);
      expect(storageWrites.filter((k) => /job/i.test(k))).toEqual([]);
    });
  }

  // Batch plan P5 made the runner choose its cap per slug (OCR PDF takes
  // 5); this pins the intake at every registered page against the limit it
  // is SUPPOSED to have, named independently of `batchMaxFilesFor`: a
  // runner capping every worker batch at OCR's 5 (or OCR's at 10) fails.
  for (const slug of SLUGS) {
    const cap =
      slug === "ocr-pdf"
        ? BATCH_LIMITS.ocrMaxFiles
        : BATCH_LIMITS.workerMaxFiles;
    it(`${slug}: ${cap + 1} files take ${cap}, and the one past the cap is listed with the count's sentence`, async () => {
      network();
      const tool = getToolBySlug(slug)!;
      const files = Array.from({ length: cap + 1 }, (_, i) =>
        fileFor(tool, `in-${i + 1}`),
      );
      const { view } = await dropTwo(slug, files);
      const { verb, noun } = WORKER_BATCH_TOOLS[slug];
      expect(
        await screen.findByRole(
          "button",
          { name: `${verb} ${cap} ${noun[1]}` },
          { timeout: 10_000 },
        ),
      ).toBeInTheDocument();
      const text = view.container.textContent ?? "";
      expect(text).toContain(overCountReason(cap));
      expect(text).toContain(files[cap]!.name);
      expect(text).toContain(files[cap - 1]!.name);
    });
  }

  it("Optimize for Web leaves a signed PDF out, unsent, and runs the other", async () => {
    const net = network();
    const tool = getToolBySlug("optimize-web")!;
    const signed = await signedPdf({ signatures: 2 });
    const { view } = await dropTwo("optimize-web", [
      fileFor(tool, "signed", signed),
      fileFor(tool, "plain"),
    ]);
    const run = await screen.findByRole(
      "button",
      { name: "Optimize 2 PDFs" },
      { timeout: WAIT_MS },
    );
    await waitFor(() => expect(run).not.toHaveAttribute("aria-disabled"), {
      timeout: WAIT_MS,
    });
    fireEvent.click(run);
    await screen.findByText(
      "Batch complete. 1 done, 0 failed, 1 skipped.",
      {},
      { timeout: WAIT_MS },
    );
    expect(view.container.textContent).toContain(
      signedSkipReason(2, "Optimizing"),
    );
    expect(net.uploads()).toBe(1);
    expect(net.jobBodies).toHaveLength(1);
  });

  /*
   * Review 2026-12-06 (audit repair-pdf#6): the renamed-file check ran only
   * in the single-file panel, so a PNG named .pdf picked beside a real PDF
   * was uploaded and came back "missing %PDF- header". The batch now runs
   * the same check on each file before its upload.
   */
  const RENAMED_PNG = Uint8Array.from(
    Buffer.from(
      "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/p9sAAAAASUVORK5CYII=",
      "base64",
    ),
  );

  it("Repair PDF leaves a PNG renamed .pdf out, unsent, with the panel's sentence, and repairs the real PDF", async () => {
    const net = network();
    const tool = getToolBySlug("repair-pdf")!;
    const { view } = await dropTwo("repair-pdf", [
      fileFor(tool, "photo", RENAMED_PNG),
      fileFor(tool, "real"),
    ]);
    const run = await screen.findByRole(
      "button",
      { name: "Repair 2 PDFs" },
      { timeout: WAIT_MS },
    );
    await waitFor(() => expect(run).not.toHaveAttribute("aria-disabled"), {
      timeout: WAIT_MS,
    });
    fireEvent.click(run);
    await screen.findByText(
      "Batch complete. 1 done, 0 failed, 1 skipped.",
      {},
      { timeout: WAIT_MS },
    );
    expect(view.container.textContent).toContain(
      '"photo.pdf" is really a PNG picture, not a PDF, so Repair PDF cannot repair it. Turn it into a PDF with PNG to PDF first.',
    );
    expect(net.uploads()).toBe(1);
    expect(net.jobBodies).toHaveLength(1);
  });

  it("NEGATIVE CONTROL: Optimize for Web, the same panel's other mode, does not run Repair's renamed-file check", async () => {
    const net = network();
    const tool = getToolBySlug("optimize-web")!;
    const { view } = await dropTwo("optimize-web", [
      fileFor(tool, "photo", RENAMED_PNG),
      fileFor(tool, "real"),
    ]);
    const run = await screen.findByRole(
      "button",
      { name: "Optimize 2 PDFs" },
      { timeout: WAIT_MS },
    );
    await waitFor(() => expect(run).not.toHaveAttribute("aria-disabled"), {
      timeout: WAIT_MS,
    });
    fireEvent.click(run);
    await screen.findByText(
      "Batch complete. 2 done, 0 failed.",
      {},
      { timeout: WAIT_MS },
    );
    expect(view.container.textContent).not.toContain("not a PDF");
    expect(net.uploads()).toBe(2);
  });

  it("a rate limit pauses: the banner says so, Continue now waits for the limit, the file is never failed, and the batch carries on by itself", async () => {
    const net = limitedNetwork({ refuseReservation: 2 });
    const { view } = await dropTwo("repair-pdf");
    const run = await screen.findByRole(
      "button",
      { name: "Repair 2 PDFs" },
      { timeout: WAIT_MS },
    );
    await waitFor(() => expect(run).not.toHaveAttribute("aria-disabled"), {
      timeout: WAIT_MS,
    });
    fireEvent.click(run);
    await screen.findByText(WORKER_BATCH_PAUSED, {}, { timeout: WAIT_MS });
    const banner = view.container.querySelector("[data-batch-paused]")!;
    expect(banner.textContent).toMatch(/Continuing in about 1 second/);
    // One file is done, so the banner says it can be downloaded.
    expect(banner.textContent).toContain(
      "The finished files can be downloaded from their rows now.",
    );
    const now = screen.getByRole("button", { name: "Continue now" });
    expect(now).toHaveAttribute("aria-disabled", "true");
    // The batch's own Cancel went away with the pause, and focus with it:
    // focus is on Continue now, which the pause sentences describe. Awaited:
    // the focus moves in an effect after the pause renders, and CI under load
    // read activeElement before it ran (PR #304, 2026-11-09; 3/3 green here).
    await waitFor(() => expect(document.activeElement).toBe(now), {
      timeout: WAIT_MS,
    });
    const described = (now.getAttribute("aria-describedby") ?? "")
      .split(" ")
      .map((id) => document.getElementById(id)?.textContent ?? "")
      .join(" ");
    expect(described).toContain(WORKER_BATCH_PAUSED);
    expect(described).toMatch(/Continuing in about 1 second/);
    expect(screen.getByRole("button", { name: "Cancel" })).toBeTruthy();
    expect(view.container.textContent).not.toMatch(/failed/);
    // While paused, leaving the page asks first.
    expect(unsavedLabels().some((l) => l.startsWith("your batch"))).toBe(true);
    const unload = new Event("beforeunload", { cancelable: true });
    window.dispatchEvent(unload);
    expect(unload.defaultPrevented).toBe(true);
    // The end wait is the stub's pause plus ordinary work.
    expect(
      RESUMED_END_MS - RATE_LIMIT_RETRY_AFTER_S * 1000,
    ).toBeGreaterThanOrEqual(WAIT_MS);
    await screen.findByText(
      "Batch complete. 2 done, 0 failed.",
      {},
      { timeout: RESUMED_END_MS },
    );
    // The paused file was asked for again: three reservations, two jobs.
    expect(net.reservations()).toBe(3);
    expect(net.jobs()).toBe(2);
    // One outcome per FILE: the refused attempt is not a run of the tool.
    expect(outcomes()).toEqual(["tool_completed", "tool_completed"]);
    // Control: once the batch has ended, nothing holds the page. Awaited:
    // the hold is released by an effect after "Batch complete" renders, and
    // CI under load read the label before it ran (PR #304, 2026-11-09).
    await waitFor(() => expect(unsavedLabels()).toEqual([]), {
      timeout: WAIT_MS,
    });
    const after = new Event("beforeunload", { cancelable: true });
    window.dispatchEvent(after);
    expect(after.defaultPrevented).toBe(false);
  });

  it("paused on the FIRST file: no sentence about finished files, and with focus elsewhere the pause is spoken, not focused", async () => {
    limitedNetwork({ refuseReservation: 1 });
    render(
      <>
        <LiveRegion />
        <input aria-label="Elsewhere on the page" />
      </>,
    );
    const { view } = await dropTwo("repair-pdf");
    const run = await screen.findByRole(
      "button",
      { name: "Repair 2 PDFs" },
      { timeout: WAIT_MS },
    );
    await waitFor(() => expect(run).not.toHaveAttribute("aria-disabled"), {
      timeout: WAIT_MS,
    });
    // Focus is somewhere real, outside the batch, when the pause begins.
    const elsewhere = screen.getByRole("textbox", {
      name: "Elsewhere on the page",
    });
    elsewhere.focus();
    fireEvent.click(run);
    const banner = await waitFor(
      () => {
        const el = view.container.querySelector("[data-batch-paused]");
        expect(el).not.toBeNull();
        return el!;
      },
      { timeout: WAIT_MS },
    );
    expect(banner.textContent).not.toMatch(/finished files/);
    const region = document.querySelector('p[aria-live="polite"]')!;
    await waitFor(() => expect(region.textContent).toBe(WORKER_BATCH_PAUSED), {
      timeout: WAIT_MS,
    });
    // ...and left there.
    expect(document.activeElement).toBe(elsewhere);
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    await waitFor(
      () =>
        expect(view.container.querySelector("[data-batch-paused]")).toBeNull(),
      { timeout: WAIT_MS },
    );
  });

  it("while the batch runs, leaving the page asks first", async () => {
    let release: () => void = () => {};
    const net = limitedNetwork({
      holdPut: new Promise<void>((r) => (release = r)),
    });
    await dropTwo("repair-pdf");
    // Control: before Run, nothing holds the page.
    expect(unsavedLabels()).toEqual([]);
    const run = await screen.findByRole(
      "button",
      { name: "Repair 2 PDFs" },
      { timeout: WAIT_MS },
    );
    await waitFor(() => expect(run).not.toHaveAttribute("aria-disabled"), {
      timeout: WAIT_MS,
    });
    fireEvent.click(run);
    await waitFor(() => expect(net.puts()).toBe(1), { timeout: WAIT_MS });
    expect(unsavedLabels().some((l) => l.startsWith("your batch"))).toBe(true);
    const unload = new Event("beforeunload", { cancelable: true });
    window.dispatchEvent(unload);
    expect(unload.defaultPrevented).toBe(true);
    release();
    await screen.findByText(
      "Batch complete. 2 done, 0 failed.",
      {},
      { timeout: BATCH_END_MS },
    );
    // Awaited, as above: the hold is released by an effect after the end.
    await waitFor(() => expect(unsavedLabels()).toEqual([]), {
      timeout: WAIT_MS,
    });
  });

  // One tool per panel module: the set is the registration, grouped by the
  // panel each page mounts, never typed.
  const perPanel = [
    ...new Map(SLUGS.map((slug) => [bySlug.get(slug)!.file, slug])).values(),
  ];
  it("health: the seven worker panels, one tool each", () => {
    expect(perPanel).toHaveLength(7);
  });
  for (const slug of perPanel) {
    it(`${slug}: a job resumed after a reload is running, so two files dropped then never start a batch beside it`, async () => {
      let reservations = 0;
      const json = (value: unknown, status = 200) =>
        new Response(JSON.stringify(value), {
          status,
          headers: { "content-type": "application/json" },
        });
      vi.stubGlobal(
        "fetch",
        vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
          const url = String(input);
          const method = init?.method ?? "GET";
          if (url.includes("/api/worker/status")) return json(READY);
          if (url === "/api/uploads") {
            reservations += 1;
            return json(
              { error: { code: "internal_error", message: "x" } },
              500,
            );
          }
          if (url === "/api/jobs/job_saved1" && method === "GET") {
            return json({ jobId: "job_saved1", status: "processing" });
          }
          if (url === "/api/jobs/job_saved1" && method === "DELETE")
            return json({ jobId: "job_saved1", status: "canceled" });
          throw new Error(`unexpected ${method} ${url}`);
        }),
      );
      sessionStorage.setItem(
        WORKER_JOB_STORAGE_PREFIX + slug,
        JSON.stringify({
          jobId: "job_saved1",
          expiresAt: Date.now() + 600_000,
        }),
      );
      const tool = getToolBySlug(slug)!;
      leave = enterToolPage({ toolSlug: slug, capability: "secure-worker" });
      const Panel = await panelFor(slug);
      const view = render(
        <InToolPage tool={tool}>
          <Panel tool={tool} />
        </InToolPage>,
      );
      fireEvent.click(
        await screen.findByRole(
          "button",
          { name: "Keep waiting" },
          { timeout: WAIT_MS },
        ),
      );
      // The resumed job runs: its Cancel is the panel's busy status.
      await screen.findByRole(
        "button",
        { name: "Cancel" },
        { timeout: WAIT_MS },
      );
      const input =
        document.querySelector<HTMLInputElement>('input[type="file"]')!;
      expect(input).not.toBeNull();
      fireEvent.change(input, {
        target: { files: [fileFor(tool, "first"), fileFor(tool, "second")] },
      });
      // A declared absence window: two files dropped beside a running job
      // must not open the batch. By now this file has loaded the batch view
      // in the tests above (its chunk is cached per file), so on the defect
      // it would mount within a render or two; 300 ms is the window main
      // had, and the whole test took 510 ms at most on CI (run 44299285879,
      // 19 passing runs).
      await act(() =>
        observeFor(
          "worker-batches-resumed-job-no-batch",
          300,
          "two files dropped beside a resumed job open no batch",
        ),
      );
      expect(
        view.container.querySelector(`[data-chunk="${BATCH_VIEW_LOADED}"]`),
      ).toBeNull();
      expect(reservations).toBe(0);
      // Still the resumed job's status, in view.
      expect(screen.getByRole("button", { name: "Cancel" })).toBeTruthy();
    });
  }

  it("control: HTML to PDF, on the same panel as EPUB to PDF, stays one file", async () => {
    stubJobNetwork(READY);
    const tool = getToolBySlug("html-to-pdf")!;
    const { view } = await dropTwo("html-to-pdf", [
      fileFor(tool, "a"),
      fileFor(tool, "b"),
    ]);
    await screen.findByText("a.html", {}, { timeout: WAIT_MS });
    expect(
      view.container.querySelector(`[data-chunk="${BATCH_VIEW_LOADED}"]`),
    ).toBeNull();
  });
}, 20_000);
