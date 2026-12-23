import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { openEpub } from "../src/lib/workers/epub/package";
import {
  guidePdf,
  HOSTILE_BOOKMARK,
  type GuideOptions,
} from "./reflow-fixture";
import { captureNamedDownload } from "./client-proof/artifacts";
import { fileInput, waitForHydration } from "./helpers";

/**
 * PDF to EPUB through the served page, on the file the browser saves (audit
 * catalogue-missing-tools#5 and search-demand#9). Read back with the reader
 * EPUB to PDF opens books with, and each chapter with the browser's own XML
 * parser, which stops at the first thing that is not well-formed.
 *
 * `REFLOW_KEEP=<dir>` also keeps each file there, for readers outside this
 * repository.
 */
const KEEP = process.env.REFLOW_KEEP;

async function open(page: Page, guide: GuideOptions = {}): Promise<void> {
  await page.goto("/tools/pdf-to-epub");
  const input = fileInput(page);
  await waitForHydration(input);
  await input.setInputFiles({
    name: "guide.pdf",
    mimeType: "application/pdf",
    buffer: Buffer.from(await guidePdf(guide)),
  });
}

async function convert(page: Page, keepAs: string) {
  await page.getByRole("button", { name: "Convert to EPUB" }).click();
  await expect(page.getByRole("heading", { name: "EPUB ready" })).toBeVisible({
    timeout: 60_000,
  });
  const { name, bytes } = await captureNamedDownload(
    page,
    page.getByRole("button", { name: "Download EPUB" }),
  );
  expect(name).toBe("guide.epub");
  if (KEEP) {
    mkdirSync(KEEP, { recursive: true });
    writeFileSync(path.join(KEEP, keepAs), bytes);
  }
  expect(bytes.subarray(30, 58).toString("latin1")).toBe(
    "mimetypeapplication/epub+zip",
  );
  const opened = openEpub(new Uint8Array(bytes));
  if (!opened.ok) throw new Error(JSON.stringify(opened.refusal));
  const { book } = opened;
  const read = (file: string) => new TextDecoder().decode(book.zip.read(file)!);
  const files = [...book.chapters.map((c) => c.path), "EPUB/nav.xhtml"];
  // What each file holds, parsed as XML by the browser.
  const parsed = await page.evaluate(
    (sources) =>
      sources.map((source) => {
        const doc = new DOMParser().parseFromString(
          source,
          "application/xhtml+xml",
        );
        return {
          error: doc.querySelector("parsererror")?.textContent ?? null,
          text: doc.body?.textContent?.replace(/\s+/g, " ") ?? "",
          ids: [...doc.querySelectorAll("[id]")].map((el) => el.id),
          hrefs: [...doc.querySelectorAll("a")].map((a) =>
            a.getAttribute("href")!,
          ),
          images: [...doc.querySelectorAll("img")].map((img) =>
            img.getAttribute("src")!,
          ),
          active: doc.querySelectorAll("script,iframe,object,embed,form")
            .length,
        };
      }),
    files.map(read),
  );
  for (const file of parsed) {
    expect(file.error).toBeNull();
    expect(file.active).toBe(0);
  }
  return {
    book,
    read,
    docs: new Map(files.map((file, i) => [file, parsed[i]!])),
  };
}

test("the form starts with what the PDF says, and what is typed is the book's", async ({
  page,
}) => {
  await open(page, { bookmarks: true });
  await expect(page.getByLabel("Title")).toHaveValue("Harbour Field Guide");
  await expect(page.getByLabel("Author")).toHaveValue("Ada Marsh");
  await expect(page.getByLabel("Language")).toHaveValue("en-GB");
  await page.getByLabel("Title").fill('Tides & "Tools" <1>');
  await page.getByLabel("Language").selectOption({ label: "Bengali" });
  const { book, docs } = await convert(page, "guide.epub");
  expect([book.title, book.creator, book.language]).toEqual([
    'Tides & "Tools" <1>',
    "Ada Marsh",
    "bn",
  ]);
  const chapters = [
    "Welcome aboard",
    "What to carry",
    "Staying safe",
    "Paperwork",
  ];
  expect(book.toc.map((entry) => entry.title)).toEqual(chapters);
  const contents = page.getByRole("region", { name: "Table of contents" });
  await expect(contents.getByRole("listitem")).toHaveText(chapters);
  // Every link in the book opens a place that is in it.
  let inside = 0;
  for (const { hrefs } of docs.values())
    for (const href of hrefs) {
      if (/^https?:/.test(href)) continue;
      const [file, id] = href.split("#");
      expect(docs.get(`EPUB/${file}`)?.ids, href).toContain(id);
      inside += 1;
    }
  expect(inside).toBe(12);
  const text = [...docs.values()].map((d) => d.text).join(" ");
  expect(text).toContain("then moved to the town archive. A copy stays");
  expect(text).toContain("one example of each form");
  expect(text).not.toMatch(/Page \d of 4/);
  // Both pictures are files in the book that the browser can draw.
  const images = [...docs.values()].flatMap((d) => d.images);
  expect(images).toHaveLength(2);
  for (const src of images) {
    const data = Buffer.from(book.zip.read(`EPUB/${src}`)!).toString("base64");
    const width = await page.evaluate(async (b64) => {
      const bytes = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
      return (await createImageBitmap(new Blob([bytes]))).width;
    }, data);
    expect(width).toBeGreaterThan(300);
  }
});

test("without bookmarks the headings are the contents, and pictures can stay out", async ({
  page,
}) => {
  await open(page);
  await page.getByLabel("Keep the pictures").uncheck();
  const { book } = await convert(page, "guide-headings.epub");
  await expect(
    page.getByText("This PDF has no bookmarks, so these are its headings."),
  ).toBeVisible();
  expect(book.toc.map((e) => e.title)).toEqual(["Harbour Work"]);
  expect(book.toc[0]!.children.map((e) => e.title)).toEqual([
    "Tools",
    "Safety",
    "Forms",
  ]);
  expect(book.zip.names.filter((n) => /images/.test(n))).toEqual([]);
});

test("a hostile PDF's bookmark is a title, not markup", async ({ page }) => {
  await open(page, { hostile: true, bookmarks: true });
  const { book, docs } = await convert(page, "guide-hostile.epub");
  expect(book.toc[1]!.title).toBe(HOSTILE_BOOKMARK);
  for (const { hrefs } of docs.values())
    for (const href of hrefs)
      expect(href).toMatch(/^(https?:|mailto:|chapter-\d+\.xhtml#)/);
});

test("Cancel stops a long run and gives the form back", async ({ page }) => {
  // Hold the pictures' step: its module arrives only when released.
  await open(page);
  await expect(page.getByLabel("Title")).toHaveValue("Harbour Field Guide");
  let release = () => {};
  const held = new Promise<void>((resolve) => (release = resolve));
  await page.route("**/_next/static/chunks/**", async (route) => {
    await held;
    await route.continue();
  });
  const run = page.getByRole("button", { name: "Convert to EPUB" });
  await run.click();
  await page.getByRole("button", { name: "Cancel" }).click();
  release();
  await expect(run).toBeVisible({ timeout: 30_000 });
  await expect(run).toBeFocused();
  await expect(page.getByRole("heading", { name: "EPUB ready" })).toHaveCount(
    0,
  );
  await page.unroute("**/_next/static/chunks/**");
  await convert(page, "guide-after-cancel.epub");
});
