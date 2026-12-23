import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test, expect, type Page, type Route } from "@playwright/test";
import { fileInput, waitForHydration } from "./helpers";
import { CONSENT_STORAGE_KEY } from "../src/lib/analytics/consent";
import { OCR_LANGUAGE_CODES } from "../src/lib/jobs/ocr";
import {
  OCR_CLEAN_LABEL,
  OCR_CLEAN_UNAVAILABLE,
} from "../src/lib/jobs/ocr-clean";
import { READY_WORKER_STATUS } from "../src/tests/ready-worker-status";
import { injectAxe } from "./axe-inject";

/**
 * OCR PDF's "Clean up noisy scans" (audit ocr-pdf#7) and the language picker's
 * search and headings (platform#7) through the SERVED page, with the worker
 * mocked at the wire:
 *
 *  - the live status proves `ocrClean` and the packs: the box is ticked by
 *    keyboard, a language is found by its own name, and the job posted carries
 *    both;
 *  - an older worker (no `ocrClean`, English only): the box says it is not
 *    available and a new language's chip cannot be picked;
 *  - nothing on the page moves when the worker answers;
 *  - axe over the settings in light and dark, and no sideways scroll at 375.
 *
 * The job is failed by the mock as soon as it is posted: what is under test
 * is the settings and the request. The worker's half is proved in its own
 * image (`pnpm worker:ocr-clean-proof`, `worker:ocr-languages-proof`).
 */

const PDF = readFileSync(
  join(process.cwd(), "src/tests/fixtures/restricted-pdf/base.pdf"),
);
const TAGS = ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"];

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

async function mockWorker(page: Page, now: boolean, tool = "ocr-pdf") {
  const bodies: { options: Record<string, unknown> }[] = [];
  await page.route("**/api/worker/status", (route) =>
    json(route, 200, {
      ...READY_WORKER_STATUS,
      ocr: {
        ...READY_WORKER_STATUS.ocr,
        languages: now ? OCR_LANGUAGE_CODES : ["eng"],
      },
      ...(now ? { ocrClean: true } : {}),
    }),
  );
  await page.route("**/api/uploads", (route) =>
    json(route, 200, {
      sessionId: "ses_c1",
      tool,
      slots: [
        {
          fileId: "file_c1",
          filename: "in",
          url: "/__e2e/ocr-clean-upload/1",
          method: "PUT",
          headers: {},
        },
      ],
      expiresAt: new Date(Date.now() + 600_000).toISOString(),
      retention: { inputTtlMinutes: 0, outputTtlMinutes: 60 },
    }),
  );
  await page.route("**/__e2e/ocr-clean-upload/**", (route) =>
    json(route, 200, {}),
  );
  const at = new Date().toISOString();
  const failed = {
    jobId: "job_c1",
    tool,
    capability: "ocr",
    status: "failed",
    progress: 100,
    createdAt: at,
    updatedAt: at,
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
    bodies.push(JSON.parse(route.request().postDataBuffer()!.toString()));
    await json(route, 200, failed);
  });
  await page.route("**/api/jobs/job_c1", (route) => json(route, 200, failed));
  return { bodies };
}

async function open(page: Page, tool = "ocr-pdf") {
  await page.goto(`/tools/${tool}`);
  const input = fileInput(page);
  await waitForHydration(input);
  await input.setInputFiles({
    name: "scan.pdf",
    mimeType: "application/pdf",
    buffer: PDF,
  });
  await expect(page.getByText("scan.pdf", { exact: true })).toBeVisible();
}

const cleanBox = (page: Page) =>
  page.getByRole("checkbox", { name: OCR_CLEAN_LABEL });
const chips = (page: Page) =>
  page.getByRole("group", { name: "OCR languages" }).getByRole("button");

async function axeOver(page: Page): Promise<string[]> {
  await injectAxe(page);
  return page.evaluate(async (tags) => {
    const axe = (
      window as unknown as {
        axe: {
          run: (
            ctx: object,
            opts: object,
          ) => Promise<{
            violations: { id: string; nodes: { target: string[] }[] }[];
          }>;
        };
      }
    ).axe;
    const r = await axe.run(document.querySelector("main")!, {
      runOnly: { type: "tag", values: tags },
    });
    return r.violations.map(
      (v) => `${v.id} at ${v.nodes.map((n) => n.target.join(" ")).join(" | ")}`,
    );
  }, TAGS);
}

for (const scheme of ["light", "dark"] as const)
  for (const viewport of [null, { width: 375, height: 812 }] as const) {
    const at = `${viewport ? ` at ${viewport.width}x${viewport.height}` : ""}, ${scheme}`;
    test(`a worker that proves both: the box and a new language travel with the job${at}`, async ({
      page,
    }) => {
      if (viewport) await page.setViewportSize(viewport);
      await page.emulateMedia({ colorScheme: scheme });
      const { bodies } = await mockWorker(page, true);
      await open(page);
      await expect(chips(page)).toHaveCount(OCR_LANGUAGE_CODES.length);

      // By keyboard alone: type a language's own name, Tab to it, press it.
      const find = page.getByRole("searchbox", { name: "Find a language" });
      await find.focus();
      await page.keyboard.type("cestina");
      await expect(chips(page)).toHaveText(["Czech"]);
      await page.keyboard.press("Tab");
      await expect(chips(page)).toBeFocused();
      await page.keyboard.press("Enter");
      await find.fill("");
      await expect(page.getByText("Selected: English, Czech")).toBeVisible();

      await expect(cleanBox(page)).not.toHaveAttribute("aria-disabled");
      await cleanBox(page).focus();
      await page.keyboard.press("Space");
      await expect(cleanBox(page)).toBeChecked();

      expect(await axeOver(page)).toEqual([]);
      expect(
        await page.evaluate(
          () => document.documentElement.scrollWidth > window.innerWidth + 1,
        ),
      ).toBe(false);

      await page.getByRole("button", { name: "Recognize text" }).click();
      await expect.poll(() => bodies.length).toBe(1);
      expect(bodies[0]!.options).toMatchObject({
        cleanScan: true,
        languages: ["eng", "ces"],
      });
    });
  }

