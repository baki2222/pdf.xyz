import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { expect, test, type Page } from "@playwright/test";
import {
  guidePdf,
  HOSTILE_LINE,
  HOSTILE_TITLE,
  type GuideOptions,
} from "./reflow-fixture";
import { captureNamedDownload } from "./client-proof/artifacts";
import { fileInput, waitForHydration } from "./helpers";

/**
 * PDF to HTML through the served page, on the file the browser saves (audit
 * catalogue-missing-tools#4 and search-demand#9): opened from the disk in a
 * browser with no network, as the person who gets it would.
 *
 * `REFLOW_KEEP=<dir>` also keeps each file there.
 */
const KEEP = process.env.REFLOW_KEEP;

async function open(page: Page, guide: GuideOptions = {}): Promise<void> {
  await page.goto("/tools/pdf-to-html");
  const input = fileInput(page);
  await waitForHydration(input);
  await input.setInputFiles({
    name: "guide.pdf",
    mimeType: "application/pdf",
    buffer: Buffer.from(await guidePdf(guide)),
  });
}

async function convert(page: Page): Promise<Buffer> {
  await page.getByRole("button", { name: "Convert to HTML" }).click();
  await expect(
    page.getByRole("heading", { name: "HTML file ready" }),
  ).toBeVisible({ timeout: 60_000 });
  const { name, bytes } = await captureNamedDownload(
    page,
    page.getByRole("button", { name: "Download HTML" }),
  );
  expect(name).toBe("guide.html");
  return bytes;
}

/** Open `bytes` from the disk, with the network off. */
async function read(page: Page, bytes: Buffer, name: string): Promise<Page> {
  const dir = KEEP ?? test.info().outputDir;
  mkdirSync(dir, { recursive: true });
  const file = path.join(dir, name);
  writeFileSync(file, bytes);
  const context = await page.context().browser()!.newContext({ offline: true });
  const reader = await context.newPage();
  await reader.goto(pathToFileURL(file).href);
  return reader;
}

test("the saved file reads as a web page with no network", async ({ page }) => {
  await open(page);
  const bytes = await convert(page);
  await expect(
    page.getByText("4 pages, 2 pictures, 1 table and 5 links."),
  ).toBeVisible();
  const reader = await read(page, bytes, "guide.html");
  await expect(reader).toHaveTitle("Harbour Field Guide");
  await expect(
    reader.getByRole("heading", { level: 1, name: "Harbour Work" }),
  ).toBeVisible();
  await expect(reader.getByRole("heading", { level: 2 })).toHaveText([
    "Tools",
    "Safety",
    "Forms",
  ]);
  await expect(
    reader.getByText(/then moved to the town archive\. A copy stays/),
  ).toBeVisible();
  await expect(reader.getByRole("columnheader")).toHaveText([
    "Boat",
    "Length",
    "Crew",
  ]);
  await expect(reader.getByRole("row", { name: "Gull 12 m 5" })).toBeVisible();
  await expect(reader.getByText(/Page \d of 4/)).toHaveCount(0);
  // Both pictures are drawn, from the file itself.
  const widths = await reader
    .locator("img")
    .evaluateAll((all) =>
      (all as HTMLImageElement[]).map((img) => img.naturalWidth),
    );
  expect(widths).toHaveLength(2);
  for (const width of widths) expect(width).toBeGreaterThan(300);
  // A link inside the document goes to the heading it went to in the PDF.
  await reader.getByRole("link", { name: "last part" }).click();
  await expect(reader.getByRole("heading", { name: "Forms" })).toBeInViewport();
  expect(
    await reader
      .getByRole("link", { name: "tide tables" })
      .getAttribute("href"),
  ).toBe("https://example.com/tides?day=1&zone=a");
  // Light and dark follow the reader's own setting.
  const paper = () =>
    reader.evaluate(() => {
      const probe = document.createElement("canvas").getContext("2d")!;
      probe.fillStyle = getComputedStyle(document.body).color;
      return probe.fillStyle;
    });
  await reader.emulateMedia({ colorScheme: "light" });
  expect(await paper()).toBe("#000000");
  await reader.emulateMedia({ colorScheme: "dark" });
  expect(await paper()).toBe("#ffffff");
  await reader.context().close();
});

test("the preview shows the file, and its links to places work", async ({
  page,
}) => {
  await open(page);
  await convert(page);
  const frame = page.frameLocator('iframe[title="Preview of the HTML file"]');
  await expect(
    frame.getByRole("heading", { name: "Harbour Work" }),
  ).toBeVisible();
  await frame.getByRole("link", { name: "last part" }).click();
  await expect(frame.getByRole("heading", { name: "Forms" })).toBeInViewport();
  // The page itself did not move to another address.
  expect(new URL(page.url()).pathname).toBe("/tools/pdf-to-html");
});

test("each choice changes the file", async ({ page }) => {
  await open(page);
  await page.getByLabel("Keep the pictures").uncheck();
  await page.getByLabel("Show page numbers").check();
  await page.getByLabel("Leave out repeated headers and footers").uncheck();
  const reader = await read(page, await convert(page), "guide-choices.html");
  await expect(reader.locator("img")).toHaveCount(0);
  await expect(reader.locator(".page")).toHaveText([
    "Page 1",
    "Page 2",
    "Page 3",
    "Page 4",
  ]);
  await expect(reader.getByText("Page 2 of 4")).toBeVisible();
  await reader.context().close();
  // Back to adjust keeps the file and the choices.
  await page.getByRole("button", { name: /back to adjust/i }).click();
  await expect(page.getByLabel("Show page numbers")).toBeChecked();
});

test("nothing in a hostile PDF runs or becomes markup", async ({ page }) => {
  const alarms: string[] = [];
  page.on("dialog", (d) => {
    alarms.push(d.message());
    void d.dismiss();
  });
  await open(page, { hostile: true, bookmarks: true });
  const bytes = await convert(page);
  const reader = await read(page, bytes, "guide-hostile.html");
  reader.on("dialog", (d) => {
    alarms.push(d.message());
    void d.dismiss();
  });
  await reader.reload();
  await expect(reader).toHaveTitle(HOSTILE_TITLE);
  await expect(reader.getByText(HOSTILE_LINE)).toBeVisible();
  const found = await reader.evaluate(() => ({
    active: document.querySelectorAll("script,iframe,object,embed,form,base")
      .length,
    handlers: [...document.querySelectorAll("*")].flatMap((el) =>
      [...el.attributes].filter((a) => /^on/i.test(a.name)),
    ).length,
    hrefs: [...document.querySelectorAll("a")].map((a) =>
      a.getAttribute("href"),
    ),
  }));
  expect(found.active).toBe(0);
  expect(found.handlers).toBe(0);
  for (const href of found.hrefs) expect(href).toMatch(/^(https?:|mailto:|#)/);
  expect(alarms).toEqual([]);
  await reader.context().close();
});

test("a scan is told to use OCR PDF, and gets no file", async ({ page }) => {
  await open(page, { scan: true });
  await page.getByRole("button", { name: "Convert to HTML" }).click();
  await expect(
    page.getByRole("heading", { name: "No selectable text found" }),
  ).toBeVisible({ timeout: 60_000 });
  await expect(
    page.getByRole("link", { name: "Open OCR PDF" }),
  ).toHaveAttribute("href", "/tools/ocr-pdf");
  await expect(page.getByRole("button", { name: "Download HTML" })).toHaveCount(
    0,
  );
});
