// @vitest-environment jsdom
/**
 * A page opened in the minutes after a deploy, while the new worker still
 * proves what it can do (`lib/workers/daemon/warm-start.ts`): it says so, the
 * tool can be used, and an option is offered when its proof has answered, with
 * no reload. It is not drawn until the visitor asks: it comes in above Run, and
 * Run went 205 px down under a finger (PowerPoint to PDF at 375 px, 2026-12-23).
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { getToolBySlug } from "@/lib/tools";
import { InToolPage } from "@/tests/in-tool-page";
import { READY_WORKER_STATUS } from "@/tests/ready-worker-status";
import { HtmlRenderWorkerPanel } from "./html-render-worker-panel";
import { OcrWorkerPanel } from "./ocr-worker-panel";
import { OfficeConversionWorkerPanel } from "./office-conversion-worker-panel";
import { resetWorkerStatusForTests } from "./use-worker-status";

afterEach(() => {
  vi.unstubAllGlobals();
  resetWorkerStatusForTests();
});

const NOTE = /our server has just restarted/i;
const ADS = /hide common ads/i;
const MORE = /our server now offers more for this tool/i;
const UPDATE = { name: "Update this page" };

/** The page, over a worker whose next answers are these. */
const PANELS = {
  "webpage-to-pdf": HtmlRenderWorkerPanel,
  "word-to-pdf": OfficeConversionWorkerPanel,
  "ocr-pdf": OcrWorkerPanel,
};
function open(slug: keyof typeof PANELS, ...answers: object[]) {
  const idle = () => {};
  let go = idle;
  resetWorkerStatusForTests({
    sleep: () => new Promise((resolve) => (go = resolve)),
  });
  let n = 0;
  vi.stubGlobal("fetch", async () =>
    Response.json({
      ...READY_WORKER_STATUS,
      ...answers[Math.min(n++, answers.length - 1)],
    }),
  );
  const tool = getToolBySlug(slug)!;
  const Panel = PANELS[slug];
  render(
    <InToolPage tool={tool}>
      <Panel tool={tool} />
    </InToolPage>,
  );
  /** The wait between two questions is over. */
  const later = async () => {
    await waitFor(() => expect(go).not.toBe(idle));
    const wake = go;
    go = idle;
    wake();
  };
  return { later, asked: () => n };
}

describe("a page while the worker is still proving", () => {
  it("says so, offers nothing unproved, and has a button for the rest when it is ready", async () => {
    const page = open(
      "webpage-to-pdf",
      { proving: true, htmlAdBlock: false },
      { htmlAdBlock: true },
    );
    expect(await screen.findByText(NOTE)).toHaveAttribute("role", "status");
    expect(screen.queryByText(ADS)).toBeNull();
    // Not the box of a tool that is not there.
    expect(screen.queryByText(/not enabled|unavailable/i)).toBeNull();
    await page.later();
    const update = await screen.findByRole("button", UPDATE);
    expect(screen.getByText(MORE)).toHaveAttribute("role", "status");
    expect(screen.queryByText(NOTE)).toBeNull();
    expect(screen.queryByText(ADS)).toBeNull();
    // The focus lands on what came.
    fireEvent.click(update);
    const box = await screen.findByRole("checkbox", { name: ADS });
    await waitFor(() => expect(box).toHaveFocus());
    expect(screen.queryByText(MORE)).toBeNull();
  });

  it("says it beside a list of files as well, where the same options are missing", async () => {
    const page = open(
      "word-to-pdf",
      { proving: true },
      { wordExportOptions: true },
    );
    expect(await screen.findByText(NOTE)).toBeInTheDocument();
    const input =
      document.querySelector<HTMLInputElement>('input[type="file"]')!;
    fireEvent.change(input, {
      target: {
        files: ["one.docx", "two.docx"].map(
          (name) => new File([new Uint8Array([0x50, 0x4b, 3, 4])], name),
        ),
      },
    });
    expect(await screen.findByText(/two\.docx/)).toBeInTheDocument();
    expect(screen.getByText(NOTE)).toBeInTheDocument();
    expect(screen.queryByLabelText("PDF type")).toBeNull();
    await page.later();
    fireEvent.click(await screen.findByRole("button", UPDATE));
    expect(await screen.findByLabelText("PDF type")).toBeInTheDocument();
    expect(screen.getByText(/two\.docx/)).toBeInTheDocument();
  });

  it("a page opened between two workers is offered what the new one has", async () => {
    const { pipeline } = READY_WORKER_STATUS;
    const page = open(
      "word-to-pdf",
      { pipeline: { ...pipeline, verdict: "configured" } },
      { wordExportOptions: true },
    );
    await page.later();
    // Run is live there too: it goes by what is set up.
    fireEvent.click(await screen.findByRole("button", UPDATE));
    expect(await screen.findByLabelText("PDF type")).toBeInTheDocument();
  });

  it("a tool that cannot run yet takes the answer without being asked", async () => {
    const { ocr, pipeline } = READY_WORKER_STATUS;
    const page = open(
      "ocr-pdf",
      {
        ocr: { ...ocr, available: false },
        pipeline: { ...pipeline, verdict: "configured" },
      },
      { ocrOwnerPassword: true },
    );
    expect(await screen.findByText(/not enabled/i)).toBeInTheDocument();
    await page.later();
    await waitFor(() => expect(screen.queryByText(/not enabled/i)).toBeNull());
    expect(screen.getByText("Available")).toBeInTheDocument();
    expect(screen.queryByRole("button", UPDATE)).toBeNull();
  });

  it("another tool's proof is not this page's news", async () => {
    const page = open(
      "word-to-pdf",
      { proving: true },
      { proving: true, pptExportOptions: true, sheetPageSetupAnyFormat: true },
    );
    expect(await screen.findByText(NOTE)).toBeInTheDocument();
    await page.later();
    // The next question is asked only after that answer has been judged.
    await waitFor(() => expect(page.asked()).toBeGreaterThanOrEqual(2));
    await page.later();
    await waitFor(() => expect(page.asked()).toBeGreaterThanOrEqual(3));
    expect(screen.getByText(NOTE)).toBeInTheDocument();
    expect(screen.queryByRole("button", UPDATE)).toBeNull();
  });

  it("control: a worker that has proved everything gets no note", async () => {
    open("webpage-to-pdf", { htmlAdBlock: true });
    expect(await screen.findByText(ADS)).toBeInTheDocument();
    expect(screen.queryByText(NOTE)).toBeNull();
  });
});
