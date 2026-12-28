import { test, expect, type Page, type Route } from "@playwright/test";
import { readFile } from "node:fs/promises";
import { fileInput, makePdfBytes, waitForHydration } from "./helpers";
import { injectAxe } from "./axe-inject";
import { CONSENT_STORAGE_KEY } from "../src/lib/analytics/consent";
import { READY_WORKER_STATUS } from "../src/tests/ready-worker-status";
import { mutoolProofPage } from "../src/tests/svg-proof-page";
import { runPdfToSvg } from "../src/lib/workers/pdf-to-svg/engine";
import type { SvgLetters } from "../src/lib/jobs/pdf-to-svg-options";

/**
 * PDF to SVG through the SERVED page (audit catalogue-missing-tools#4,
 * 2026-12-27), with the worker mocked at the wire and its answer written by
 * the REAL engine over a played mutool: the letters and the pages a visitor
 * chooses reach the job, the file is saved under its own name and draws in the
 * browser, a page past the limit is named, and neither a phone nor axe finds
 * a fault.
 */
const json = (route: Route, body: unknown) =>
  route.fulfill({
    status: 200,
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });

/** `tooLarge`: the page mutool draws past the limit. */
async function mockWorker(page: Page, { proven = true, tooLarge = 0 } = {}) {
  const sent: { options: { letters: SvgLetters; pages?: string } }[] = [];
  let output = Buffer.alloc(0);
  let input = new Uint8Array();
  await page.route("**/api/worker/status", (route) =>
    json(route, { ...READY_WORKER_STATUS, pdfToSvg: proven }),
  );
  const later = new Date(Date.now() + 3_600_000).toISOString();
  const now = new Date().toISOString();
  const retention = { inputTtlMinutes: 0, outputTtlMinutes: 60 };
  await page.route("**/api/uploads", (route) =>
    json(route, {
      sessionId: "ses_s1",
      tool: "pdf-to-svg",
      slots: [
        {
          fileId: "file_s1",
          filename: "in",
          url: "/__e2e/svg-upload/1",
          method: "PUT",
          headers: {},
        },
      ],
      expiresAt: later,
      retention,
    }),
  );
  await page.route("**/__e2e/svg-upload/**", (route) => {
    input = new Uint8Array(route.request().postDataBuffer() ?? []);
    return json(route, {});
  });
  await page.route("**/__e2e/svg-download", (route) =>
    route.fulfill({ status: 200, body: output }),
  );
  let job: unknown;
  await page.route("**/api/jobs", async (route) => {
    if (route.request().method() !== "POST") return route.fallback();
    const body = route.request().postDataJSON() as (typeof sent)[number];
    sent.push(body);
    const { letters, pages } = body.options;
    const run = await runPdfToSvg(
      input,
      {
        open: async () => ({
          draw: async (asked) => ({
            pages: asked.map((n) =>
              n === tooLarge ? null : mutoolProofPage(letters),
            ),
            end: "done",
          }),
          blank: async (_original, asked) => [...asked],
          close: async () => {},
        }),
      },
      undefined,
      { letters, pages: pages ?? null, stem: "plan" },
    );
    if (!run.ok) throw new Error(run.kind);
    output = Buffer.from(run.output);
    job = {
      jobId: "job_s1",
      tool: "pdf-to-svg",
      capability: "worker",
      status: "completed",
      progress: 100,
      createdAt: now,
      updatedAt: now,
      expiresAt: later,
      retention,
      artifacts: [
        {
          artifactId: "art_s1",
          filename: run.filenameExt === "svg" ? "plan.svg" : "plan-svg.zip",
          contentType: run.contentType,
          bytes: run.output.byteLength,
          url: "/__e2e/svg-download",
          expiresAt: later,
        },
      ],
      results: { svg: run.findings },
    };
    await json(route, job);
  });
  await page.route("**/api/jobs/job_s1", (route) => json(route, job));
  return sent;
}

async function choose(page: Page, pageCount: number) {
  await page.goto("/tools/pdf-to-svg");
  const input = fileInput(page);
  await waitForHydration(input);
  await input.setInputFiles({
    name: "plan.pdf",
    mimeType: "application/pdf",
    buffer: Buffer.from(await makePdfBytes("plan", pageCount)),
  });
}

async function convert(page: Page) {
  const run = page.getByRole("button", { name: "Convert to SVG" });
  await expect(run).not.toHaveAttribute("aria-disabled", "true");
  await run.click();
}

async function save(page: Page, name: string) {
  const download = page.waitForEvent("download");
  await page.getByRole("button", { name: `Download ${name}` }).click();
  const file = await download;
  expect(file.suggestedFilename()).toBe(name);
  return readFile(await file.path());
}

