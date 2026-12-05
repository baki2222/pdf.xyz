import { test, expect, type Page, type Route } from "@playwright/test";
import { fileInput, waitForHydration } from "./helpers";
import { CONSENT_STORAGE_KEY } from "../src/lib/analytics/consent";
import { READY_WORKER_STATUS } from "../src/tests/ready-worker-status";
import {
  INCLUDE_HIDDEN_SLIDES_LABEL,
  INCLUDE_NOTES_LABEL,
} from "../src/lib/workers/office-conversion/slide-export";

/**
 * Audit wave 2 powerpoint-to-pdf#2 and #3, through the SERVED page with the
 * worker mocked at the wire: a PowerPoint Show file (.ppsx) is taken by the
 * picker and uploaded with its own declared type, and the two boxes —
 * offered only while the worker status proves `pptExportOptions` — reach
 * the job request exactly as ticked.
 */

const SLIDESHOW =
  "application/vnd.openxmlformats-officedocument.presentationml.slideshow";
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

/** The worker at the wire; returns what the page declared and asked for. */
async function mockWorker(page: Page, pptExportOptions: boolean) {
  const seen: { declared: string[]; options: unknown[] } = {
    declared: [],
    options: [],
  };
  await page.route("**/api/worker/status", (route) =>
    json(route, 200, { ...READY_WORKER_STATUS, pptExportOptions }),
  );
  await page.route("**/api/uploads", async (route) => {
    const body = route.request().postDataJSON() as {
      files?: { contentType?: string }[];
    };
    for (const f of body.files ?? []) seen.declared.push(f.contentType ?? "");
    await json(route, 200, {
      sessionId: "ses_o1",
      tool: "powerpoint-to-pdf",
      slots: [
        {
          fileId: "file_o1",
          filename: "in",
          url: "/__e2e/opt-upload/1",
          method: "PUT",
          headers: {},
        },
      ],
      expiresAt: new Date(Date.now() + 600_000).toISOString(),
      retention: { inputTtlMinutes: 0, outputTtlMinutes: 60 },
    });
  });
  await page.route("**/__e2e/opt-upload/**", (route) => json(route, 200, {}));
  await page.route("**/api/jobs", async (route) => {
    if (route.request().method() !== "POST") return route.fallback();
    const body = route.request().postDataJSON() as { options?: unknown };
    seen.options.push(body.options ?? null);
    // A refusal ends the run: the request is what this spec reads.
    await json(route, 503, { error: { code: "unavailable", message: "x" } });
  });
  return seen;
}

async function pickShow(page: Page) {
  await page.goto("/tools/powerpoint-to-pdf");
  const input = fileInput(page);
  await waitForHydration(input);
  await input.setInputFiles({
    name: "Quarterly review.ppsx",
    mimeType: SLIDESHOW,
    buffer: Buffer.from("PK\u0003\u0004 show"),
  });
  await expect(page.getByText("Quarterly review.ppsx")).toBeVisible({
    timeout: TIMEOUT_MS,
  });
}

test("a .ppsx is taken, and the ticked boxes reach the job request", async ({
  page,
}) => {
  const seen = await mockWorker(page, true);
  await pickShow(page);
  await page.getByRole("checkbox", { name: INCLUDE_NOTES_LABEL }).check();
  await page
    .getByRole("checkbox", { name: INCLUDE_HIDDEN_SLIDES_LABEL })
    .check();
  const run = page.getByRole("button", { name: "Convert to PDF" });
  await expect(run).not.toHaveAttribute("aria-disabled", "true", {
    timeout: TIMEOUT_MS,
  });
  await run.click();
  await expect.poll(() => seen.options.length, { timeout: TIMEOUT_MS }).toBe(1);
  expect(seen.declared).toEqual([SLIDESHOW]);
  expect(seen.options[0]).toEqual({
    includeSpeakerNotes: true,
    includeHiddenSlides: true,
  });
});

test("CONTROL: a worker that does not prove pptExportOptions shows neither box", async ({
  page,
}) => {
  await mockWorker(page, false);
  await pickShow(page);
  await expect(
    page.getByRole("button", { name: "Convert to PDF" }),
  ).toBeVisible({ timeout: TIMEOUT_MS });
  await expect(
    page.getByRole("checkbox", { name: INCLUDE_NOTES_LABEL }),
  ).toHaveCount(0);
  await expect(
    page.getByRole("checkbox", { name: INCLUDE_HIDDEN_SLIDES_LABEL }),
  ).toHaveCount(0);
});
