import { test, expect, type Page, type Route } from "@playwright/test";
import { readFile } from "node:fs/promises";
import { fileInput, makePdfBytes, waitForHydration } from "./helpers";
import { injectAxe } from "./axe-inject";
import { CONSENT_STORAGE_KEY } from "../src/lib/analytics/consent";
import { READY_WORKER_STATUS } from "../src/tests/ready-worker-status";
import {
  placeTablesOnPage,
  type PdfLayoutPage,
} from "../src/lib/workers/table-extract/detect";
import { runTableExtract } from "../src/lib/workers/table-extract/engine";
import words from "../src/tests/fixtures/statement-words.json";

/**
 * Bank Statement to Excel through the SERVED page (audit
 * catalogue-missing-tools#11, 2026-12-26), with the worker mocked at the wire
 * and its answer written by the REAL engine from a captured three-page
 * statement: the file a visitor saves is a workbook, not a ZIP, and the card
 * neither scrolls the page sideways on a phone nor fails axe.
 */
const PAGES: PdfLayoutPage[] = words.wrapped.pages.map((page, i) => ({
  pageNumber: i + 1,
  width: page.width,
  height: page.height,
  items: page.words.map((word) => {
    const [text, x, y, width, height] = word as [
      string,
      number,
      number,
      number,
      number,
    ];
    return { text, x, y, width, height };
  }),
}));

const json = (route: Route, body: unknown) =>
  route.fulfill({
    status: 200,
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });

async function mockWorker(page: Page, proven: boolean) {
  const run = await runTableExtract(
    new Uint8Array([1]),
    {
      extractLayout: async () => ({ pageCount: PAGES.length, pages: PAGES }),
      tesseractPages: async () => new Set<number>(),
    },
    undefined,
    { combine: false, statement: true },
  );
  if (!run.ok) throw new Error(run.kind);
  const sent: unknown[] = [];
  await page.route("**/api/worker/status", (route) =>
    json(route, { ...READY_WORKER_STATUS, bankStatement: proven }),
  );
  const later = new Date(Date.now() + 3_600_000).toISOString();
  const retention = { inputTtlMinutes: 0, outputTtlMinutes: 60 };
  await page.route("**/api/uploads", (route) =>
    json(route, {
      sessionId: "ses_b1",
      tool: "extract-tables",
      slots: [
        {
          fileId: "file_b1",
          filename: "in",
          url: "/__e2e/statement-upload/1",
          method: "PUT",
          headers: {},
        },
      ],
      expiresAt: later,
      retention,
    }),
  );
  await page.route("**/__e2e/statement-upload/**", (route) => json(route, {}));
  await page.route("**/__e2e/statement-download", (route) =>
    route.fulfill({
      status: 200,
      headers: { "content-type": "application/zip" },
      body: Buffer.from(run.output),
    }),
  );
  const now = new Date().toISOString();
  const job = {
    jobId: "job_b1",
    tool: "extract-tables",
    capability: "worker",
    status: "completed",
    progress: 100,
    createdAt: now,
    updatedAt: now,
    expiresAt: later,
    retention,
    artifacts: [
      {
        artifactId: "art_b1",
        filename: "january-tables.zip",
        contentType: "application/zip",
        bytes: run.output.byteLength,
        url: "/__e2e/statement-download",
        expiresAt: later,
      },
    ],
    results: { tables: run.findings },
  };
  await page.route("**/api/jobs", async (route) => {
    if (route.request().method() !== "POST") return route.fallback();
    sent.push(route.request().postDataJSON());
    await json(route, job);
  });
  await page.route("**/api/jobs/job_b1", (route) => json(route, job));
  return sent;
}

test.beforeEach(async ({ page }) => {
  await page.addInitScript((key) => {
    window.localStorage.setItem(key, "denied");
  }, CONSENT_STORAGE_KEY);
});

for (const viewport of [null, { width: 375, height: 812 }] as const) {
  const at = viewport ? ` at ${viewport.width}x${viewport.height}` : "";
  test(`a statement comes back as an Excel file${at}`, async ({ page }) => {
    // Health: the capture is a statement the detector sees on every page.
    expect(PAGES).toHaveLength(3);
    for (const p of PAGES)
      expect(placeTablesOnPage(p).tables.length).toBeGreaterThan(0);
    if (viewport) await page.setViewportSize(viewport);
    const sent = await mockWorker(page, true);
    await page.goto("/tools/bank-statement-to-excel");
    const input = fileInput(page);
    await waitForHydration(input);
    await input.setInputFiles({
      name: "january.pdf",
      mimeType: "application/pdf",
      buffer: Buffer.from(await makePdfBytes("january", 3)),
    });
    const run = page.getByRole("button", { name: "Make the Excel sheet" });
    await expect(run).not.toHaveAttribute("aria-disabled", "true");
    await run.click();

    await expect(
      page
        .getByRole("paragraph")
        .filter({ hasText: "Your sheet is ready, with 11 payments." })
        .first(),
    ).toBeVisible({ timeout: 15_000 });
    expect(sent).toMatchObject([
      { tool: "extract-tables", options: { statement: true } },
    ]);
    const download = page.waitForEvent("download");
    await page.getByRole("button", { name: "Download january.xlsx" }).click();
    const file = await download;
    expect(file.suggestedFilename()).toBe("january.xlsx");
    // The saved bytes are the workbook inside the engine's ZIP: a package
    // that holds a workbook part, which the ZIP around it does not.
    const bytes = await readFile(await file.path());
    expect(bytes.includes("xl/workbook.xml")).toBe(true);
    await expect(
      page.getByRole("button", { name: "Download january.csv" }),
    ).toBeVisible();

    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth > window.innerWidth + 1,
      ),
    ).toBe(false);
    await injectAxe(page);
    const violations = await page.evaluate(async () => {
      const axe = (
        window as unknown as {
          axe: {
            run: (
              ctx: Element,
              opts: object,
            ) => Promise<{ violations: { id: string }[] }>;
          };
        }
      ).axe;
      const card = document
        .querySelector("[data-table-preview]")!
        .closest('[role="group"]')!;
      const result = await axe.run(card, {
        runOnly: {
          type: "tag",
          values: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"],
        },
      });
      return result.violations.map((v) => v.id);
    });
    expect(violations).toEqual([]);
  });
}

test("with a server that cannot read statements, the page says so and does not run", async ({
  page,
}) => {
  await mockWorker(page, false);
  await page.goto("/tools/bank-statement-to-excel");
  await expect(
    page.getByText(
      "Our server cannot read bank statements right now. Extract Tables still works.",
    ),
  ).toBeAttached({ timeout: 15_000 });
  await expect(
    page.getByRole("button", { name: "Make the Excel sheet" }),
  ).toBeDisabled();
});
