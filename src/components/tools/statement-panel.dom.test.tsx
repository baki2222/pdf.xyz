// @native-canvas
// @vitest-environment jsdom
/**
 * Bank Statement to Excel, press to file, through the REAL client, processor
 * and engine over a stubbed network (audit catalogue-missing-tools#11,
 * 2026-12-26). The pages are the six layouts of
 * `@/tests/fixtures/statement-layouts`; what is read back is the file the
 * Download button hands over.
 */
import { InToolPage } from "@/tests/in-tool-page";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { getToolBySlug } from "@/lib/tools";
import { sanitizeJobResults } from "@/lib/jobs/results";
import { resetTelemetry } from "@/lib/telemetry/track";
import { readWorkbookSheets } from "@/lib/workers/ooxml/workbook-read";
import { createTableExtractProcessor } from "@/lib/workers/processor/table-extract";
import type { PdfLayoutPage } from "@/lib/workers/table-extract/detect";
import type { WorkerStatus } from "@/lib/workers/status";
import { READY_WORKER_STATUS } from "@/tests/ready-worker-status";
import { readyFileInput } from "@/tests/worker-ready";
import { gridPage, statementPages } from "@/tests/fixtures/statement-layouts";
import { TableExtractWorkerPanel } from "./table-extract-worker-panel";

/** The lazy card, JSZip and the fixtures load cold in the first test. */
const WAIT = { timeout: 15_000 };
const TEST = { timeout: 60_000 };
const RUN = "Make the Excel sheet";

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

/** `spoil`: a download that is no ZIP. */
function stubNetwork(
  pages: PdfLayoutPage[],
  { status = READY_WORKER_STATUS as WorkerStatus, spoil = false } = {},
) {
  const sent: { tool: string; options: Record<string, unknown> }[] = [];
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
      if (url === "/api/worker/status") return json(status);
      if (url === "/api/uploads")
        return json({
          sessionId: "s1",
          tool: "extract-tables",
          slots: [
            {
              fileId: "f1",
              filename: "january.pdf",
              url: "/upload/f1",
              method: "PUT",
              headers: {},
            },
          ],
        });
      if (url === "/upload/f1") return json({});
      if (url === "/download/a0")
        return { ...json({}), arrayBuffer: async () => output.slice().buffer };
      if (url !== "/api/jobs") throw new Error(`unexpected fetch ${url}`);
      const body = JSON.parse(
        new TextDecoder().decode(init!.body as ArrayBuffer),
      );
      sent.push({ tool: body.tool, options: body.options });
      const result = await createTableExtractProcessor({
        extractLayout: async () => ({ pageCount: pages.length, pages }),
        tesseractPages: async () => new Set<number>(),
      }).process({
        tool: body.tool,
        options: body.options,
        inputs: [
          {
            fileId: "f1",
            filename: "january.pdf",
            contentType: "application/pdf",
            bytes: new TextEncoder().encode("%PDF-1.4"),
          },
        ],
      });
      const base = {
        jobId: "job_1",
        tool: body.tool,
        capability: "worker",
        progress: 100,
        createdAt: "2026-12-26T00:00:00.000Z",
        updatedAt: "2026-12-26T00:00:00.000Z",
      };
      if (!result.ok)
        return json({ ...base, status: "failed", error: result.error });
      const file = result.artifacts[0]!;
      output = spoil ? new TextEncoder().encode("not a ZIP") : file.bytes;
      return json({
        ...base,
        status: "completed",
        artifacts: [
          {
            artifactId: "a0",
            filename: file.filename,
            contentType: file.contentType,
            bytes: output.byteLength,
            url: "/download/a0",
            expiresAt: "2026-12-26T01:00:00.000Z",
          },
        ],
        results: sanitizeJobResults(result.results),
      });
    }),
  );
  return sent;
}

function show(slug = "bank-statement-to-excel") {
  const tool = getToolBySlug(slug)!;
  render(
    <InToolPage tool={tool}>
      <TableExtractWorkerPanel tool={tool} />
    </InToolPage>,
  );
}

