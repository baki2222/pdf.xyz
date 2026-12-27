// @vitest-environment jsdom
/**
 * PDF to SVG, press to file, through the REAL client, processor and engine
 * over a stubbed network (audit catalogue-missing-tools#4, 2026-12-27).
 * mutool is played by pages it wrote.
 */
import { InToolPage } from "@/tests/in-tool-page";
import { mutoolProofPage } from "@/tests/svg-proof-page";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import JSZip from "jszip";
import { PDFDocument } from "pdf-lib";
import { getToolBySlug } from "@/lib/tools";
import { sanitizeJobResults } from "@/lib/jobs/results";
import {
  MAX_LEFT_OUT_LISTED,
  type PdfToSvgResultMeta,
} from "@/lib/jobs/pdf-to-svg-results";
import { resetTelemetry } from "@/lib/telemetry/track";
import { createPdfToSvgProcessor } from "@/lib/workers/processor/pdf-to-svg";
import type { WorkerStatus } from "@/lib/workers/status";
import { READY_WORKER_STATUS } from "@/tests/ready-worker-status";
import { readyFileInput } from "@/tests/worker-ready";
import { svgReadySentence, svgResultLines } from "./pdf-to-svg-lines";
import { PdfToSvgWorkerPanel } from "./pdf-to-svg-worker-panel";

const WAIT = { timeout: 15_000 };
const TEST = { timeout: 60_000 };
const RUN = "Convert to SVG";

const saved: { name: string; blob: Blob }[] = [];
beforeEach(() => {
  saved.length = 0;
  let last: Blob;
  vi.spyOn(URL, "createObjectURL").mockImplementation((blob) => {
    last = blob as Blob;
    return "blob:saved";
  });
  vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => {});
  vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(function (
    this: HTMLAnchorElement,
  ) {
    if (this.download) saved.push({ name: this.download, blob: last });
  });
});
afterEach(() => {
  cleanup();
  resetTelemetry();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  window.localStorage.clear();
  window.sessionStorage.clear();
});

/** A page that is one photo, as a scan is, drawn by mutool. */
const SCAN = mutoolProofPage("text", { noBox: true, letters: 0 })
  .replace(/<text[\s\S]*?<\/text>\n/, "")
  .replace("matrix(3.75,0,0,3.75,120,100)", "matrix(12.5,0,0,12.5,0,0)")
  .replace("matrix(3.75,0,0,3.75,120,100)", "matrix(12.5,0,0,12.5,0,0)");

/** `pages`: what mutool does with each page; null is one past the limit. */
function stubNetwork(
  pages: (string | null)[] | "proof",
  status: WorkerStatus = READY_WORKER_STATUS,
) {
  const sent: { tool: string; options: Record<string, unknown> }[] = [];
  let output: Uint8Array = new Uint8Array();
  let uploaded: Uint8Array = new Uint8Array();
  const json = (body: unknown) => ({
    ok: true,
    status: 200,
    json: async () => body,
    arrayBuffer: async () => new ArrayBuffer(0),
  });
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init?: { body?: ArrayBuffer }) => {
      if (url === "/api/worker/status") return json(status);
      if (url === "/api/uploads")
        return json({
          sessionId: "s1",
          tool: "pdf-to-svg",
          slots: [
            {
              fileId: "f1",
              filename: "plan.pdf",
              url: "/upload/f1",
              method: "PUT",
              headers: {},
            },
          ],
        });
      if (url === "/upload/f1") {
        uploaded = new Uint8Array(await new Response(init!.body).arrayBuffer());
        return json({});
      }
      if (url === "/download/a0")
        return { ...json({}), arrayBuffer: async () => output.slice().buffer };
      if (url !== "/api/jobs") throw new Error(`unexpected fetch ${url}`);
      const body = JSON.parse(
        new TextDecoder().decode(init!.body as ArrayBuffer),
      );
      sent.push({ tool: body.tool, options: body.options });
      const result = await createPdfToSvgProcessor({
        open: async (_pdf, letters) => ({
          draw: async (asked) => ({
            pages: asked.map((page) =>
              pages === "proof" ? mutoolProofPage(letters) : pages[page - 1]!,
            ),
            end: "done",
          }),
          blank: async (_original, asked) => [...asked],
          close: async () => {},
        }),
      }).process({
        tool: body.tool,
        options: body.options,
        inputs: [
          {
            fileId: "f1",
            filename: "plan.pdf",
            contentType: "application/pdf",
            bytes: uploaded,
          },
        ],
      });
      const base = {
        jobId: "job_1",
        tool: body.tool,
        capability: "worker",
        progress: 100,
        createdAt: "2026-12-27T00:00:00.000Z",
        updatedAt: "2026-12-27T00:00:00.000Z",
      };
      if (!result.ok)
        return json({ ...base, status: "failed", error: result.error });
      const file = result.artifacts[0]!;
      output = file.bytes;
      return json({
        ...base,
        status: "completed",
        artifacts: [
          {
            artifactId: "a0",
            filename: file.filename,
            contentType: file.contentType,
            bytes: file.bytes.byteLength,
            url: "/download/a0",
          },
        ],
        results: sanitizeJobResults(result.results),
      });
    }),
  );
  return sent;
}