test("an older worker: neither is offered, and the job carries neither", async ({
  page,
}) => {
  const { bodies } = await mockWorker(page, false);
  await open(page);
  await expect(cleanBox(page)).toHaveAccessibleDescription(
    OCR_CLEAN_UNAVAILABLE,
  );
  await cleanBox(page).click({ force: true });
  await expect(cleanBox(page)).not.toBeChecked();
  const czech = page.getByRole("button", { name: "Czech", exact: true });
  await expect(czech).toHaveAttribute("aria-disabled", "true");
  await czech.click({ force: true });
  await expect(
    page.getByText("Selected: English", { exact: true }),
  ).toBeVisible();
  await page.getByRole("button", { name: "Recognize text" }).click();
  await expect.poll(() => bodies.length).toBe(1);
  expect(bodies[0]!.options).not.toHaveProperty("cleanScan");
  expect(bodies[0]!.options).toMatchObject({ languages: ["eng"] });
});

test("nothing below the settings moves when the worker answers", async ({
  page,
}) => {
  let answer = () => {};
  const held = new Promise<void>((resolve) => (answer = resolve));
  await mockWorker(page, true);
  await page.route("**/api/worker/status", async (route) => {
    await held;
    await route.fallback();
  });
  await open(page);
  await expect(cleanBox(page)).toHaveAttribute("aria-disabled", "true");
  const top = () =>
    page
      .getByText("This request:")
      .evaluate((e) => e.getBoundingClientRect().top + window.scrollY);
  const before = await top();
  answer();
  await expect(cleanBox(page)).not.toHaveAttribute("aria-disabled");
  expect(Math.abs((await top()) - before)).toBeLessThan(1);
});

test("PDF to Word: under Recognise text in scans, the box travels with the job", async ({
  page,
}) => {
  const { bodies } = await mockWorker(page, true, "pdf-to-word");
  await open(page, "pdf-to-word");
  await page.getByRole("checkbox", { name: /Recognise text in scans/ }).check();
  await cleanBox(page).check();
  await page.getByRole("button", { name: "Export DOCX" }).click();
  await expect.poll(() => bodies.length).toBe(1);
  expect(bodies[0]!.options).toMatchObject({ ocr: true, cleanScan: true });
});

test.describe("a browser that reads Czech", () => {
  test.use({ locale: "cs-CZ" });
  test("starts with Czech and English picked, and says why", async ({
    page,
  }) => {
    await mockWorker(page, true);
    await open(page);
    await expect(page.getByText("Selected: Czech, English")).toBeVisible();
    await expect(page.locator("[data-ocr-reason]")).toHaveText(
      "Chosen from your browser's languages. Change them if the page is printed in others.",
    );
  });

  // Review, 2026-12-23: this browser was told English was its own choice, and
  // on a phone nothing said that Czech was missing.
  for (const tool of ["ocr-pdf", "pdf-to-word"])
    for (const scheme of ["light", "dark"] as const)
      test(`on an older worker, ${tool} says Czech is missing, at 375 px, ${scheme}`, async ({
        page,
      }) => {
        await page.setViewportSize({ width: 375, height: 812 });
        await page.emulateMedia({ colorScheme: scheme });
        await mockWorker(page, false, tool);
        await open(page, tool);
        if (tool === "pdf-to-word")
          await page
            .getByRole("checkbox", { name: /Recognise text in scans/ })
            .check();
        await expect(page.locator("[data-ocr-reason]")).toHaveText(
          "Not picked from your browser's languages: Czech. Our OCR server does not have Czech right now.",
        );
        await expect(
          page.getByText(/greyed out languages are not installed/),
        ).toBeVisible();
        expect(await axeOver(page)).toEqual([]);
        expect(
          await page.evaluate(
            () => document.documentElement.scrollWidth > window.innerWidth + 1,
          ),
        ).toBe(false);
      });
});

test("the search takes a chip's name without its brackets, and names where Arabic is read", async ({
  page,
}) => {
  await mockWorker(page, true, "pdf-to-excel");
  await open(page, "pdf-to-excel");
  await page.getByRole("checkbox", { name: /Recognise text in scans/ }).check();
  const find = page.getByRole("searchbox", { name: "Find a language" });
  await find.fill("chinese simplified");
  await expect(chips(page)).toHaveText(["Chinese (Simplified)"]);
  await find.fill("kurmancî");
  await expect(chips(page)).toHaveText(["Kurdish (Kurmanji)"]);
  await find.fill("arabic");
  await expect(chips(page)).toHaveCount(0);
  await expect(page.getByText(/^OCR PDF reads Arabic\./)).toBeVisible();
});

test("an English browser starts with English and does not fetch the language table", async ({
  page,
}) => {
  const scripts: string[] = [];
  page.on("response", async (response) => {
    if (!response.url().includes("/_next/static/chunks/")) return;
    scripts.push(await response.text().catch(() => ""));
  });
  await mockWorker(page, true);
  await open(page);
  await expect(
    page.getByText("Selected: English", { exact: true }),
  ).toBeVisible();
  // CONTROL: the scripts were read, the catalogue's own among them.
  await expect
    .poll(() => scripts.some((s) => s.includes("Kurdish (Kurmanji)")))
    .toBe(true);
  expect(scripts.some((s) => s.includes('ceb:"ceb"'))).toBe(false);
});
