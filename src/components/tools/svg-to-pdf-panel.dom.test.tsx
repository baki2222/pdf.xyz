// @vitest-environment jsdom
/**
 * SVG to PDF, press to file, through the REAL client, processor and engine
 * over a stubbed network (audit catalogue-missing-tools#10, 2026-12-27).
 * Chromium is played (`played-drawing-printer`).
 */
import { InToolPage } from "@/tests/in-tool-page";
import { withAppRouter } from "@/tests/app-router";
import { playedDrawingPrinter, smallSvg } from "@/tests/played-drawing-printer";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { PDFDocument } from "pdf-lib";
import { DropLayer } from "@/components/intent/drop-layer";
import { getToolBySlug } from "@/lib/tools";
import { sanitizeJobResults } from "@/lib/jobs/results";
import { MAX_DRAWINGS } from "@/lib/jobs/svg-to-pdf-options";
import type { DrawingReport } from "@/lib/jobs/svg-to-pdf-results";
import { resetTelemetry } from "@/lib/telemetry/track";
import { createSvgToPdfProcessor } from "@/lib/workers/processor/svg-to-pdf";
import type { WorkerStatus } from "@/lib/workers/status";
import { READY_WORKER_STATUS } from "@/tests/ready-worker-status";
import { readyFileInput } from "@/tests/worker-ready";
import { pdfReadySentence, pdfResultLines } from "./svg-to-pdf-lines";
import { SvgToPdfWorkerPanel } from "./svg-to-pdf-worker-panel";

const WAIT = { timeout: 15_000 };
const TEST = { timeout: 60_000 };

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