async function show(pageCount = 1) {
  const doc = await PDFDocument.create();
  for (let n = 0; n < pageCount; n++) doc.addPage([200, 200]);
  const bytes = await doc.save();
  const tool = getToolBySlug("pdf-to-svg")!;
  render(
    <InToolPage tool={tool}>
      <PdfToSvgWorkerPanel tool={tool} />
    </InToolPage>,
  );
  const input = await waitFor(() => {
    const found = readyFileInput();
    expect(found).not.toBeNull();
    return found!;
  }, WAIT);
  fireEvent.change(input, {
    target: {
      files: [
        new File([bytes as BlobPart], "plan.pdf", { type: "application/pdf" }),
      ],
    },
  });
}

async function press() {
  const button = await screen.findByRole("button", { name: RUN }, WAIT);
  await waitFor(
    () => expect(button).not.toHaveAttribute("aria-disabled", "true"),
    WAIT,
  );
  fireEvent.click(button);
}

const card = (name: string) => screen.findByRole("group", { name }, WAIT);

describe("PDF to SVG through its panel", TEST, () => {
  it("one page: an SVG with the letters as shapes, and no setting touched", async () => {
    const sent = stubNetwork("proof");
    await show();
    expect(screen.getByRole("radio", { name: "As shapes" })).toBeChecked();
    await press();
    await card("Your SVG is ready to download.");
    expect(sent).toEqual([
      { tool: "pdf-to-svg", options: { letters: "shapes" } },
    ]);
    fireEvent.click(screen.getByRole("button", { name: "Download plan.svg" }));
    expect(saved.map((file) => file.name)).toEqual(["plan.svg"]);
    expect(saved[0]!.blob.type).toBe("image/svg+xml");
    const svg = await saved[0]!.blob.text();
    expect(svg).toMatch(/^<svg /);
    expect(svg).not.toContain("<text");
  });

  it("letters as text and typed pages reach the job; two pages come in a ZIP", async () => {
    const sent = stubNetwork("proof");
    await show(3);
    fireEvent.click(screen.getByRole("radio", { name: "As text" }));
    fireEvent.change(screen.getByLabelText(/^Pages \(optional\)/), {
      target: { value: " 1, 3 " },
    });
    await press();
    await card("2 SVG files are ready, in one ZIP.");
    expect(sent[0]!.options).toEqual({ letters: "text", pages: "1, 3" });
    fireEvent.click(
      screen.getByRole("button", { name: "Download plan-svg.zip" }),
    );
    const zip = await JSZip.loadAsync(await saved[0]!.blob.arrayBuffer());
    expect(Object.keys(zip.files)).toEqual([
      "plan-page-1.svg",
      "plan-page-3.svg",
    ]);
    expect(await zip.file("plan-page-3.svg")!.async("text")).toContain("<text");
  });

  it("a finished file goes when a choice it was made with changes", async () => {
    stubNetwork("proof");
    await show(3);
    const pages = screen.getByLabelText(/^Pages \(optional\)/);
    for (const change of [
      () => fireEvent.click(screen.getByRole("radio", { name: "As text" })),
      () => fireEvent.change(pages, { target: { value: "2" } }),
    ]) {
      await press();
      await screen.findByRole("button", { name: /^Download plan/ }, WAIT);
      change();
      expect(screen.queryByRole("button", { name: /^Download/ })).toBeNull();
    }
  });

  it("a page the PDF does not have is refused before anything uploads", async () => {
    const sent = stubNetwork("proof");
    await show(2);
    fireEvent.change(screen.getByLabelText(/^Pages \(optional\)/), {
      target: { value: "1-9" },
    });
    await press();
    expect(await screen.findByRole("alert", {}, WAIT)).toHaveTextContent(
      /This PDF has 2 pages/,
    );
    expect(sent).toEqual([]);
    expect(
      vi.mocked(fetch).mock.calls.some(([url]) => url === "/api/uploads"),
    ).toBe(false);
  });

  it("names the scanned page and the page that is too large", async () => {
    stubNetwork([mutoolProofPage("shapes"), SCAN, null]);
    await show(3);
    await press();
    const done = await card("2 SVG files are ready, in one ZIP.");
    expect(done).toHaveTextContent(/Page 2 is only a picture in its SVG file/);
    expect(done).toHaveTextContent(/Page 3 is not in the download\./);
    expect(done).toHaveTextContent(/too large for an SVG/);
  });

  it("does not run on a worker that does not prove it", async () => {
    stubNetwork("proof", { ...READY_WORKER_STATUS, pdfToSvg: undefined });
    const tool = getToolBySlug("pdf-to-svg")!;
    render(
      <InToolPage tool={tool}>
        <PdfToSvgWorkerPanel tool={tool} />
      </InToolPage>,
    );
    const png = await screen.findByRole(
      "link",
      { name: "PDF to PNG", hidden: true },
      WAIT,
    );
    expect(png).toHaveAttribute("href", "/tools/pdf-to-png");
    expect(png.parentElement).toHaveTextContent(
      "Our server cannot make SVG files right now. PDF to PNG still works, in your browser.",
    );
    expect(readyFileInput()).toBeNull();
  });
});

