// @vitest-environment jsdom
// @native-canvas
/**
 * The PDF password field of PDF to Word, PDF to Excel, PDF to PowerPoint and
 * Extract Tables (audit wave 2: pdf-to-word#8, pdf-to-powerpoint#7,
 * extract-tables#6), pressed as a person presses it: the panel, the REAL
 * browser client, and the job the REAL processor registry runs from the
 * options the client sent, over a really locked PDF. Each success reads the
 * file the Download button saves. Played: the network hops, qpdf and the
 * poppler readers (`@/tests/open-password-chain`).
 */
import { InToolPage } from "@/tests/in-tool-page";
import { LiveRegion } from "@/components/a11y/live-region";
import {
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { getToolBySlug } from "@/lib/tools";
import type { Job } from "@/lib/jobs/types";
import {
  PDF_OPEN_PASSWORD_LABEL,
  PDF_OPEN_PASSWORD_TOOLS,
  PDF_WRONG_PASSWORD_MESSAGE,
} from "@/lib/jobs/pdf-open-password";
import { OCR_LANGUAGES } from "@/lib/jobs/ocr";
import { sanitizeJobResults } from "@/lib/jobs/results";
import { WORKER_JOB_STORAGE_PREFIX } from "@/lib/workers/job-resume-key";
import type { WorkerStatus } from "@/lib/workers/status";
import { createProcessorRegistry } from "@/lib/workers/processor";
import { resetTelemetry } from "@/lib/telemetry/track";
import {
  LOCKED_PASSWORD,
  LOCKED_WORDS,
  lockedPdfSet,
  packageParts,
  playedQpdf,
  playedReaders,
} from "@/tests/open-password-chain";
import { READY_WORKER_STATUS } from "@/tests/ready-worker-status";
import { readyFileInput } from "@/tests/worker-ready";
import { PdfOfficeExportWorkerPanel } from "./pdf-office-export-worker-panel";
import { PdfToSvgWorkerPanel } from "./pdf-to-svg-worker-panel";
import { TableExtractWorkerPanel } from "./table-extract-worker-panel";
import {
  fieldChunk,
  PASSWORD_CHECKING_LINE,
  PDF_CHECKING_LINE,
} from "./pdf-open-password";
import {
  PDF_OPEN_PASSWORD_MISSING_LINE,
  PDF_OPEN_PASSWORD_WRONG_LINE,
} from "./pdf-open-password-field";

/** Every file the Download button saved, through the REAL `downloadBytes`. */
const saved: Blob[] = [];

/**
 * The lazy field, pdf.js and the played chain load cold per file. 5 s was too
 * short once in a 1,014-file local run (the file took 62 s there, 7 s alone).
 */
const WAIT = { timeout: 15_000 };

type Slug = (typeof PDF_OPEN_PASSWORD_TOOLS)[number];
const RUN: Record<Slug, string> = {
  "pdf-to-word": "Export DOCX",
  "pdf-to-excel": "Export XLSX",
  "pdf-to-powerpoint": "Export PPTX",
  "extract-tables": "Extract tables",
  "pdf-to-svg": "Convert to SVG",
};
/** What a page sends with no option touched, beside the password. */
const SENDS: Partial<Record<Slug, Record<string, unknown>>> = {
  "pdf-to-svg": { letters: "shapes" },
};

let files: Awaited<ReturnType<typeof lockedPdfSet>>;
beforeAll(async () => {
  files = await lockedPdfSet();
});

/** The network, with the job API answering from the real registry. */
function stubNetwork(slug: Slug, offered: boolean, upload: Uint8Array) {
  const registry = createProcessorRegistry({
    pdfSecurity: playedQpdf(),
    ...playedReaders(),
  });
  const sent: Record<string, unknown>[] = [];
  const urls: string[] = [];
  let output: Uint8Array = new Uint8Array();
  const json = (body: unknown) => ({
    ok: true,
    status: 200,
    json: async () => body,
    arrayBuffer: async () => new ArrayBuffer(0),
  });
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init?: { body?: ArrayBuffer }) => {
      urls.push(url);
      if (url === "/api/worker/status")
        return json({
          ...READY_WORKER_STATUS,
          pdfOpenPassword: offered,
          ocr: { ...READY_WORKER_STATUS.ocr, languages: ["eng", "ben", "fra"] },
        } satisfies WorkerStatus);
      if (url === "/api/uploads")
        return json({
          sessionId: "s1",
          tool: slug,
          slots: [
            {
              fileId: "f1",
              filename: "ledger.pdf",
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
        const result = await registry.resolve(slug)!.process({
          tool: slug,
          options: body.options,
          inputs: [
            {
              fileId: "f1",
              filename: "ledger.pdf",
              contentType: "application/pdf",
              bytes: upload,
            },
          ],
        });
        const base = {
          jobId: "job_1",
          tool: slug,
          capability: "worker",
          progress: 100,
          createdAt: "2026-12-23T00:00:00.000Z",
          updatedAt: "2026-12-23T00:00:00.000Z",
        };
        if (!result.ok)
          return json({ ...base, status: "failed", error: result.error });
        output = result.artifacts[0]!.bytes;
        return json({
          ...base,
          status: "completed",
          artifacts: result.artifacts.map((a) => ({
            artifactId: "a0",
            filename: a.filename,
            contentType: a.contentType,
            bytes: a.bytes.byteLength,
            url: "/download/a0",
            expiresAt: "2026-12-23T01:00:00.000Z",
          })),
          results: sanitizeJobResults(result.results),
        } as unknown as Job);
      }
      if (url === "/download/a0")
        return { ...json({}), arrayBuffer: async () => output.slice().buffer };
      throw new Error(`unexpected fetch ${url}`);
    }),
  );
  return { sent, urls };
}

async function addFile(slug: Slug, bytes: Uint8Array) {
  const tool = getToolBySlug(slug)!;
  render(
    <InToolPage tool={tool}>
      {slug === "extract-tables" ? (
        <TableExtractWorkerPanel tool={tool} />
      ) : slug === "pdf-to-svg" ? (
        <PdfToSvgWorkerPanel tool={tool} />
      ) : (
        <PdfOfficeExportWorkerPanel tool={tool} />
      )}
    </InToolPage>,
  );
  const input = await vi.waitFor(() => {
    const found = readyFileInput();
    if (!found) throw new Error("no file input yet");
    return found;
  }, WAIT);
  // The live status is in the panel before the file is chosen.
  await screen.findByText("Secure server", {}, WAIT);
  fireEvent.change(input, {
    target: {
      files: [
        new File([bytes.slice()], "ledger.pdf", { type: "application/pdf" }),
      ],
    },
  });
  return screen.getByRole("button", { name: RUN[slug] });
}

const field = () => screen.queryByLabelText(PDF_OPEN_PASSWORD_LABEL);
const findField = () =>
  screen.findByLabelText(PDF_OPEN_PASSWORD_LABEL, {}, WAIT);
const on = (run: HTMLElement) =>
  waitFor(() => expect(run).not.toHaveAttribute("aria-disabled", "true"), WAIT);

/** The field's code, held back until `answer`: a slow connection. */
function heldCheck() {
  const real = fieldChunk.load;
  let answer = () => {};
  const gate = new Promise<void>((resolve) => {
    answer = resolve;
  });
  vi.spyOn(fieldChunk, "load").mockImplementation(() => gate.then(real));
  return { answer };
}

const LIMIT_MS = fieldChunk.limitMs;
beforeEach(() => {
  saved.length = 0;
  vi.spyOn(URL, "createObjectURL").mockImplementation((blob) => {
    saved.push(blob as Blob);
    return "blob:saved";
  });
  vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => {});
});
afterEach(() => {
  fieldChunk.limitMs = LIMIT_MS;
  resetTelemetry();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  window.localStorage.clear();
  window.sessionStorage.clear();
  document.body.innerHTML = "";
});

