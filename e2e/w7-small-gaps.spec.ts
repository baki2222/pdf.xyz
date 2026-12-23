import { test, expect, type Page, type Route } from "@playwright/test";
import { fileInput, waitForHydration } from "./helpers";
import { CONSENT_STORAGE_KEY } from "../src/lib/analytics/consent";
import { READY_WORKER_STATUS } from "../src/tests/ready-worker-status";
import { makeSignedPdf } from "../src/tests/signed-pdf";
import { injectAxe } from "./axe-inject";
import { PDFDocument, StandardFonts } from "pdf-lib";

/**
 * Four small gaps of the competitor audit through the SERVED page, desktop
 * and 375 px, by keyboard, with the worker mocked at the wire up to the job:
 *
 *  - Protect PDF's "Low quality only" (protect-pdf#4): offered only while the
 *    live worker proves `protectLowPrint`, and the job then asks for "low";
 *  - HTML to PDF's Large margin and "Wait before printing" (html-to-pdf#6),
 *    offered only while it proves `htmlPrintWait`;
 *  - OCR PDF's choice for a digitally signed PDF (ocr-pdf#8);
 *  - Chat with PDF's press to Summarize PDF (chat-with-pdf#6), through the
 *    real hand-off between two real pages.
 */

const json = (route: Route, status: number, body: unknown) =>
  route.fulfill({
    status,
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });

/** The worker at the wire; every job fails once posted: its request is the subject. */
async function mockWorker(page: Page, flags: Record<string, unknown>) {
  const jobs: { tool: string; options: Record<string, unknown> }[] = [];
  const requests: string[] = [];
  await page.addInitScript((key) => {
    window.localStorage.setItem(key, "denied");
  }, CONSENT_STORAGE_KEY);
  await page.route("**/api/worker/status", (route) =>
    json(route, 200, { ...READY_WORKER_STATUS, ...flags }),
  );
  await page.route("**/api/uploads", (route) => {
    requests.push("reserve");
    return json(route, 200, {
      sessionId: "ses_g1",
      tool: "any",
      slots: [
        {
          fileId: "f_smallgaps0001",
          filename: "in",
          url: "/__e2e/gaps-upload/1",
          method: "PUT",
          headers: {},
        },
      ],
      expiresAt: new Date(Date.now() + 600_000).toISOString(),
      retention: { inputTtlMinutes: 0, outputTtlMinutes: 60 },
    });
  });
  await page.route("**/__e2e/gaps-upload/**", (route) => json(route, 200, {}));
  const now = new Date().toISOString();
  const failed = {
    jobId: "job_g1",
    tool: "any",
    capability: "secure-worker",
    status: "failed",
    progress: 100,
    createdAt: now,
    updatedAt: now,
    expiresAt: new Date(Date.now() + 3_600_000).toISOString(),
    retention: { inputTtlMinutes: 0, outputTtlMinutes: 60 },
    error: {
      code: "internal_error",
      message: "Stopped by the test.",
      retryable: false,
    },
  };
  await page.route("**/api/jobs", async (route) => {
    if (route.request().method() !== "POST") return route.fallback();
    jobs.push(JSON.parse(route.request().postDataBuffer()!.toString()));
    await json(route, 200, failed);
  });
  await page.route("**/api/jobs/job_g1", (route) => json(route, 200, failed));
  return { jobs, requests };
}

async function textPdf(): Promise<Buffer> {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  doc.addPage([400, 200]).drawText("The notice period is thirty days.", {
    x: 20,
    y: 100,
    size: 12,
    font,
  });
  return Buffer.from(await doc.save());
}

async function add(
  page: Page,
  slug: string,
  name: string,
  mimeType: string,
  buffer: Buffer,
) {
  await page.goto(`/tools/${slug}`);
  const input = fileInput(page);
  await waitForHydration(input);
  await input.setInputFiles({ name, mimeType, buffer });
  await expect(page.getByText(name, { exact: true }).first()).toBeVisible();
}

async function axeOver(page: Page, selector: string): Promise<string[]> {
  await injectAxe(page);
  return page.evaluate(async (selector) => {
    const { axe } = window as unknown as {
      axe: {
        run: (
          ctx: Element,
          opts: object,
        ) => Promise<{ violations: { id: string }[] }>;
      };
    };
    const tags = ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"];
    const r = await axe.run(document.querySelector(selector)!, {
      runOnly: { type: "tag", values: tags },
    });
    return r.violations.map((v) => v.id);
  }, selector);
}

const noSidewaysScroll = async (page: Page) =>
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= window.innerWidth + 1,
    ),
  ).toBe(true);

