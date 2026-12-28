import { test, expect, type Page, type Route } from "@playwright/test";
import { readFile } from "node:fs/promises";
import { PDFDocument } from "pdf-lib";
import { fileInput, waitForHydration } from "./helpers";
import { injectAxe } from "./axe-inject";
import { CONSENT_STORAGE_KEY } from "../src/lib/analytics/consent";
import { READY_WORKER_STATUS } from "../src/tests/ready-worker-status";
import {
  playedDrawingPrinter,
  smallSvg,
} from "../src/tests/played-drawing-printer";
import { createSvgToPdfProcessor } from "../src/lib/workers/processor/svg-to-pdf";

/**
 * SVG to PDF through the SERVED page (audit catalogue-missing-tools#10,
 * 2026-12-27), with the worker mocked at the wire and its answer written by
 * the REAL processor over a played printer: several drawings become one job
 * and one PDF in the order shown, what is missing is named, and neither a
 * phone nor axe finds a fault.
 */
const json = (route: Route, body: unknown) =>
  route.fulfill({
    status: 200,
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });

async function mockWorker(page: Page, proven = true) {
  const sent: { inputs: string[]; options: Record<string, unknown> }[] = [];
  const files = new Map<string, { name: string; bytes: Uint8Array }>();
  let output = Buffer.alloc(0);
  let job: unknown;
  const later = new Date(Date.now() + 3_600_000).toISOString();
  const now = new Date().toISOString();
  const retention = { inputTtlMinutes: 0, outputTtlMinutes: 60 };
  await page.route("**/api/worker/status", (route) =>
    json(route, { ...READY_WORKER_STATUS, svgToPdf: proven }),
  );
  await page.route("**/api/uploads", (route) => {
    const { filename } = route.request().postDataJSON().files[0];
    const fileId = `file_v${files.size + 1}`;
    files.set(fileId, { name: filename, bytes: new Uint8Array() });
    return json(route, {
      sessionId: "ses_v1",
      tool: "svg-to-pdf",
      slots: [
        {
          fileId,
          filename,
          url: `/__e2e/drawing-upload/${fileId}`,
          method: "PUT",
          headers: {},
        },
      ],
      expiresAt: later,
      retention,
    });
  });
  await page.route("**/__e2e/drawing-upload/**", (route) => {
    const id = new URL(route.request().url()).pathname.split("/").at(-1)!;
    files.get(id)!.bytes = new Uint8Array(
      route.request().postDataBuffer() ?? [],
    );
    return json(route, {});
  });
  await page.route("**/__e2e/drawing-download", (route) =>
    route.fulfill({ status: 200, body: output }),
  );
  await page.route("**/api/jobs", async (route) => {
    if (route.request().method() !== "POST") return route.fallback();
    const body = route.request().postDataJSON() as (typeof sent)[number];
    sent.push(body);
    const result = await createSvgToPdfProcessor({
      printer: playedDrawingPrinter((text) => ({
        inspection: {
          links: {
            pictures: text.includes("linked") ? ["logo.png"] : [],
            drawings: [],
            stylesheets: [],
            pages: [],
          },
        },
        look: text.includes("broken") ? "broken" : "ink",
      })),
    }).process({
      tool: "svg-to-pdf",
      options: body.options,
      inputs: body.inputs.map((fileId) => ({
        fileId,
        filename: files.get(fileId)!.name,
        contentType: "image/svg+xml",
        bytes: files.get(fileId)!.bytes,
      })),
    });
    const base = {
      jobId: "job_v1",
      tool: "svg-to-pdf",
      capability: "worker",
      progress: 100,
      createdAt: now,
      updatedAt: now,
      expiresAt: later,
      retention,
    };
    if (result.ok) output = Buffer.from(result.artifacts[0]!.bytes);
    job = result.ok
      ? {
          ...base,
          status: "completed",
          artifacts: [
            {
              artifactId: "art_v1",
              filename: result.artifacts[0]!.filename,
              contentType: result.artifacts[0]!.contentType,
              bytes: output.byteLength,
              url: "/__e2e/drawing-download",
              expiresAt: later,
            },
          ],
          results: result.results,
        }
      : { ...base, status: "failed", error: result.error };
    await json(route, job);
  });
  await page.route("**/api/jobs/job_v1", (route) => json(route, job));
  return sent;
}