describe("what the card says", () => {
  const none: PdfToSvgResultMeta = {
    pageCount: 9,
    letters: "shapes",
    made: [1, 2],
    pictureOnly: [],
    leftOut: { tooLarge: [], unreadable: [], notReached: [] },
  };
  const say = (part: Partial<PdfToSvgResultMeta>) =>
    svgResultLines({ ...none, ...part });

  it("nothing when all went well, or when the worker did not say", () => {
    expect(say({})).toEqual([]);
    expect(svgResultLines(undefined)).toEqual([]);
    expect(svgReadySentence(undefined)).toBe("Your SVG is ready to download.");
  });

  it("counts right for one page and for several", () => {
    expect(say({ pageCount: 1, made: [1], pictureOnly: [1] })[0]).toBe(
      "This page is only a picture in its SVG file, as a scan is. There are no lines or letters to change.",
    );
    expect(say({ pictureOnly: [1, 2] })[0]).toBe(
      "Pages 1–2 are only pictures in their SVG files, as a scan is. There are no lines or letters to change.",
    );
  });

  it("says when a page has nothing on it", () => {
    expect(say({ pageCount: 1, made: [1], empty: [1] })).toEqual([
      "This page is blank in its SVG file. Our server found nothing on it that can be seen.",
    ]);
    expect(say({ empty: [1, 2] })).toEqual([
      "Pages 1–2 are blank in their SVG files. Our server found nothing on them that can be seen.",
    ]);
  });

  it("says which pages to compare with the PDF", () => {
    expect(say({ pageCount: 1, made: [1], compare: [1] })).toEqual([
      "This page may look different from the PDF where a pattern repeats, where letters have an outline or where there is a picture. Compare it with your PDF.",
    ]);
    expect(say({ compare: [1, 2] })).toEqual([
      "Pages 1–2 may look different from the PDF where a pattern repeats, where letters have an outline or where there is a picture. Compare them with your PDF.",
    ]);
  });

  it("lists no more than twelve runs of pages", () => {
    const odd = Array.from({ length: 20 }, (_, i) => 2 * i + 1);
    expect(say({ pictureOnly: odd })[0]).toMatch(
      /^Pages 1, 3, 5, 7, 9, 11, 13, 15, 17, 19, 21 and 23 and 8 more are only/,
    );
  });

  it("says when print colours stayed as they were, and when nobody could look", () => {
    expect(say({ printColours: "kept" })).toEqual([
      "This PDF has colours made for print, and our server could not turn them into screen colours. They may look brighter in the SVG than in the PDF.",
    ]);
    expect(say({ printColours: "unchecked" })).toEqual([
      "Our server could not check this PDF for colours made for print. If it has any, they may look brighter in the SVG than in the PDF.",
    ]);
  });

  it("gives each reason its own line, and says when there are more", () => {
    const many = Array.from({ length: MAX_LEFT_OUT_LISTED }, (_, i) => i + 201);
    const lines = say({
      leftOut: { tooLarge: [3, 4], unreadable: [5], notReached: many },
    });
    expect(lines).toEqual([
      "Pages 3–4 are not in the download. The drawing on each is too large for an SVG. PDF to PNG can make a picture of it.",
      "Page 5 is not in the download. Our server could not draw it in full. Repair PDF may help.",
      `Pages 201–${200 + MAX_LEFT_OUT_LISTED}, and more, are not in the download. One run stops at 200 pages, or earlier when the files get large or take long. Type these pages in the Pages field and run it again.`,
    ]);
  });
});