/** No sideways scroll, and no axe finding in the tool. */
async function clean(page: Page) {
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth > window.innerWidth + 1,
    ),
  ).toBe(false);
  await injectAxe(page);
  const violations = await page.evaluate(async () => {
    const { axe } = window as unknown as {
      axe: {
        run: (
          ctx: Element,
          opts: object,
        ) => Promise<{ violations: { id: string }[] }>;
      };
    };
    const main = document.querySelector("main")!;
    const result = await axe.run(main, {
      runOnly: {
        type: "tag",
        values: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"],
      },
    });
    return result.violations.map((v) => v.id);
  });
  expect(violations).toEqual([]);
}

test.beforeEach(async ({ page }) => {
  await page.addInitScript((key) => {
    window.localStorage.setItem(key, "denied");
  }, CONSENT_STORAGE_KEY);
});

for (const viewport of [null, { width: 375, height: 812 }] as const) {
  const at = viewport ? ` at ${viewport.width}x${viewport.height}` : "";

  test(`one page is saved as an SVG that draws${at}`, async ({ page }) => {
    if (viewport) await page.setViewportSize(viewport);
    const sent = await mockWorker(page);
    await choose(page, 1);
    await convert(page);
    await expect(
      page.getByRole("group", { name: "Your SVG is ready to download." }),
    ).toBeVisible();
    expect(sent.map((s) => s.options)).toEqual([{ letters: "shapes" }]);
    const svg = await save(page, "plan.svg");
    // Drawn at its size in points, as a picture: 200 pt are 267 px.
    const width = await page.evaluate(async (text) => {
      const image = new Image();
      image.src = `data:image/svg+xml;base64,${btoa(text)}`;
      await image.decode();
      return image.naturalWidth;
    }, svg.toString("latin1"));
    expect(width).toBe(267);
    await clean(page);
  });

  test(`chosen pages come in a ZIP, and a page left out is named${at}`, async ({
    page,
  }) => {
    if (viewport) await page.setViewportSize(viewport);
    const sent = await mockWorker(page, { tooLarge: 4 });
    await choose(page, 5);
    await page.getByRole("radio", { name: "As text" }).check();
    await page.getByLabel("Pages (optional)").fill("1, 3-4");
    await convert(page);
    const card = page.getByRole("group", {
      name: "2 SVG files are ready, in one ZIP.",
    });
    await expect(card).toBeVisible();
    await expect(card).toContainText("Page 4 is not in the download.");
    expect(sent.map((s) => s.options)).toEqual([
      { letters: "text", pages: "1, 3-4" },
    ]);
    const zip = await save(page, "plan-svg.zip");
    expect(zip.includes("plan-page-1.svg")).toBe(true);
    expect(zip.includes("plan-page-3.svg")).toBe(true);
    expect(zip.includes("plan-page-4.svg")).toBe(false);
    await clean(page);
  });
}

test("a page the PDF does not have is refused before the upload", async ({
  page,
}) => {
  const sent = await mockWorker(page);
  await choose(page, 2);
  await page.getByLabel("Pages (optional)").fill("7");
  await convert(page);
  await expect(page.getByText(/This PDF has 2 pages/)).toBeVisible();
  expect(sent).toEqual([]);
});

test("a changed choice takes the finished file away", async ({ page }) => {
  await mockWorker(page);
  await choose(page, 1);
  await convert(page);
  const download = page.getByRole("button", { name: "Download plan.svg" });
  await expect(download).toBeVisible();
  await page.getByRole("radio", { name: "As text" }).check();
  await expect(download).toBeHidden();
});

test("the search for it leads to it", async ({ page }) => {
  // "svg" alone was here until 2026-12-27: SVG to PDF is as good an answer.
  for (const query of ["pdf to svg", "cricut"]) {
    await page.goto(`/tools?q=${encodeURIComponent(query)}`);
    const matches = page.locator("[data-chunk] a[href^='/tools/']");
    await expect(matches.first()).toHaveAttribute("href", "/tools/pdf-to-svg");
    await expect(page.getByText(/No tool here opens/)).toHaveCount(0);
  }
});

test("with a server that cannot make SVGs, the page says so and does not run", async ({
  page,
}) => {
  await mockWorker(page, { proven: false });
  await page.goto("/tools/pdf-to-svg");
  // The reason is one press away, as on every tool that needs our server.
  const reason = page.getByText(
    "Our server cannot make SVG files right now. PDF to PNG still works, in your browser.",
  );
  await expect(reason).toBeHidden();
  await page.getByRole("button", { name: /^Why\?/ }).click();
  await expect(reason).toBeVisible();
  await expect(reason.getByRole("link")).toHaveAttribute(
    "href",
    "/tools/pdf-to-png",
  );
  await expect(
    page.getByRole("button", { name: "Convert to SVG" }),
  ).toBeDisabled();
});