/** Above the waits, so a wait that ends fails with its DOM, not a bare timeout. */
const TEST = { timeout: 60_000 };

describe.each(PDF_OPEN_PASSWORD_TOOLS)(
  "%s: the PDF password field",
  TEST,
  (slug) => {
    it("a locked PDF shows it, and the password typed there gives the file in one job", async () => {
      const { sent, urls } = stubNetwork(slug, true, files.locked);
      const run = await addFile(slug, files.locked);
      const input = await findField();
      expect(input).toHaveAttribute("type", "password");
      fireEvent.change(input, { target: { value: LOCKED_PASSWORD } });
      await on(run);
      fireEvent.click(run);
      const download = await screen.findByRole(
        "button",
        { name: /^Download ledger/ },
        WAIT,
      );
      fireEvent.click(download);
      expect(sent).toEqual([{ ...SENDS[slug], password: LOCKED_PASSWORD }]);
      expect(saved).toHaveLength(1);
      const text = await packageParts(
        new Uint8Array(await saved[0]!.arrayBuffer()),
      );
      for (const word of LOCKED_WORDS) expect(text).toContain(word);
      // Nowhere but the field and the job's own body.
      expect(urls.join("\n")).not.toContain(LOCKED_PASSWORD);
      expect(
        JSON.stringify({ ...window.localStorage, ...window.sessionStorage }),
      ).not.toContain(LOCKED_PASSWORD);
      expect(document.body.textContent).not.toContain(LOCKED_PASSWORD);
    });

    // INVERTED 2026-12-23. This was "Run waits until the field has answered,
    // and a click before that sends nothing": it pinned a Run that was off for
    // every ordinary PDF until the check's code had downloaded (2.5 s at 1.6
    // Mbit/s, 7.7 s at 400 kbit/s), and a press in that time was lost.
    it("Run is on at once; a press before the check answers is kept, and a locked PDF moves to the field with nothing uploaded", async () => {
      const { sent, urls } = stubNetwork(slug, true, files.locked);
      const check = heldCheck();
      const run = await addFile(slug, files.locked);
      expect(run).not.toHaveAttribute("aria-disabled", "true");
      expect(field()).toBeNull();
      fireEvent.click(run);
      expect(run).toHaveAttribute("aria-busy", "true");
      expect(screen.getByText(PDF_CHECKING_LINE)).toBeVisible();
      check.answer();
      const input = await findField();
      await waitFor(() => expect(input).toHaveFocus(), WAIT);
      expect(input).toHaveAccessibleDescription(
        /^This PDF needs a password to open\./,
      );
      expect(screen.queryByText(PDF_CHECKING_LINE)).toBeNull();
      expect(run).not.toHaveAttribute("aria-disabled", "true");
      expect(sent).toEqual([]);
      expect(urls.filter((u) => u !== "/api/worker/status")).toEqual([]);
      // The field is usable at once, and its job is the only one.
      expect(input).not.toHaveAttribute("readonly");
      fireEvent.change(input, { target: { value: LOCKED_PASSWORD } });
      fireEvent.click(run);
      await screen.findByRole("button", { name: /^Download ledger/ }, WAIT);
      expect(sent).toEqual([{ ...SENDS[slug], password: LOCKED_PASSWORD }]);
    });

    it("a mistyped password is caught in the browser: nothing uploads, and the right one then runs", async () => {
      const { sent, urls } = stubNetwork(slug, true, files.locked);
      const run = await addFile(slug, files.locked);
      const input = await findField();
      fireEvent.change(input, { target: { value: "not-the-password" } });
      await on(run);
      fireEvent.click(run);
      expect(await screen.findByRole("alert", {}, WAIT)).toHaveTextContent(
        PDF_OPEN_PASSWORD_WRONG_LINE,
      );
      expect(urls.filter((u) => u !== "/api/worker/status")).toEqual([]);
      fireEvent.change(input, { target: { value: LOCKED_PASSWORD } });
      expect(screen.queryByText(PDF_OPEN_PASSWORD_WRONG_LINE)).toBeNull();
      fireEvent.click(run);
      await screen.findByRole("button", { name: /^Download ledger/ }, WAIT);
      expect(sent).toHaveLength(1);
    });

    it("a password the browser cannot judge goes to our server, whose own answer is shown", async () => {
      const { sent } = stubNetwork(slug, true, files.locked);
      const run = await addFile(slug, files.locked);
      const typed = `caf${String.fromCharCode(0xe9)}`;
      fireEvent.change(await findField(), { target: { value: typed } });
      await on(run);
      fireEvent.click(run);
      expect(
        await screen.findByText(PDF_WRONG_PASSWORD_MESSAGE, {}, WAIT),
      ).toBeInTheDocument();
      expect(sent).toEqual([{ ...SENDS[slug], password: typed }]);
      // Unlock PDF would ask for the same password: no link to it.
      expect(screen.queryByRole("link", { name: /Unlock PDF$/ })).toBeNull();
    });

    // INVERTED 2026-12-27: was "left empty, the job runs as before and says the
    // PDF is locked". The file went up for a job that could only fail, and a
    // wrong password typed next was told "Nothing was uploaded".
    it("left empty, Run asks for the password and uploads nothing, and the right one then runs", async () => {
      const { sent, urls } = stubNetwork(slug, true, files.locked);
      const run = await addFile(slug, files.locked);
      const input = await findField();
      await on(run);
      fireEvent.click(run);
      expect(await screen.findByRole("alert", {}, WAIT)).toHaveTextContent(
        PDF_OPEN_PASSWORD_MISSING_LINE,
      );
      expect(input).toHaveFocus();
      expect(urls.filter((u) => u !== "/api/worker/status")).toEqual([]);
      fireEvent.change(input, { target: { value: LOCKED_PASSWORD } });
      expect(screen.queryByText(PDF_OPEN_PASSWORD_MISSING_LINE)).toBeNull();
      fireEvent.click(run);
      await screen.findByRole("button", { name: /^Download ledger/ }, WAIT);
      expect(sent).toEqual([{ ...SENDS[slug], password: LOCKED_PASSWORD }]);
    });

    it("a PDF that opens without a password shows no field and sends no key", async () => {
      for (const bytes of [files.plain, files.restricted]) {
        const { sent } = stubNetwork(slug, true, bytes);
        const run = await addFile(slug, bytes);
        await on(run);
        expect(field()).toBeNull();
        fireEvent.click(run);
        await screen.findByRole("button", { name: /^Download ledger/ }, WAIT);
        expect(sent).toEqual([{ ...SENDS[slug] }]);
        document.body.innerHTML = "";
        vi.unstubAllGlobals();
      }
    });

    it("the field's code does not load: Run is on, a plain PDF converts, and the next file asks for the code again", async () => {
      const { sent } = stubNetwork(slug, true, files.plain);
      const load = vi
        .spyOn(fieldChunk, "load")
        .mockRejectedValueOnce(new Error("ChunkLoadError"));
      const run = await addFile(slug, files.plain);
      await on(run);
      expect(load).toHaveBeenCalledTimes(1);
      fireEvent.click(run);
      await screen.findByRole("button", { name: /^Download ledger/ }, WAIT);
      expect(sent).toEqual([{ ...SENDS[slug] }]);
      fireEvent.click(screen.getByRole("button", { name: "Remove" }));
      fireEvent.change(readyFileInput()!, {
        target: {
          files: [
            new File([files.locked.slice()], "locked.pdf", {
              type: "application/pdf",
            }),
          ],
        },
      });
      expect(await findField()).toBeInTheDocument();
    });

    it("what is typed can be shown and hidden again", async () => {
      stubNetwork(slug, true, files.locked);
      await addFile(slug, files.locked);
      const input = await findField();
      fireEvent.change(input, { target: { value: LOCKED_PASSWORD } });
      fireEvent.click(screen.getByRole("button", { name: "Show password" }));
      expect(input).toHaveAttribute("type", "text");
      expect(input).toHaveValue(LOCKED_PASSWORD);
      fireEvent.click(screen.getByRole("button", { name: "Hide password" }));
      expect(input).toHaveAttribute("type", "password");
    });

    it("while the running worker does not prove it, a locked PDF shows no field", async () => {
      const { sent } = stubNetwork(slug, false, files.locked);
      const run = await addFile(slug, files.locked);
      await on(run);
      expect(field()).toBeNull();
      fireEvent.click(run);
      expect(await screen.findByRole("alert", {}, WAIT)).toHaveTextContent(
        /password-protected/,
      );
      expect(sent).toEqual([{ ...SENDS[slug] }]);
    });
  },
);

