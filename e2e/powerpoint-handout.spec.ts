import { readFileSync } from "node:fs";
import { test, expect, type Page, type Route } from "@playwright/test";
import { PDFDocument, StandardFonts } from "pdf-lib";
import { fileInput, waitForHydration } from "./helpers";
import { CONSENT_STORAGE_KEY } from "../src/lib/analytics/consent";
import { PDFJS_DOCUMENT_DEFAULTS } from "../src/lib/pdf/wasm-assets";
import { READY_WORKER_STATUS } from "../src/tests/ready-worker-status";
import {
  HANDOUT_LABEL,
  HANDOUT_LINED_COUNT,
  HANDOUT_PAPER_LABEL,
} from "../src/lib/pdf/deck-handout-options";
import {
  HANDOUT_FAILED,
  INCLUDE_NOTES_LABEL,
  NOTES_OR_HANDOUT,
} from "../src/lib/workers/office-conversion/slide-export";

/**
 * PowerPoint to PDF's handout (audit powerpoint-to-pdf#3) through the SERVED
 * page, with the worker mocked at the wire: the DOWNLOADED file is opened,
 * and its sheets, the slides on each and their text are read from it.
 */

const TIMEOUT_MS = 20_000;
const SLIDES = 7;

test.beforeEach(async ({ page }) => {
  await page.addInitScript((key) => {
    window.localStorage.setItem(key, "denied");
  }, CONSENT_STORAGE_KEY);
});

const json = (route: Route, body: unknown) =>
  route.fulfill({
    status: 200,
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });

/** What the converter returns: one 16:9 slide per page, "Slide n" on each. */
async function convertedDeck(): Promise<Buffer> {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  for (let i = 1; i <= SLIDES; i += 1)
    doc
      .addPage([960, 540])
      .drawText(`Slide ${i}`, { x: 60, y: 400, size: 48, font });
  return Buffer.from(await doc.save());
}

async function openWithDeck(page: Page, pdf: Buffer) {
  const jobs: unknown[] = [];
  const later = new Date(Date.now() + 600_000).toISOString();
  await page.route("**/api/worker/status", (route) =>
    json(route, { ...READY_WORKER_STATUS, pptExportOptions: true }),
  );
  await page.route("**/api/uploads", (route) =>
    json(route, {
      sessionId: "ses_h1",
      tool: "powerpoint-to-pdf",
      slots: [
        {
          fileId: "file_h1",
          filename: "in",
          url: "/__e2e/handout-upload",
          method: "PUT",
          headers: {},
        },
      ],
      expiresAt: later,
      retention: { inputTtlMinutes: 0, outputTtlMinutes: 60 },
    }),
  );
  await page.route("**/__e2e/handout-upload", (route) => json(route, {}));
  await page.route("**/__e2e/handout-artifact", (route) =>
    route.fulfill({ status: 200, contentType: "application/pdf", body: pdf }),
  );
  await page.route("**/api/jobs", async (route) => {
    if (route.request().method() !== "POST") return route.fallback();
    const body = route.request().postDataJSON() as { options?: unknown };
    jobs.push(body.options);
    await json(route, {
      jobId: "job_h1",
      tool: "powerpoint-to-pdf",
      status: "completed",
      progress: 100,
      artifacts: [
        {
          artifactId: "a1",
          filename: "Lecture 3.pdf",
          contentType: "application/pdf",
          bytes: pdf.length,
          url: "/__e2e/handout-artifact",
          expiresAt: later,
        },
      ],
      createdAt: later,
      updatedAt: later,
      expiresAt: later,
      retention: {},
    });
  });
  await page.goto("/tools/powerpoint-to-pdf");
  const input = fileInput(page);
  await waitForHydration(input);
  await input.setInputFiles({
    name: "Lecture 3.pptx",
    mimeType:
      "application/vnd.openxmlformats-officedocument.presentationml.presentation",
    buffer: Buffer.from("PK\u0003\u0004 deck"),
  });
  await expect(page.getByText("Lecture 3.pptx")).toBeVisible({
    timeout: TIMEOUT_MS,
  });
  return jobs;
}

const handout = (page: Page) =>
  page.getByRole("combobox", { name: HANDOUT_LABEL, exact: true });

async function convert(page: Page) {
  const run = page.getByRole("button", { name: "Convert to PDF" });
  await expect(run).not.toHaveAttribute("aria-disabled", "true", {
    timeout: TIMEOUT_MS,
  });
  await run.click();
}