async function runFile() {
  const input = await waitFor(() => {
    const found = readyFileInput();
    if (!found) throw new Error("no file input yet");
    return found;
  }, WAIT);
  fireEvent.change(input, {
    target: {
      files: [
        new File(["%PDF-1.4"], "january.pdf", { type: "application/pdf" }),
      ],
    },
  });
  const run = screen.getByRole("button", { name: RUN });
  await waitFor(
    () => expect(run).not.toHaveAttribute("aria-disabled", "true"),
    WAIT,
  );
  fireEvent.click(run);
}

describe("Bank Statement to Excel's panel", TEST, () => {
  it("sends the setting, and hands over the workbook and the CSV by name", async () => {
    const sent = stubNetwork(await statementPages("wrapped"));
    show();
    await runFile();
    // The card's sentence is also announced, so it is on the page twice.
    await screen.findAllByText(
      "Your sheet is ready, with 11 payments.",
      {},
      WAIT,
    );
    expect(sent).toEqual([
      { tool: "extract-tables", options: { statement: true } },
    ]);
    expect(
      screen.getByText(
        "We added up the payments, and they match the balances the statement prints.",
      ),
    ).toBeInTheDocument();
    // The first rows, and no choice that belongs to Extract Tables.
    expect(
      screen.getByRole("columnheader", { name: "Money out" }),
    ).toBeInTheDocument();
    expect(
      screen.queryByLabelText(/Combine tables into one sheet/),
    ).not.toBeInTheDocument();

    fireEvent.click(
      screen.getByRole("button", { name: "Download january.xlsx" }),
    );
    fireEvent.click(
      screen.getByRole("button", { name: "Download january.csv" }),
    );
    await waitFor(() =>
      expect(saved.map((s) => s.name)).toEqual(["january.xlsx", "january.csv"]),
    );
    const [book] = await readWorkbookSheets(
      new Uint8Array(await saved[0]!.blob.arrayBuffer()),
    );
    expect(book!.name).toBe("Transactions");
    expect(book!.sheet.rows[0]!.cells.map((c) => c.value)).toEqual([
      "Date",
      "Description",
      "Money out",
      "Money in",
      "Balance",
    ]);
    const csv = new TextDecoder().decode(await saved[1]!.blob.arrayBuffer());
    expect(csv).toContain("ACME TRADING LTD SALARY JAN");
  });

  it("names the rows whose balance is wrong, and what stayed text", async () => {
    stubNetwork([
      gridPage([
        ["Date", "Description", "Debit", "Credit", "Balance"],
        ["01 JAN", "OPENING", "", "", "100.00"],
        ["02 JAN", "SHOP", "10.00", "", "90.00"],
        ["03 JAN", "CAFE", "10.00", "", "79.00"],
      ]),
    ]);
    show();
    await runFile();
    expect(
      await screen.findByText(
        /The balance does not follow from the row before it in row 4 of the sheet “Transactions”/,
        {},
        WAIT,
      ),
    ).toBeInTheDocument();
    expect(screen.getByText(/dates stayed text, as printed/)).toBeVisible();
    expect(screen.queryByText(/they match the balances/)).toBeNull();
  });

  it("a PDF with a table but no payments says so and offers Extract Tables", async () => {
    stubNetwork([
      gridPage([
        ["Account", "Interest rate"],
        ["Current", "0.10%"],
        ["Savings", "2.40%"],
      ]),
    ]);
    show();
    await runFile();
    expect(
      await screen.findByRole("link", { name: "Open Extract Tables" }, WAIT),
    ).toHaveAttribute("href", "/tools/extract-tables");
  });

  it("a ZIP this page cannot open is offered as it is", async () => {
    stubNetwork(await statementPages("wrapped"), { spoil: true });
    show();
    await runFile();
    expect(
      await screen.findByRole(
        "button",
        { name: "Download january-tables.zip" },
        WAIT,
      ),
    ).toBeInTheDocument();
  });

  it("does not run on a worker that does not prove it; Extract Tables does", async () => {
    const older = { ...READY_WORKER_STATUS, bankStatement: undefined };
    stubNetwork([], { status: older });
    show();
    expect(
      await screen.findByText(
        "Our server cannot read bank statements right now. Extract Tables still works.",
        {},
        WAIT,
      ),
    ).toBeInTheDocument();
    expect(readyFileInput()).toBeNull();
    cleanup();
    // The control: the same worker runs the panel's other page.
    show("extract-tables");
    await waitFor(() => expect(readyFileInput()).not.toBeNull(), WAIT);
  });
});