/** One panel of each kind: both take the kept press from the one hook. */
describe.each(["pdf-to-word", "extract-tables"] as const)(
  "%s: a press kept while the check runs",
  TEST,
  (slug) => {
    const download = () =>
      screen.findByRole("button", { name: /^Download ledger/ }, WAIT);
    const uploadsNothing = (urls: string[]) =>
      expect(urls.filter((u) => u !== "/api/worker/status")).toEqual([]);

    it("a PDF that opens freely starts its one job by itself, however often Run was pressed", async () => {
      const { sent, urls } = stubNetwork(slug, true, files.plain);
      render(<LiveRegion />);
      const check = heldCheck();
      const run = await addFile(slug, files.plain);
      fireEvent.click(run);
      fireEvent.click(run);
      fireEvent.click(run);
      expect(screen.getByText(PDF_CHECKING_LINE)).toBeVisible();
      await waitFor(() =>
        expect(screen.getByRole("status")).toHaveTextContent(PDF_CHECKING_LINE),
      );
      expect(sent).toEqual([]);
      check.answer();
      await download();
      expect(sent).toEqual([{ ...SENDS[slug] }]);
      expect(urls.filter((u) => u === "/api/uploads")).toHaveLength(1);
      expect(field()).toBeNull();
    });

    it("a check that never answers: the job starts at the time limit, and the next press does not wait again", async () => {
      expect(LIMIT_MS).toBeGreaterThanOrEqual(3_000);
      expect(LIMIT_MS).toBeLessThanOrEqual(8_000);
      const { sent } = stubNetwork(slug, true, files.plain);
      fieldChunk.limitMs = 80;
      heldCheck();
      const run = await addFile(slug, files.plain);
      fireEvent.click(run);
      expect(screen.getByText(PDF_CHECKING_LINE)).toBeVisible();
      expect(sent).toEqual([]);
      await download();
      expect(sent).toEqual([{ ...SENDS[slug] }]);
      fireEvent.click(run);
      expect(screen.queryByText(PDF_CHECKING_LINE)).toBeNull();
      await waitFor(() => expect(sent).toHaveLength(2), WAIT);
    });

    it("the check's code fails after the press: the job starts", async () => {
      const { sent } = stubNetwork(slug, true, files.plain);
      let fail = () => {};
      vi.spyOn(fieldChunk, "load").mockReturnValueOnce(
        new Promise((_, reject) => {
          fail = () => reject(new Error("ChunkLoadError"));
        }),
      );
      fireEvent.click(await addFile(slug, files.plain));
      expect(sent).toEqual([]);
      fail();
      await download();
      expect(sent).toEqual([{ ...SENDS[slug] }]);
    });

    // The next three use a locked PDF: its field on screen says the check has
    // answered, and a press still kept then would have moved focus into it.
    it("Cancel drops it: nothing happens when the check answers, and Run works again", async () => {
      const { sent, urls } = stubNetwork(slug, true, files.locked);
      const check = heldCheck();
      const run = await addFile(slug, files.locked);
      fireEvent.click(run);
      fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
      expect(screen.getByRole("alert")).toHaveTextContent(
        "Canceled. Nothing was uploaded.",
      );
      expect(screen.queryByText(PDF_CHECKING_LINE)).toBeNull();
      check.answer();
      const input = await findField();
      expect(input).not.toHaveFocus();
      uploadsNothing(urls);
      fireEvent.change(input, { target: { value: LOCKED_PASSWORD } });
      fireEvent.click(run);
      await download();
      expect(sent).toEqual([{ ...SENDS[slug], password: LOCKED_PASSWORD }]);
    });

    it("another file drops it: the press was not for that one", async () => {
      const { urls } = stubNetwork(slug, true, files.locked);
      const check = heldCheck();
      const run = await addFile(slug, files.plain);
      fireEvent.click(run);
      fireEvent.click(screen.getByRole("button", { name: "Remove" }));
      expect(screen.queryByText(PDF_CHECKING_LINE)).toBeNull();
      fireEvent.change(readyFileInput()!, {
        target: {
          files: [
            new File([files.locked.slice()], "other.pdf", {
              type: "application/pdf",
            }),
          ],
        },
      });
      expect(run).not.toHaveAttribute("aria-busy", "true");
      check.answer();
      expect(await findField()).not.toHaveFocus();
      uploadsNothing(urls);
    });

    it("leaving the page drops it", async () => {
      const { urls } = stubNetwork(slug, true, files.locked);
      const check = heldCheck();
      const run = await addFile(slug, files.locked);
      fireEvent.click(run);
      fireEvent(window, new Event("pagehide"));
      expect(run).not.toHaveAttribute("aria-busy", "true");
      check.answer();
      expect(await findField()).not.toHaveFocus();
      uploadsNothing(urls);
    });

    // The chips were the one OCR choice a kept press left open: French was
    // shown, English was sent, and OCR in the wrong language warns of nothing.
    it("the OCR languages on screen are the ones the job carries", async () => {
      const { sent } = stubNetwork(slug, true, files.plain);
      const check = heldCheck();
      const run = await addFile(slug, files.plain);
      fireEvent.click(screen.getByRole("checkbox", { name: /^Recognise/ }));
      const chip = (name: string) => screen.getByRole("button", { name });
      // Free before the press.
      fireEvent.click(chip("Bengali"));
      expect(chip("Bengali")).toHaveAttribute("aria-pressed", "true");
      fireEvent.click(run);
      expect(screen.getByText(PDF_CHECKING_LINE)).toBeVisible();
      fireEvent.click(chip("French"));
      fireEvent.click(chip("English"));
      const shown = OCR_LANGUAGES.filter(
        ({ label }) =>
          screen
            .queryByRole("button", { name: label })
            ?.getAttribute("aria-pressed") === "true",
      ).map(({ code }) => code);
      expect(shown.length).toBeGreaterThan(0);
      check.answer();
      await waitFor(() => expect(sent).toHaveLength(1), WAIT);
      const { languages } = sent[0] as { languages: string[] };
      expect([...languages].sort()).toEqual([...shown].sort());
      // And free again once the run has ended.
      await on(chip("French"));
      fireEvent.click(chip("French"));
      expect(chip("French")).toHaveAttribute("aria-pressed", "true");
    });

    /** A job this tab started before a reload, still running on the server. */
    const saveEarlierJob = () =>
      window.sessionStorage.setItem(
        WORKER_JOB_STORAGE_PREFIX + slug,
        JSON.stringify({ jobId: "job_old", expiresAt: 4_102_444_800_000 }),
      );
    const keepWaiting = () =>
      screen.queryByRole("button", { name: "Keep waiting" });

    it("a locked PDF starts nothing, so an earlier job is still offered back, also while the password is typed", async () => {
      saveEarlierJob();
      const { sent, urls } = stubNetwork(slug, true, files.locked);
      const check = heldCheck();
      const run = await addFile(slug, files.locked);
      expect(keepWaiting()).toBeVisible();
      fireEvent.click(run);
      check.answer();
      const input = await findField();
      await waitFor(() => expect(input).toHaveFocus(), WAIT);
      uploadsNothing(urls);
      expect(keepWaiting()).toBeVisible();
      fireEvent.change(input, { target: { value: LOCKED_PASSWORD } });
      expect(keepWaiting()).toBeVisible();
      // A job that does start takes its place, as before.
      fireEvent.click(run);
      await download();
      expect(sent).toHaveLength(1);
      expect(keepWaiting()).toBeNull();
    });

    // The check ran inside the job runner, which drops what is on screen when a
    // job starts, and none had: the earlier job's id was deleted with it.
    it("a mistyped password starts nothing, so an earlier job is still offered back", async () => {
      saveEarlierJob();
      const { sent, urls } = stubNetwork(slug, true, files.locked);
      const run = await addFile(slug, files.locked);
      const input = await findField();
      fireEvent.change(input, { target: { value: "typo" } });
      fireEvent.click(run);
      expect(await screen.findByRole("alert", {}, WAIT)).toHaveTextContent(
        PDF_OPEN_PASSWORD_WRONG_LINE,
      );
      expect(keepWaiting()).toBeVisible();
      expect(
        window.sessionStorage.getItem(WORKER_JOB_STORAGE_PREFIX + slug),
      ).toContain("job_old");
      uploadsNothing(urls);
      // Typing again takes the refusal away, and not the offer.
      fireEvent.change(input, { target: { value: LOCKED_PASSWORD } });
      expect(screen.queryByText(PDF_OPEN_PASSWORD_WRONG_LINE)).toBeNull();
      expect(keepWaiting()).toBeVisible();
      fireEvent.click(run);
      await download();
      expect(sent).toHaveLength(1);
      expect(keepWaiting()).toBeNull();
    });

    it("a mistyped password leaves the file already made on screen", async () => {
      const { sent } = stubNetwork(slug, true, files.locked);
      const run = await addFile(slug, files.locked);
      const input = await findField();
      fireEvent.change(input, { target: { value: LOCKED_PASSWORD } });
      fireEvent.click(run);
      await download();
      fireEvent.change(input, { target: { value: "typo" } });
      fireEvent.click(run);
      expect(await screen.findByRole("alert", {}, WAIT)).toHaveTextContent(
        PDF_OPEN_PASSWORD_WRONG_LINE,
      );
      expect(await download()).toBeVisible();
      expect(sent).toHaveLength(1);
    });

    it("Cancel while the password is tried starts nothing", async () => {
      const { sent, urls } = stubNetwork(slug, true, files.locked);
      const run = await addFile(slug, files.locked);
      fireEvent.change(await findField(), {
        target: { value: LOCKED_PASSWORD },
      });
      let read = () => {};
      const gate = new Promise<void>((resolve) => {
        read = resolve;
      });
      const bytes = files.locked.slice().buffer as ArrayBuffer;
      vi.spyOn(File.prototype, "arrayBuffer").mockImplementation(() =>
        gate.then(() => bytes),
      );
      fireEvent.click(run);
      expect(screen.getByText(PASSWORD_CHECKING_LINE)).toBeVisible();
      expect(run).toHaveAttribute("aria-busy", "true");
      fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
      expect(screen.getByRole("alert")).toHaveTextContent(
        "Canceled. Nothing was uploaded.",
      );
      uploadsNothing(urls);
      // Pressed again, both tries get their answer: one job, the second's.
      fireEvent.click(run);
      read();
      await download();
      expect(sent).toEqual([{ ...SENDS[slug], password: LOCKED_PASSWORD }]);
    });

    it("Cancel drops the press and not the earlier job, and says so", async () => {
      saveEarlierJob();
      const { urls } = stubNetwork(slug, true, files.plain);
      render(<LiveRegion />);
      heldCheck();
      fireEvent.click(await addFile(slug, files.plain));
      expect(keepWaiting()).toBeNull();
      fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
      expect(keepWaiting()).toBeVisible();
      expect(
        await screen.findByText("Canceled. Nothing was uploaded."),
      ).toBeInTheDocument();
      uploadsNothing(urls);
      expect(
        window.sessionStorage.getItem(WORKER_JOB_STORAGE_PREFIX + slug),
      ).toContain("job_old");
    });

    it("the panel gone, its time limit is gone with it", async () => {
      const { urls } = stubNetwork(slug, true, files.plain);
      heldCheck();
      const run = await addFile(slug, files.plain);
      vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
      try {
        fireEvent.click(run);
        expect(vi.getTimerCount()).toBeGreaterThan(0);
        cleanup();
        expect(vi.getTimerCount()).toBe(0);
      } finally {
        vi.useRealTimers();
      }
      uploadsNothing(urls);
    });
  },
);