const drawing = (name: string, width: number, word = "Plan") => ({
  name,
  mimeType: "image/svg+xml",
  buffer: Buffer.from(smallSvg(width, 100, word)),
});

async function choose(page: Page, files: ReturnType<typeof drawing>[]) {
  await page.goto("/tools/svg-to-pdf");
  const input = fileInput(page);
  await waitForHydration(input);
  await input.setInputFiles(files);
}

async function convert(page: Page) {
  const run = page.getByRole("button", { name: "Convert to PDF" });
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
        ) => Promise<{
          violations: { id: string; nodes: { html: string }[] }[];
        }>;
      };
    };
    const main = document.querySelector("main")!;
    const result = await axe.run(main, {
      runOnly: {
        type: "tag",
        values: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"],
      },
    });
    return result.violations.map(
      (v) => `${v.id}: ${v.nodes.map((n) => n.html.slice(0, 200)).join(" | ")}`,
    );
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

  test(`three drawings become one PDF in the order shown${at}`, async ({
    page,
  }) => {
    if (viewport) await page.setViewportSize(viewport);
    const sent = await mockWorker(page);
    await choose(page, [
      drawing("a.svg", 100),
      drawing("b.svg", 200, "linked"),
      drawing("c.svg", 300),
    ]);
    await page.getByRole("button", { name: "Move c.svg up" }).click();
    await convert(page);
    const card = page.getByRole("group", {
      name: "Your PDF is ready, with 3 pages.",
    });
    await expect(card).toBeVisible();
    await expect(card).toContainText(
      "1 picture that the drawing on page 3 only links to is missing: logo.png.",
    );
    expect(sent).toHaveLength(1);
    const doc = await PDFDocument.load(await save(page, "drawings.pdf"));
    expect(doc.getPages().map((p) => p.getWidth())).toEqual([75, 225, 150]);
    await clean(page);
  });
}

test("a drawing that can't be drawn is refused by its name", async ({
  page,
}) => {
  await mockWorker(page);
  await choose(page, [drawing("a.svg", 100), drawing("b.svg", 100, "broken")]);
  await convert(page);
  await expect(page.getByText(/b\.svg can't be drawn/).first()).toBeVisible();
  await expect(page.getByRole("button", { name: /^Download/ })).toHaveCount(0);
});

test("a changed choice takes the finished file away", async ({ page }) => {
  await mockWorker(page);
  await choose(page, [drawing("plan.svg", 200)]);
  await convert(page);
  const download = page.getByRole("button", { name: "Download plan.pdf" });
  await expect(download).toBeVisible();
  await page.getByRole("radio", { name: /^A4/ }).check();
  await expect(download).toBeHidden();
});

test("the search for it leads to it", async ({ page }) => {
  for (const query of ["svg to pdf", "svgz"]) {
    await page.goto(`/tools?q=${encodeURIComponent(query)}`);
    const matches = page.locator("[data-chunk] a[href^='/tools/']");
    await expect(matches.first()).toHaveAttribute("href", "/tools/svg-to-pdf");
    await expect(page.getByText(/No tool here opens/)).toHaveCount(0);
  }
});

test("with a server that cannot print SVGs, the page says so and does not run", async ({
  page,
}) => {
  await mockWorker(page, false);
  await page.goto("/tools/svg-to-pdf");
  const reason = page.getByText(/Our server cannot print SVG files right now/);
  await expect(reason).toBeHidden();
  await page.getByRole("button", { name: /^Why\?/ }).click();
  await expect(reason).toBeVisible();
  await expect(reason.getByRole("link")).toHaveAttribute(
    "href",
    "/tools/png-to-pdf",
  );
  await expect(
    page.getByRole("button", { name: "Convert to PDF" }),
  ).toBeDisabled();
});
