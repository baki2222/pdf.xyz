import { test, expect, type Page, type Route } from "@playwright/test";
import { fileInput, waitForHydration } from "./helpers";
import { CONSENT_STORAGE_KEY } from "../src/lib/analytics/consent";
import { READY_WORKER_STATUS } from "../src/tests/ready-worker-status";
import { OFFICE_EXPORT_ERROR_CODES } from "../src/lib/jobs/office-export-results";
import { WORD_PDF_TYPE_LABEL } from "../src/lib/workers/office-conversion/word-export";

/**
 * Audit wave 2 word-to-pdf#7 and pdf-to-pdfa#7, through the SERVED pages with
 * the worker mocked at the wire: Word to PDF's PDF type is offered only while
 * the worker proves `wordExportOptions` and reaches every job request, single
 * and batch; and a PDF the PDF/A job found cut off links Repair PDF.
 */

const DOCX =
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document";
const TIMEOUT_MS = 15_000;

test.beforeEach(async ({ page }) => {
  await page.addInitScript((key) => {
    window.localStorage.setItem(key, "denied");
  }, CONSENT_STORAGE_KEY);
});

const json = (route: Route, status: number, body: unknown) =>
  route.fulfill({
    status,
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });

/** The worker at the wire; every job fails with `error`. */
async function mockWorker(
  page: Page,
  tool: string,
  status: Record<string, unknown>,
  error: { code: string; message: string },
) {
  const options: unknown[] = [];
  await page.route("**/api/worker/status", (route) =>
    json(route, 200, { ...READY_WORKER_STATUS, ...status }),
  );
  await page.route("**/api/uploads", (route) =>
    json(route, 200, {
      sessionId: "ses_w1",
      tool,
      slots: [
        {
          fileId: "file_w1",
          filename: "in",
          url: "/__e2e/word-upload/1",
          method: "PUT",
          headers: {},
        },
      ],
      expiresAt: new Date(Date.now() + 600_000).toISOString(),
      retention: { inputTtlMinutes: 0, outputTtlMinutes: 60 },
    }),
  );
  await page.route("**/__e2e/word-upload/**", (route) => json(route, 200, {}));
  await page.route("**/api/jobs", async (route) => {
    if (route.request().method() !== "POST") return route.fallback();
    const body = route.request().postDataJSON() as { options?: unknown };
    options.push(body.options ?? null);
    await json(route, 422, { error });
  });
  return options;
}

const document = (name: string) => ({
  name,
  mimeType: DOCX,
  buffer: Buffer.from("PK document"),
});

async function pick(
  page: Page,
  path: string,
  files: { name: string; mimeType: string; buffer: Buffer }[],
) {
  await page.goto(path);
  const input = fileInput(page);
  await waitForHydration(input);
  await input.setInputFiles(files);
  for (const f of files)
    await expect(page.getByText(f.name).first()).toBeVisible({
      timeout: TIMEOUT_MS,
    });
}

const REFUSED = { code: "unprocessable_entity", message: "x" };

test("the PDF type reaches the job request", async ({ page }) => {
  const options = await mockWorker(
    page,
    "word-to-pdf",
    { wordExportOptions: true },
    REFUSED,
  );
  await pick(page, "/tools/word-to-pdf", [document("Annual report.docx")]);
  await page.getByLabel(WORD_PDF_TYPE_LABEL).selectOption("pdfa-2b");
  const run = page.getByRole("button", { name: "Convert to PDF" });
  await expect(run).not.toHaveAttribute("aria-disabled", "true", {
    timeout: TIMEOUT_MS,
  });
  await run.click();
  await expect.poll(() => options, { timeout: TIMEOUT_MS }).toHaveLength(1);
  expect(options[0]).toEqual({ pdfType: "pdfa-2b" });
});

test("in a batch, the PDF type reaches every document's request", async ({
  page,
}) => {
  const options = await mockWorker(
    page,
    "word-to-pdf",
    { wordExportOptions: true },
    REFUSED,
  );
  await pick(page, "/tools/word-to-pdf", [
    document("one.docx"),
    document("two.docx"),
  ]);
  await page.getByLabel(WORD_PDF_TYPE_LABEL).selectOption("tagged");
  await page.getByRole("button", { name: "Convert 2 documents" }).click();
  await expect.poll(() => options, { timeout: TIMEOUT_MS }).toHaveLength(2);
  expect(options).toEqual([{ pdfType: "tagged" }, { pdfType: "tagged" }]);
});

test("CONTROL: a worker that does not prove wordExportOptions shows no list", async ({
  page,
}) => {
  await mockWorker(page, "word-to-pdf", { wordExportOptions: false }, REFUSED);
  await pick(page, "/tools/word-to-pdf", [document("Annual report.docx")]);
  await expect(
    page.getByRole("button", { name: "Convert to PDF" }),
  ).toBeVisible({ timeout: TIMEOUT_MS });
  await expect(page.getByLabel(WORD_PDF_TYPE_LABEL)).toHaveCount(0);
});

test("a cut-off PDF sent to PDF/A links Repair PDF", async ({ page }) => {
  await mockWorker(
    page,
    "pdf-to-pdfa",
    {},
    {
      code: OFFICE_EXPORT_ERROR_CODES.unreadable,
      message: "This PDF looks damaged or incomplete.",
    },
  );
  await pick(page, "/tools/pdf-to-pdfa", [
    {
      name: "cut-off.pdf",
      mimeType: "application/pdf",
      buffer: Buffer.from("%PDF-1.7 cut"),
    },
  ]);
  const run = page.getByRole("button", { name: "Convert to PDF/A" });
  await expect(run).not.toHaveAttribute("aria-disabled", "true", {
    timeout: TIMEOUT_MS,
  });
  await run.click();
  await page
    .getByRole("link", { name: "Open Repair PDF" })
    .click({ timeout: TIMEOUT_MS });
  await expect(page).toHaveURL(/\/tools\/repair-pdf$/);
});