async function download(page: Page, name: string): Promise<Buffer> {
  const [file] = await Promise.all([
    page.waitForEvent("download"),
    page.getByRole("button", { name }).click({ timeout: TIMEOUT_MS }),
  ]);
  return readFileSync((await file.path())!);
}

/** Each page's size and the text on it, by pdf.js. */
async function read(pdf: Buffer) {
  const { getDocument } = await import("pdfjs-dist/legacy/build/pdf.mjs");
  const doc = await getDocument({
    ...PDFJS_DOCUMENT_DEFAULTS,
    data: new Uint8Array(pdf),
    verbosity: 0,
  }).promise;
  const pages: { paper: number[]; text: string[] }[] = [];
  for (let p = 1; p <= doc.numPages; p += 1) {
    const page = await doc.getPage(p);
    const { items } = await page.getTextContent();
    pages.push({
      paper: (page.view as number[]).slice(2).map(Math.round),
      text: items.flatMap((i) => ("str" in i && i.str.trim() ? [i.str] : [])),
    });
  }
  await doc.loadingTask.destroy();
  return pages;
}

const slides = (from: number, to: number) =>
  Array.from({ length: to - from + 1 }, (_, i) => `Slide ${from + i}`);

test("3 to a sheet: the downloaded handout has the slides, as text, three to a sheet", async ({
  page,
}) => {
  const pdf = await convertedDeck();
  const jobs = await openWithDeck(page, pdf);
  const list = handout(page);
  await expect(list).toHaveValue("", { timeout: TIMEOUT_MS });
  await list.selectOption(String(HANDOUT_LINED_COUNT));
  await page
    .getByRole("combobox", { name: HANDOUT_PAPER_LABEL })
    .selectOption("a4");
  const notes = page.getByRole("checkbox", { name: INCLUDE_NOTES_LABEL });
  await expect(notes).toHaveAttribute("aria-disabled", "true");
  await expect(page.getByText(NOTES_OR_HANDOUT)).toBeVisible();
  await convert(page);
  expect(await read(await download(page, "Lecture 3-handout.pdf"))).toEqual([
    { paper: [595, 842], text: slides(1, 3) },
    { paper: [595, 842], text: slides(4, 6) },
    { paper: [595, 842], text: slides(7, 7) },
  ]);
  // The converted PDF is still there, unchanged, and the job knew nothing.
  expect(await download(page, "Download one slide per page instead")).toEqual(
    pdf,
  );
  expect(jobs).toEqual([{}]);
});

test("no handout chosen: the download is the converted PDF, byte for byte; a choice made then needs no second job", async ({
  page,
}) => {
  const pdf = await convertedDeck();
  const jobs = await openWithDeck(page, pdf);
  await convert(page);
  expect(await download(page, "Download Lecture 3.pdf")).toEqual(pdf);
  await handout(page).selectOption("6");
  const made = await read(await download(page, "Lecture 3-handout.pdf"));
  expect(made.map((p) => p.text)).toEqual([slides(1, 6), slides(7, 7)]);
  expect(jobs).toHaveLength(1);
});

test("a layout that never arrives leaves the converted PDF, and says so", async ({
  page,
}) => {
  const pdf = await convertedDeck();
  await openWithDeck(page, pdf);
  await expect(handout(page)).toBeVisible({ timeout: TIMEOUT_MS });
  // From here no more of the page's code can be fetched: the layout is not
  // in the page yet, and must be missed without taking the file along.
  let refused = 0;
  await page.route("**/_next/static/chunks/**", (route) => {
    refused += 1;
    return route.abort();
  });
  await handout(page).selectOption("4");
  await convert(page);
  await expect(page.getByText(HANDOUT_FAILED, { exact: true })).toBeVisible({
    timeout: TIMEOUT_MS,
  });
  expect(refused, "control: something was asked for").toBeGreaterThan(0);
  expect(await download(page, "Download Lecture 3.pdf")).toEqual(pdf);
});

test("a phone at 390px: the choices fit and are big enough to press", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await openWithDeck(page, await convertedDeck());
  await handout(page).selectOption("9", { timeout: TIMEOUT_MS });
  for (const list of [
    handout(page),
    page.getByRole("combobox", { name: HANDOUT_PAPER_LABEL }),
  ]) {
    const box = (await list.boundingBox())!;
    expect(box.x).toBeGreaterThanOrEqual(0);
    expect(box.x + box.width).toBeLessThanOrEqual(390);
    expect(box.height).toBeGreaterThanOrEqual(44);
  }
  expect(
    await page.evaluate(() => document.documentElement.scrollWidth),
  ).toBeLessThanOrEqual(390);
});