for (const { at, viewport, colorScheme } of [
  { at: "desktop, light", viewport: null, colorScheme: "light" },
  {
    at: "375 px, dark",
    viewport: { width: 375, height: 812 },
    colorScheme: "dark",
  },
] as const) {
  test.describe(at, () => {
    test.beforeEach(async ({ page }) => {
      await page.emulateMedia({ colorScheme });
      if (viewport) await page.setViewportSize(viewport);
    });

    test("Protect PDF: Low quality only is offered on a worker that proves it, and the job asks for it", async ({
      page,
    }) => {
      const { jobs } = await mockWorker(page, { protectLowPrint: true });
      await add(
        page,
        "protect-pdf",
        "a.pdf",
        "application/pdf",
        await textPdf(),
      );
      const low = page.getByRole("checkbox", { name: /^Low quality only/ });
      await expect(low).not.toBeChecked();
      await low.focus();
      await page.keyboard.press("Space");
      await expect(low).toBeChecked();
      await page.getByLabel("New password", { exact: true }).fill("open-1");
      await page.getByLabel("Confirm password", { exact: true }).fill("open-1");
      await page.getByLabel("Owner password", { exact: true }).fill("own-2");
      await page
        .getByLabel("Confirm owner password", { exact: true })
        .fill("own-2");
      await noSidewaysScroll(page);
      await page.getByRole("button", { name: "Encrypt PDF" }).click();
      await expect.poll(() => jobs.length, { timeout: 15_000 }).toBe(1);
      expect(jobs[0]!.options.permissions).toMatchObject({ print: "low" });
    });

    test("HTML to PDF: the large margin and the wait reach the job", async ({
      page,
    }) => {
      const { jobs } = await mockWorker(page, { htmlPrintWait: true });
      await add(
        page,
        "html-to-pdf",
        "p.html",
        "text/html",
        Buffer.from("<p>x"),
      );
      await page.getByLabel("Margins").selectOption({ label: "Large" });
      await page
        .getByLabel("Wait before printing")
        .selectOption({ label: "3 seconds" });
      await noSidewaysScroll(page);
      await page.getByRole("button", { name: "Render PDF" }).click();
      await expect.poll(() => jobs.length, { timeout: 15_000 }).toBe(1);
      expect(jobs[0]!.options).toMatchObject({
        margin: "large",
        waitSeconds: 3,
      });
    });

    test("OCR PDF: a signed PDF waits for the box, and the job carries the choice", async ({
      page,
    }) => {
      const { jobs, requests } = await mockWorker(page, {});
      await add(
        page,
        "ocr-pdf",
        "signed.pdf",
        "application/pdf",
        Buffer.from(await makeSignedPdf()),
      );
      const run = page.getByRole("button", { name: "Recognize text" });
      const box = page.getByRole("checkbox", {
        name: "Make a searchable copy whose signature no longer verifies",
      });
      await expect(box).toBeVisible({ timeout: 15_000 });
      await expect(run).toHaveAttribute("aria-disabled", "true");
      expect(await axeOver(page, "[data-ocr-signed-copy]")).toEqual([]);
      // Scrolled to Run, where the box is out of sight on a phone: the
      // reason is beside it, and is what a screen reader reads with it.
      const reason = page.locator("[data-run-reason]");
      await run.scrollIntoViewIfNeeded();
      await expect(reason).toContainText("First tick");
      await expect(reason).toBeInViewport();
      await expect(run).toHaveAccessibleDescription(/First tick/);
      const redo = page.getByRole("checkbox", { name: /Redo existing OCR/ });
      await redo.check();
      await expect(reason).toContainText("Untick “Redo existing OCR” first");
      await redo.uncheck();
      await noSidewaysScroll(page);
      expect(requests).toEqual([]);
      await box.focus();
      await page.keyboard.press("Space");
      await expect(run).not.toHaveAttribute("aria-disabled", "true");
      await expect(reason).toHaveCount(0);
      await run.click();
      await expect.poll(() => jobs.length, { timeout: 15_000 }).toBe(1);
      expect(jobs[0]!.options.signedCopy).toBe(true);
    });

    test("Chat with PDF: one press opens Summarize PDF with the same file, and nothing is uploaded", async ({
      page,
    }) => {
      const { jobs, requests } = await mockWorker(page, {});
      const bytes = await textPdf();
      await add(page, "chat-with-pdf", "lease.pdf", "application/pdf", bytes);
      const link = page.getByRole("link", { name: "Summarize this PDF" });
      await expect(link).toBeVisible({ timeout: 15_000 });
      expect(await axeOver(page, "[data-chat-summarize]")).toEqual([]);
      await noSidewaysScroll(page);
      await link.focus();
      await page.keyboard.press("Enter");
      await page.waitForURL("**/tools/summarize-pdf");
      await expect(
        page.getByText("lease.pdf", { exact: true }).first(),
      ).toBeVisible({ timeout: 15_000 });
      expect(requests).toEqual([]);
      expect(jobs).toEqual([]);
    });
  });
}

test("CONTROL: a worker that proves neither is offered neither", async ({
  page,
}) => {
  await mockWorker(page, { protectLowPrint: false, htmlPrintWait: false });
  await add(page, "protect-pdf", "a.pdf", "application/pdf", await textPdf());
  await expect(page.getByRole("checkbox", { name: "Printing" })).toBeVisible();
  await expect(
    page.getByRole("checkbox", { name: /^Low quality only/ }),
  ).toHaveCount(0);
  await add(page, "html-to-pdf", "p.html", "text/html", Buffer.from("<p>x"));
  await expect(page.getByLabel("Margins")).toBeVisible();
  await expect(page.getByLabel("Wait before printing")).toHaveCount(0);
  await expect(
    page.getByLabel("Margins").locator("option", { hasText: "Large" }),
  ).toHaveCount(0);
});