function stubNetwork(
  printer = playedDrawingPrinter(),
  status: WorkerStatus = READY_WORKER_STATUS,
) {
  const sent: { inputs: string[]; options: Record<string, unknown> }[] = [];
  const files = new Map<string, { name: string; bytes: Uint8Array }>();
  let output: Uint8Array = new Uint8Array();
  const json = (body: unknown) => ({
    ok: true,
    status: 200,
    json: async () => body,
    arrayBuffer: async () => new ArrayBuffer(0),
  });
  const read = (body: unknown) =>
    JSON.parse(
      typeof body === "string"
        ? body
        : new TextDecoder().decode(body as ArrayBuffer),
    );
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init?: { body?: ArrayBuffer }) => {
      if (url === "/api/worker/status") return json(status);
      if (url === "/api/uploads") {
        const { filename } = read(init!.body).files[0];
        const fileId = `f${files.size + 1}`;
        files.set(fileId, { name: filename, bytes: new Uint8Array() });
        return json({
          sessionId: "s1",
          tool: "svg-to-pdf",
          slots: [
            {
              fileId,
              filename,
              url: `/upload/${fileId}`,
              method: "PUT",
              headers: {},
            },
          ],
        });
      }
      if (url.startsWith("/upload/")) {
        files.get(url.slice(8))!.bytes = new Uint8Array(
          await new Response(init!.body).arrayBuffer(),
        );
        return json({});
      }
      if (url === "/download/a0")
        return { ...json({}), arrayBuffer: async () => output.slice().buffer };
      if (url !== "/api/jobs") throw new Error(`unexpected fetch ${url}`);
      const body = read(init!.body);
      sent.push({ inputs: body.inputs, options: body.options });
      const result = await createSvgToPdfProcessor({ printer }).process({
        tool: body.tool,
        options: body.options,
        inputs: (body.inputs as string[]).map((fileId) => ({
          fileId,
          filename: files.get(fileId)!.name,
          contentType: "image/svg+xml",
          bytes: files.get(fileId)!.bytes,
        })),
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

const svgFile = (name: string, width = 200, height = 100) =>
  new File([smallSvg(width, height)], name, { type: "image/svg+xml" });

function open() {
  const tool = getToolBySlug("svg-to-pdf")!;
  render(
    <InToolPage tool={tool}>
      <SvgToPdfWorkerPanel tool={tool} />
    </InToolPage>,
  );
}
async function add(...files: File[]) {
  const input = await waitFor(() => {
    const found = readyFileInput();
    expect(found).not.toBeNull();
    return found!;
  }, WAIT);
  fireEvent.change(input, { target: { files } });
  await screen.findByRole("list", { name: "Pages, in order" }, WAIT);
}
async function press() {
  const button = await screen.findByRole(
    "button",
    { name: "Convert to PDF" },
    WAIT,
  );
  await waitFor(
    () => expect(button).not.toHaveAttribute("aria-disabled", "true"),
    WAIT,
  );
  fireEvent.click(button);
}
const order = () =>
  screen
    .getAllByRole("button", { name: /^Remove / })
    .map((b) => b.getAttribute("aria-label")!.slice(7));
const download = () =>
  screen.findByRole("button", { name: /^Download .*\.pdf$/ }, WAIT);
const sizes = async (blob: Blob) =>
  (await PDFDocument.load(await blob.arrayBuffer()))
    .getPages()
    .map((p) => [p.getWidth(), p.getHeight()]);

describe("SVG to PDF through its panel", TEST, () => {
  it("one drawing: a page of its own size, with no setting touched", async () => {
    const sent = stubNetwork();
    open();
    await add(svgFile("plan.svg"));
    await press();
    fireEvent.click(await download());
    expect(sent).toHaveLength(1);
    expect(sent[0]!.inputs).toEqual(["f1"]);
    expect(saved.map((s) => s.name)).toEqual(["plan.pdf"]);
    expect(saved[0]!.blob.type).toBe("application/pdf");
    expect(await sizes(saved[0]!.blob)).toEqual([[150, 75]]);
    expect(
      screen.getByText("Page size: 52.9 × 26.5 mm (150 × 75 pt)"),
    ).toBeVisible();
  });

  it("several drawings: one job, one PDF, in the order shown", async () => {
    const sent = stubNetwork();
    open();
    await add(
      svgFile("a.svg", 100, 100),
      svgFile("b.svg", 200, 100),
      svgFile("c.svg", 300, 100),
      svgFile("d.svg", 400, 100),
    );
    fireEvent.click(screen.getByRole("button", { name: "Move c.svg up" }));
    fireEvent.click(screen.getByRole("button", { name: "Move a.svg down" }));
    fireEvent.click(screen.getByRole("button", { name: "Remove d.svg" }));
    expect(order()).toEqual(["c.svg", "a.svg", "b.svg"]);
    await press();
    fireEvent.click(await download());
    expect(sent).toHaveLength(1);
    expect(saved[0]!.name).toBe("drawings.pdf");
    expect(await sizes(saved[0]!.blob)).toEqual([
      [225, 75],
      [75, 75],
      [150, 75],
    ]);
  });

  // Found 2026-12-28: pressing Remove on the keyboard sent it to the top of
  // the page, and a moved drawing said nothing.
  it("offers every kind of file the tool is listed for", async () => {
    stubNetwork();
    open();
    await waitFor(() => expect(readyFileInput()).not.toBeNull(), WAIT);
    const kinds = readyFileInput()!.accept.split(",");
    const listed = getToolBySlug("svg-to-pdf")!.accept;
    expect(listed.length).toBeGreaterThan(1);
    for (const kind of listed)
      expect(kinds).toContain(`.${kind.toLowerCase()}`);
  });

  it("the keyboard keeps its place in the list, and hears where a drawing went", async () => {
    stubNetwork();
    open();
    await add(svgFile("a.svg"), svgFile("b.svg"), svgFile("c.svg"));
    const pressed = (name: string) => {
      const button = screen.getByRole("button", { name });
      button.focus();
      fireEvent.click(button);
    };
    pressed("Move a.svg down");
    expect(screen.getByText("a.svg is now page 2 of 3.")).toHaveAttribute(
      "role",
      "status",
    );
    expect(
      screen.getByRole("button", { name: "Move a.svg down" }),
    ).toHaveFocus();
    pressed("Remove a.svg");
    expect(screen.queryByText(/is now page/)).toBeNull();
    expect(screen.getByRole("button", { name: "Remove c.svg" })).toHaveFocus();
    pressed("Remove c.svg");
    expect(screen.getByRole("button", { name: "Remove b.svg" })).toHaveFocus();
    pressed("Remove b.svg");
    expect(
      screen.getByRole("button", { name: "Convert to PDF" }),
    ).toHaveFocus();
  });

  it("the page, the direction and the size reach the job", async () => {
    const sent = stubNetwork();
    open();
    await add(svgFile("plan.svg"));
    // Nothing to turn or fill while the page is the drawing's own.
    expect(screen.queryByRole("group", { name: "Direction" })).toBeNull();
    fireEvent.click(screen.getByRole("radio", { name: /^A4/ }));
    const inGroup = (name: string) =>
      screen.getByRole("group", { name }).querySelectorAll("input");
    fireEvent.click(inGroup("Direction")[1]!);
    fireEvent.click(inGroup("Size of the drawing")[1]!);
    await press();
    await download();
    expect(sent[0]!.options).toEqual({
      page: "a4",
      turn: expect.stringMatching(/^(portrait|landscape)$/),
      fit: "own",
    });
  });

  it("offers the length of a px where it changes the size, and sends it", async () => {
    const sent = stubNetwork();
    open();
    await add(svgFile("plan.svg"));
    fireEvent.click(screen.getByRole("radio", { name: /^A4/ }));
    expect(
      screen.queryByRole("group", { name: "Pixels to an inch" }),
    ).toBeNull();
    fireEvent.click(screen.getByRole("radio", { name: /^Same as/ }));
    const group = screen.getByRole("group", { name: "Pixels to an inch" });
    expect(group).toHaveAccessibleDescription(/size is in pixels/);
    fireEvent.click(screen.getByRole("radio", { name: /^72/ }));
    await press();
    await download();
    expect(sent[0]!.options).toEqual({ density: "72" });
  });

  it("a file dropped anywhere on the page is added after the others", async () => {
    stubNetwork();
    render(withAppRouter(<DropLayer />));
    open();
    await add(svgFile("a.svg"));
    const dataTransfer = {
      types: ["Files"],
      files: [svgFile("b.svg")],
      items: [{ kind: "file", type: "image/svg+xml" }],
      dropEffect: "none",
    };
    for (const type of ["dragenter", "dragover", "drop"]) {
      const event = new Event(type, { bubbles: true, cancelable: true });
      Object.assign(event, { dataTransfer });
      act(() => void document.body.dispatchEvent(event));
    }
    await waitFor(() => expect(order()).toEqual(["a.svg", "b.svg"]), WAIT);
  });

  it("a finished file goes when a choice or the list changes", async () => {
    stubNetwork();
    open();
    await add(svgFile("a.svg"), svgFile("b.svg"));
    for (const change of [
      () => fireEvent.click(screen.getByRole("radio", { name: /^A3/ })),
      () =>
        fireEvent.click(screen.getByRole("button", { name: "Move b.svg up" })),
      () =>
        fireEvent.click(screen.getByRole("button", { name: "Remove b.svg" })),
    ]) {
      await press();
      await download();
      change();
      expect(screen.queryByRole("button", { name: /^Download/ })).toBeNull();
    }
  });

  it("names the files past the most one PDF takes", async () => {
    stubNetwork();
    open();
    await add(
      ...Array.from({ length: MAX_DRAWINGS + 1 }, (_, i) =>
        svgFile(`d${i + 1}.svg`),
      ),
    );
    expect(order()).toHaveLength(MAX_DRAWINGS);
    expect(
      screen.getByText(/One PDF takes 20 drawings\. Not added: d21\.svg\./),
    ).toBeVisible();
  });

  it("says what is missing, and why a drawing was refused", async () => {
    stubNetwork(
      playedDrawingPrinter((_, i) =>
        i === 0
          ? {
              inspection: {
                links: {
                  pictures: ["https://example.com/logo.png"],
                  drawings: [],
                  stylesheets: [],
                  pages: [],
                },
              },
            }
          : { look: "broken" },
      ),
    );
    open();
    await add(svgFile("a.svg"));
    await press();
    await download();
    expect(
      screen.getByText(
        /1 picture that the drawing only links to is missing: logo\.png\. We don't fetch links\./,
      ),
    ).toBeVisible();
    await add(svgFile("b.svg"));
    await waitFor(() => expect(order()).toEqual(["a.svg", "b.svg"]), WAIT);
    await press();
    expect(await screen.findByRole("alert", {}, WAIT)).toHaveTextContent(
      /b\.svg can't be drawn/,
    );
    expect(screen.queryByRole("button", { name: /^Download/ })).toBeNull();
  });

  it("does not run on a worker that does not prove it", async () => {
    stubNetwork(undefined, { ...READY_WORKER_STATUS, svgToPdf: undefined });
    open();
    const other = await screen.findByRole(
      "link",
      { name: "PNG to PDF", hidden: true },
      WAIT,
    );
    expect(other).toHaveAttribute("href", "/tools/png-to-pdf");
    expect(readyFileInput()).toBeNull();
  });
});

describe("what the card says", () => {
  const plain: DrawingReport = { width: 72, height: 36 };
  const say = (part: Partial<DrawingReport>, before = 0) =>
    pdfResultLines({
      drawings: [...Array(before).fill(plain), { ...plain, ...part }],
    }).at(-1)!.lines;

  it("the size alone when all went well, nothing when the worker did not say", () => {
    expect(pdfResultLines({ drawings: [plain] })).toEqual([
      { size: "Page size: 25.4 × 12.7 mm (72 × 36 pt)", lines: [] },
    ]);
    expect(pdfResultLines(undefined)).toEqual([]);
    expect(pdfReadySentence(undefined)).toBe("Your PDF is ready to download.");
    expect(pdfReadySentence({ drawings: [plain, plain] })).toBe(
      "Your PDF is ready, with 2 pages.",
    );
  });

  it("each thing that is not as in the file, in a line of its own", () => {
    expect(say({ shrunkTo: 80 })).toEqual([
      "The drawing is at 80% of its own size, because at full size it does not fit on the page.",
    ]);
    expect(
      say(
        {
          links: { pictures: { count: 7, names: ["a.png", "b.png"] } },
        },
        1,
      ),
    ).toEqual([
      "7 pictures that the drawing on page 2 only links to are missing: a.png, b.png and 5 more. We don't fetch links. Save the SVG with everything embedded to include them.",
    ]);
    expect(
      say({ fonts: [{ wanted: "Brand", used: "Arimo" }], moreFonts: 2 })[0],
    ).toMatch(/: Brand was replaced by Arimo, and 2 more\. The letters look/);
    expect(say({ density: 72, width: 446.25, height: 631.5 })).toEqual([
      "Check the size. The drawing was probably made with 72 pixels to an inch, and it was printed with 96. If it should be 209.9 × 297 mm, choose 72 under Pixels to an inch and convert again.",
    ]);
    expect(say({ textInEffects: true, joinedLetters: true })).toEqual([
      expect.stringMatching(/^Text under a shadow.* You can't select/),
      expect.stringMatching(/Bengali or Hindi, looks right but gives wrong/),
    ]);
    expect(say({ patterns: true, animated: true, scripted: true })).toEqual([
      expect.stringMatching(/pattern .* printed as a picture/),
      "The drawing shows the start of an animation. A PDF page can't move.",
      expect.stringMatching(/^The script in the drawing was not run/),
    ]);
  });
});
