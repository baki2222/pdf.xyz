/**
 * A part pdf.js needs does not arrive: a character map (Chinese or Japanese
 * text whose font is not in the file) or an image decoder (JBIG2, JPEG 2000).
 * pdf.js draws such a page without it and says nothing. Until 2026-12-23 each
 * tool here then handed over a file with a hole in it and said "ready".
 *
 * On the SERVED page, for each group of tools: with the part blocked there is
 * one plain sentence and no file; with it let through, the same button makes
 * the whole file, without choosing the PDF again.
 */
import { expect, test, type Page } from "@playwright/test";
import JSZip from "jszip";
import { readFile } from "node:fs/promises";
import { inflateSync } from "node:zlib";
import { PDFDocument, PDFName, PDFNumber, PDFRawStream } from "pdf-lib";
import { PART_MISSING_MESSAGE } from "../src/lib/pdf/part-missing";
import { PART_WAIT_MS } from "../src/lib/pdf/pdfjs-parts";
import {
  CHINESE,
  JAPANESE,
  cjkPdf,
  commentPdf,
  heavyPagePdf,
  pictureAndTextPdf,
  sharedPicturePdf,
} from "../src/tests/pdf-part-fixtures";
import { fileInput, waitForHydration } from "./helpers";

const RUN_TIMEOUT = 60_000;
const PARTS = /\/pdfjs-(cmaps|wasm)\//;

/** One page each of Chinese and Japanese; two pages with one picture. */
const FILES = {
  cjk: () => cjkPdf(["chinese", "japanese"]),
  jbig2: () => sharedPicturePdf("jbig2", 2),
  jpx: () => sharedPicturePdf("jpx", 2),
};
type Kind = keyof typeof FILES;

/** The network between the page and the parts, with a switch. */
async function parts(page: Page) {
  const line = { down: true, refused: 0, served: 0 };
  await page.context().route(PARTS, (route) => {
    if (line.down) {
      line.refused += 1;
      return route.abort("connectionreset");
    }
    line.served += 1;
    return route.continue();
  });
  return line;
}

/** Nobody left a refusal unhandled. */
let loose: string[] = [];
test.beforeEach(({ page }) => {
  loose = [];
  page.on("pageerror", (error) => loose.push(String(error)));
});
test.afterEach(() => expect(loose).toEqual([]));

async function choose(page: Page, slug: string, files: Uint8Array[]) {
  await page.goto(`/tools/${slug}`);
  const input = fileInput(page);
  await waitForHydration(input);
  await input.setInputFiles(
    files.map((bytes, i) => ({
      name: `file-${i + 1}.pdf`,
      mimeType: "application/pdf",
      buffer: Buffer.from(bytes),
    })),
  );
}

const run = (page: Page) =>
  page
    .locator("main [data-run-trigger]")
    .first()
    .click({ timeout: RUN_TIMEOUT });
const downloads = (page: Page) =>
  page.locator("main").getByRole("button", { name: /^Download/i });
const refusal = (page: Page) =>
  page.locator("main").getByText(PART_MISSING_MESSAGE).first();

async function saved(page: Page): Promise<Uint8Array> {
  const button = downloads(page).first();
  await expect(button).toBeVisible({ timeout: RUN_TIMEOUT });
  const download = page.waitForEvent("download", { timeout: RUN_TIMEOUT });
  await button.click();
  return new Uint8Array(await readFile(await (await download).path()));
}

/** Refused with the part blocked, whole with it let through. */
async function refusedThenSaved(
  page: Page,
  line: { down: boolean; refused: number },
) {
  await run(page);
  await expect(refusal(page)).toBeVisible({ timeout: RUN_TIMEOUT });
  await expect(downloads(page)).toHaveCount(0);
  expect(line.refused).toBeGreaterThan(0);
  line.down = false;
  await run(page);
  const bytes = await saved(page);
  await expect(refusal(page)).toHaveCount(0);
  return bytes;
}

/** The dark share of a PNG or JPEG, as this browser decodes it. */
const darkShare = (page: Page, picture: Uint8Array) =>
  page.evaluate(async (base64) => {
    const bytes = Uint8Array.from(atob(base64), (c) => c.charCodeAt(0));
    const bitmap = await createImageBitmap(new Blob([bytes]));
    const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
    const context = canvas.getContext("2d")!;
    context.drawImage(bitmap, 0, 0);
    const { data } = context.getImageData(0, 0, bitmap.width, bitmap.height);
    let dark = 0;
    for (let i = 0; i < data.length; i += 4)
      if (data[i]! + data[i + 1]! + data[i + 2]! < 384) dark += 1;
    return dark / (data.length / 4);
  }, Buffer.from(picture).toString("base64"));

/** The dark share of the one picture each page of an image-only PDF is. */
async function darkPages(page: Page, pdf: Uint8Array): Promise<number[]> {
  const doc = await PDFDocument.load(pdf);
  const shares: number[] = [];
  for (const [, object] of doc.context.enumerateIndirectObjects()) {
    if (!(object instanceof PDFRawStream)) continue;
    const { dict, contents } = object;
    if (dict.get(PDFName.of("Subtype")) !== PDFName.of("Image")) continue;
    if (String(dict.get(PDFName.of("Filter"))).includes("DCTDecode")) {
      shares.push(await darkShare(page, contents));
      continue;
    }
    expect(
      dict.lookup(PDFName.of("BitsPerComponent"), PDFNumber).asNumber(),
    ).toBe(8);
    const raw = inflateSync(contents);
    shares.push(raw.filter((v) => v < 128).length / raw.length);
  }
  return shares;
}

/** Text covers a few hundredths of its page, the pictures far more. */
const expectDrawn = (kind: Kind, shares: number[]) => {
  expect(shares).toHaveLength(2);
  for (const share of shares)
    expect(share).toBeGreaterThan(kind === "cjk" ? 0.005 : 0.1);
};

test.describe("picture output", () => {
  for (const [slug, kinds] of [
    ["pdf-to-jpg", ["cjk", "jbig2", "jpx"]],
    ["pdf-to-png", ["cjk"]],
    ["pdf-to-tiff", ["jbig2"]],
    ["grayscale-pdf", ["cjk", "jpx"]],
  ] as const)
    for (const kind of kinds)
      test(`${slug}, ${kind}`, async ({ page }) => {
        test.setTimeout(RUN_TIMEOUT * 3);
        const line = await parts(page);
        await choose(page, slug, [await FILES[kind]()]);
        const bytes = await refusedThenSaved(page, line);
        if (slug === "grayscale-pdf")
          return expectDrawn(kind, await darkPages(page, bytes));
        if (slug === "pdf-to-tiff") {
          // This browser reads no TIFF: its two pages are not one blank twice.
          expect(bytes.length).toBeGreaterThan(1000);
          return;
        }
        const zip = await JSZip.loadAsync(bytes);
        const shares: number[] = [];
        for (const name of Object.keys(zip.files))
          shares.push(
            await darkShare(page, await zip.file(name)!.async("uint8array")),
          );
        expectDrawn(kind, shares);
      });
});

test.describe("redaction and flattening that draw pages", () => {
  for (const kind of ["cjk", "jbig2", "jpx"] as const) {
    test(`flatten-pdf, ${kind}`, async ({ page }) => {
      test.setTimeout(RUN_TIMEOUT * 3);
      const line = await parts(page);
      await choose(page, "flatten-pdf", [await FILES[kind]()]);
      await page.getByRole("radio", { name: "Flatten to images" }).click();
      expectDrawn(
        kind,
        await darkPages(page, await refusedThenSaved(page, line)),
      );
    });

    test(`redact-pdf, ${kind}`, async ({ page }) => {
      test.setTimeout(RUN_TIMEOUT * 3);
      const line = await parts(page);
      await choose(page, "redact-pdf", [await FILES[kind]()]);
      // A box too small to pass for the page's own ink.
      await page.getByLabel("Width (pt)").fill("20");
      await page.getByLabel("Height (pt)").fill("20");
      await page.getByRole("button", { name: /add area/i }).click();
      expectDrawn(
        kind,
        await darkPages(page, await refusedThenSaved(page, line)),
      );
    });
  }
});

test.describe("text output", () => {
  test("pdf-to-text", async ({ page }) => {
    test.setTimeout(RUN_TIMEOUT * 3);
    const line = await parts(page);
    await choose(page, "pdf-to-text", [await FILES.cjk()]);
    const text = new TextDecoder().decode(await refusedThenSaved(page, line));
    expect(text).toContain(CHINESE);
    expect(text).toContain(JAPANESE);
  });

  test("pdf-to-markdown", async ({ page }) => {
    test.setTimeout(RUN_TIMEOUT * 3);
    const line = await parts(page);
    await choose(page, "pdf-to-markdown", [await FILES.cjk()]);
    const text = new TextDecoder().decode(await refusedThenSaved(page, line));
    expect(text).toContain(CHINESE);
    expect(text).toContain(JAPANESE);
  });

  for (const kind of ["cjk", "jbig2", "jpx"] as const)
    for (const slug of ["pdf-to-html", "pdf-to-epub"])
      test(`${slug}, ${kind}`, async ({ page }) => {
        test.setTimeout(RUN_TIMEOUT * 3);
        const line = await parts(page);
        await choose(page, slug, [
          kind === "cjk" ? await FILES.cjk() : await pictureAndTextPdf(kind),
        ]);
        const bytes = await refusedThenSaved(page, line);
        const pictures: Uint8Array[] = [];
        let text = "";
        if (slug === "pdf-to-html") {
          text = new TextDecoder().decode(bytes);
          for (const [, data] of text.matchAll(
            /data:image\/\w+;base64,([^"]+)/g,
          ))
            pictures.push(Buffer.from(data!, "base64"));
        } else {
          const zip = await JSZip.loadAsync(bytes);
          for (const [name, entry] of Object.entries(zip.files))
            if (/\.x?html$/.test(name)) text += await entry.async("string");
            else if (/\.(png|jpe?g)$/.test(name))
              pictures.push(await entry.async("uint8array"));
        }
        if (kind === "cjk") {
          expect(text).toContain(CHINESE);
          expect(text).toContain(JAPANESE);
        } else {
          expect(pictures.length).toBeGreaterThan(0);
          for (const picture of pictures)
            expect(await darkShare(page, picture)).toBeGreaterThan(0.1);
        }
      });
});

test.describe("reading for another step", () => {
  test("a scan is not announced where a map is missing (the way to OCR)", async ({
    page,
  }) => {
    test.setTimeout(RUN_TIMEOUT * 3);
    const line = await parts(page);
    await choose(page, "pdf-to-text", [await cjkPdf()]);
    await run(page);
    await expect(refusal(page)).toBeVisible({ timeout: RUN_TIMEOUT });
    // "No selectable text" with the way to OCR PDF was said here.
    await expect(
      page.locator("[data-tool-panel]").getByText(/no selectable text/i),
    ).toHaveCount(0);
    line.down = false;
    await run(page);
    expect(new TextDecoder().decode(await saved(page))).toContain(CHINESE);
  });

  test("compare-pdf: the text, then the overlay", async ({ page }) => {
    test.setTimeout(RUN_TIMEOUT * 4);
    const line = await parts(page);
    await choose(page, "compare-pdf", [
      await FILES.cjk(),
      await cjkPdf(["chinese", "chinese"]),
    ]);
    const compare = page.getByRole("button", { name: /compare pdfs/i });
    await compare.click({ timeout: RUN_TIMEOUT });
    await expect(refusal(page)).toBeVisible({ timeout: RUN_TIMEOUT });
    line.down = false;
    await compare.click();
    await expect(
      page.getByRole("heading", { name: /difference|change/i }).first(),
    ).toBeVisible({ timeout: RUN_TIMEOUT });
  });

  test("compare-pdf overlay, jbig2", async ({ page }) => {
    test.setTimeout(RUN_TIMEOUT * 4);
    const line = await parts(page);
    await choose(page, "compare-pdf", [
      await pictureAndTextPdf("jbig2"),
      await pictureAndTextPdf("jbig2"),
    ]);
    await page
      .getByRole("button", { name: /compare pdfs/i })
      .click({ timeout: RUN_TIMEOUT });
    const overlay = page.locator("[data-chunk='pdfxyz:lazy:compare-overlay']");
    await page
      .getByRole("button", { name: /Overlay pages|Compare pages visually/ })
      .first()
      .click({ timeout: RUN_TIMEOUT });
    await expect(overlay.getByText(/did not load/).first()).toBeVisible({
      timeout: RUN_TIMEOUT,
    });
    await expect(overlay.locator("canvas")).toHaveCount(0);
    line.down = false;
    await overlay.getByRole("button", { name: "Try again" }).click();
    await expect(overlay.locator("canvas").first()).toBeVisible({
      timeout: RUN_TIMEOUT,
    });
    await expect(overlay.getByText(/did not load/)).toHaveCount(0);
  });

  test("split-pdf by text, and Redact PDF's search", async ({ page }) => {
    test.setTimeout(RUN_TIMEOUT * 4);
    const line = await parts(page);
    await choose(page, "split-pdf", [await FILES.cjk()]);
    await page.getByRole("button", { name: "By text", exact: true }).click();
    await expect(refusal(page)).toBeVisible({ timeout: RUN_TIMEOUT });
    line.down = false;
    // The previews of the pages failed too, with a Try again of their own.
    await page
      .getByRole("alert")
      .filter({ hasText: PART_MISSING_MESSAGE })
      .locator("xpath=following::button[normalize-space()='Try again'][1]")
      .click();
    await page
      .getByLabel("Start a new file at every page containing")
      .fill(JAPANESE);
    await expect(
      page
        .getByRole("list", { name: "Files this split will make" })
        .getByRole("listitem"),
    ).toHaveCount(2, { timeout: RUN_TIMEOUT });

    line.down = true;
    await choose(page, "redact-pdf", [await FILES.cjk()]);
    await page.getByLabel(/search the text/i).fill(CHINESE.slice(0, 2));
    const find = page.getByRole("button", { name: /^find$/i });
    await find.click();
    await expect(refusal(page)).toBeVisible({ timeout: RUN_TIMEOUT });
    line.down = false;
    await find.click();
    await expect(page.getByText(/1 of 1 will be redacted/i)).toBeVisible({
      timeout: RUN_TIMEOUT,
    });
  });

  test("crop-pdf finds no margins on a page it could not draw", async ({
    page,
  }) => {
    test.setTimeout(RUN_TIMEOUT * 3);
    const line = await parts(page);
    await choose(page, "crop-pdf", [await FILES.cjk()]);
    await page.getByRole("radio", { name: "Auto", exact: true }).click();
    const detect = page.getByRole("button", {
      name: /^find (white )?margins/i,
    });
    await detect.click();
    await expect(refusal(page)).toBeVisible({ timeout: RUN_TIMEOUT });
    line.down = false;
    await detect.click();
    await expect(
      page.getByRole("button", { name: "Find margins again" }),
    ).toBeVisible({ timeout: RUN_TIMEOUT });
    await expect(refusal(page)).toHaveCount(0);
  });

  test("extract-images: the same page, a second try, no reload", async ({
    page,
  }) => {
    test.setTimeout(RUN_TIMEOUT * 3);
    const line = await parts(page);
    await choose(page, "extract-images", [await FILES.jbig2()]);
    await run(page);
    await expect(
      page.getByText(/decoder this image needs did not load/).first(),
    ).toBeVisible({ timeout: RUN_TIMEOUT });
    await expect(downloads(page)).toHaveCount(0);
    line.down = false;
    await page.getByRole("button", { name: "Scan again" }).click();
    await run(page);
    const picture = await saved(page);
    expect(await darkShare(page, picture)).toBeGreaterThan(0.1);
  });
});

const boardNote = (page: Page) =>
  page.getByRole("status").filter({ hasText: "Live previews couldn" });

/** The board's Try again draws all its pages, in the document it has open. */
async function boardDraws(page: Page, pages: number) {
  await boardNote(page).getByRole("button", { name: "Try again" }).click();
  await expect(page.locator('main img[src^="blob:"]')).toHaveCount(pages, {
    timeout: RUN_TIMEOUT,
  });
  await expect(boardNote(page)).toHaveCount(0, { timeout: RUN_TIMEOUT });
}

test.describe("previews", () => {
  test("pdf-viewer: the page says so, and Try again draws it", async ({
    page,
  }) => {
    test.setTimeout(RUN_TIMEOUT * 3);
    const line = await parts(page);
    await choose(page, "pdf-viewer", [await FILES.cjk()]);
    const sheet = page.locator('[data-viewer-page="1"]');
    const again = sheet.getByRole("button", { name: "Try again" });
    await expect(again).toBeVisible({ timeout: RUN_TIMEOUT });
    await expect(sheet.locator("canvas")).toHaveCount(0);

    await page.getByRole("button", { name: "Search", exact: true }).click();
    const field = page.getByRole("searchbox", { name: "Find in document" });
    await field.fill(CHINESE);
    await field.press("Enter");
    const status = page.locator("[data-viewer-search-status]");
    await expect(status).toContainText(
      "A part needed to read 2 pages did not load, so they were not searched.",
      { timeout: RUN_TIMEOUT },
    );
    await expect(status).not.toContainText("no selectable text");

    line.down = false;
    await field.press("Enter");
    await expect(status).toContainText("1 match on 1 page.", {
      timeout: RUN_TIMEOUT,
    });
    await again.focus();
    await page.keyboard.press("Enter");
    await expect(sheet.locator("canvas")).toBeVisible({ timeout: RUN_TIMEOUT });
  });

  test("edit-pdf: an empty page is explained, and Try again draws it", async ({
    page,
  }) => {
    test.setTimeout(RUN_TIMEOUT * 3);
    const line = await parts(page);
    await choose(page, "edit-pdf", [await FILES.cjk()]);
    const note = page.locator("[data-part-missing]");
    await expect(note).toBeVisible({ timeout: RUN_TIMEOUT });
    // Find used to say "Reading text…" for good.
    await page.keyboard.press("Control+f");
    await page.getByRole("searchbox", { name: "Find" }).fill(CHINESE);
    const status = page.locator("[data-find-status]");
    await expect(status).toHaveText(
      "No matches. A part needed to read 2 pages did not load, so they were not searched.",
      { timeout: RUN_TIMEOUT },
    );
    line.down = false;
    await note.getByRole("button", { name: "Try again" }).click();
    await expect(
      page.locator('[data-editor-page="0"] [data-page-raster] canvas'),
    ).toBeVisible({ timeout: RUN_TIMEOUT });
    await expect(note).toHaveCount(0);
    await expect(status).toHaveText("1 of 1 match", { timeout: RUN_TIMEOUT });
  });

  for (const slug of ["rotate-pdf", "organize-pages", "remove-pages"])
    test(`${slug}: the page board says so, and Try again draws it`, async ({
      page,
    }) => {
      test.setTimeout(RUN_TIMEOUT * 3);
      const line = await parts(page);
      await choose(page, slug, [await FILES.jbig2()]);
      await expect(boardNote(page)).toBeVisible({ timeout: RUN_TIMEOUT });
      line.down = false;
      await boardDraws(page, 2);
    });
});

/**
 * A second document in the tab: a larger page, the sidebar's previews, a run
 * beside a page board. When it closed it let go of the decoder's request for
 * all of them. The first then kept "no picture": a blank file, or a "Try
 * again" that never worked.
 */
test.describe("a second document that opens and closes meanwhile", () => {
  const larger = (page: Page) =>
    page.getByRole("button", { name: "View page 1 larger" });

  test("pdf-to-jpg: no blank picture from a run that was waiting", async ({
    page,
  }) => {
    test.setTimeout(RUN_TIMEOUT * 3);
    const line = await parts(page);
    await choose(page, "pdf-to-jpg", [await sharedPicturePdf("stencil", 1)]);
    await page.getByRole("button", { name: "Select pages" }).click();
    await page.getByRole("textbox", { name: /pages/i }).first().fill("1");
    await larger(page).click();
    await expect(page.getByRole("dialog")).toBeVisible();
    await expect.poll(() => line.refused).toBeGreaterThan(0);
    await page.keyboard.press("Escape");
    await expect(page.getByRole("dialog")).toHaveCount(0);
    const picture = await refusedThenSaved(page, line);
    expect(await darkShare(page, picture)).toBeGreaterThan(0.1);
  });

  for (const kind of ["jbig2", "jpx", "stencil"] as const)
    test(`pdf-viewer, ${kind}: Try again after the thumbnails were open`, async ({
      page,
    }) => {
      test.setTimeout(RUN_TIMEOUT * 3);
      const line = await parts(page);
      await choose(page, "pdf-viewer", [await sharedPicturePdf(kind, 2)]);
      const sheet = page.locator('[data-viewer-page="1"]');
      const again = sheet.getByRole("button", { name: "Try again" });
      await expect(again).toBeVisible({ timeout: RUN_TIMEOUT });
      const sidebar = page.getByRole("button", { name: "Thumbnails" }).first();
      const before = line.refused;
      await sidebar.click();
      await expect.poll(() => line.refused).toBeGreaterThan(before);
      // The page is drawn anew at its new width, and is refused again.
      const failed = page.waitForFunction(() => {
        const at = window as { drawnAnew?: boolean };
        const note = document.querySelector(
          '[data-viewer-page="1"] [data-viewer-page-failed]',
        );
        at.drawnAnew ||= !note;
        return at.drawnAnew && !!note;
      });
      await sidebar.click();
      await failed;
      await expect(again).toBeVisible({ timeout: RUN_TIMEOUT });
      line.down = false;
      await again.click();
      const canvas = sheet.locator("canvas").first();
      await expect(canvas).toBeVisible({ timeout: RUN_TIMEOUT });
      const dark = await canvas.evaluate((el: HTMLCanvasElement) => {
        const { data } = el
          .getContext("2d")!
          .getImageData(0, 0, el.width, el.height);
        return data.filter((v, i) => i % 4 === 0 && v < 128).length;
      });
      expect(dark).toBeGreaterThan(1000);
    });

  test("pdf-to-jpg: the page board's Try again after a run was refused", async ({
    page,
  }) => {
    test.setTimeout(RUN_TIMEOUT * 3);
    const line = await parts(page);
    await choose(page, "pdf-to-jpg", [await sharedPicturePdf("jpx", 4)]);
    await page.getByRole("button", { name: "Select pages" }).click();
    await page.getByRole("textbox", { name: /pages/i }).first().fill("1-4");
    await run(page);
    await expect(refusal(page)).toBeVisible({ timeout: RUN_TIMEOUT });
    line.down = false;
    await boardDraws(page, 4);
  });

  test("organize-pages: Try again after a page was looked at larger", async ({
    page,
  }) => {
    test.setTimeout(RUN_TIMEOUT * 3);
    const line = await parts(page);
    await choose(page, "organize-pages", [await sharedPicturePdf("jpx", 12)]);
    // Said at the first page that failed, not after all twelve: each waits
    // for the decoder about a second.
    await expect(boardNote(page)).toBeVisible({ timeout: 6_000 });
    await larger(page).click();
    await expect(page.getByRole("dialog")).toBeVisible();
    await page.keyboard.press("Escape");
    line.down = false;
    await boardDraws(page, 12);
  });
});

test.describe("a comment whose map is missing", () => {
  for (const slug of ["pdf-to-markdown", "pdf-to-html", "pdf-to-epub"])
    test(slug, async ({ page }) => {
      test.setTimeout(RUN_TIMEOUT * 3);
      const line = await parts(page);
      await choose(page, slug, [await commentPdf()]);
      const bytes = await refusedThenSaved(page, line);
      expect(bytes.length).toBeGreaterThan(0);
      if (slug !== "pdf-to-epub")
        expect(new TextDecoder().decode(bytes)).toContain("Harbour notes");
    });

  test("create-forms, Find fields", async ({ page }) => {
    test.setTimeout(RUN_TIMEOUT * 3);
    const line = await parts(page);
    await choose(page, "create-forms", [await commentPdf()]);
    const find = page.getByRole("button", { name: /^Find fields/ });
    await find.click();
    await expect(refusal(page)).toBeVisible({ timeout: RUN_TIMEOUT });
    line.down = false;
    await find.click();
    await expect(
      page.getByText(/Found nothing to suggest/).first(),
    ).toBeVisible({ timeout: RUN_TIMEOUT });
  });
});

test.describe("a web page answered in the part's place, whatever it is sent as", () => {
  for (const type of ["text/plain", "application/octet-stream"])
    for (const [slug, kind] of [
      ["pdf-to-text", "cjk"],
      ["pdf-to-jpg", "jbig2"],
    ] as const)
      test(`${slug}, ${type}`, async ({ page }) => {
        test.setTimeout(RUN_TIMEOUT * 3);
        const line = { down: true, refused: 0 };
        await page.context().route(PARTS, (route) => {
          if (!line.down) return route.continue();
          line.refused += 1;
          return route.fulfill({
            contentType: type,
            body: "<!doctype html><title>Sign in</title>",
          });
        });
        await choose(page, slug, [await FILES[kind]()]);
        const bytes = await refusedThenSaved(page, line);
        expect(bytes.length).toBeGreaterThan(0);
      });
});

/**
 * pdf.js decodes a STENCIL (an image mask) to list a page, so a read of the
 * text beside one waited for a decoder it has no use for, and was refused
 * (2026-12-24, never shipped).
 */
test.describe("text over a stencil does not need the decoder", () => {
  for (const slug of ["pdf-to-text", "pdf-to-markdown"])
    test(slug, async ({ page }) => {
      test.setTimeout(RUN_TIMEOUT * 2);
      await parts(page);
      await choose(page, slug, [await pictureAndTextPdf("stencil")]);
      await run(page);
      const text = new TextDecoder().decode(await saved(page));
      expect(text.match(/Harbour notes/g)).toHaveLength(2);
      await expect(refusal(page)).toHaveCount(0);
    });

  for (const slug of ["pdf-to-html", "pdf-to-epub"])
    test(`${slug}, pictures off`, async ({ page }) => {
      test.setTimeout(RUN_TIMEOUT * 2);
      await parts(page);
      await choose(page, slug, [await pictureAndTextPdf("stencil")]);
      await page
        .getByRole("checkbox", { name: /pictures/i })
        .first()
        .uncheck();
      await run(page);
      expect((await saved(page)).length).toBeGreaterThan(0);
      await expect(refusal(page)).toHaveCount(0);
    });

  test("create-forms, Find fields", async ({ page }) => {
    test.setTimeout(RUN_TIMEOUT * 2);
    await parts(page);
    await choose(page, "create-forms", [await pictureAndTextPdf("stencil")]);
    await page.getByRole("button", { name: /^Find fields/ }).click();
    await expect(page.getByText(/Full name/).first()).toBeVisible({
      timeout: RUN_TIMEOUT,
    });
    await expect(refusal(page)).toHaveCount(0);
  });
});

test.describe("tools that only move pages do not need the part", () => {
  test("booklet-pdf", async ({ page }) => {
    await parts(page);
    await choose(page, "booklet-pdf", [await FILES.jpx()]);
    await run(page);
    const doc = await PDFDocument.load(await saved(page));
    expect(doc.getPageCount()).toBeGreaterThan(0);
  });

  test("rotate-pdf", async ({ page }) => {
    await parts(page);
    await choose(page, "rotate-pdf", [await FILES.cjk()]);
    await page.getByRole("button", { name: "Right", exact: true }).click();
    await run(page);
    const doc = await PDFDocument.load(await saved(page));
    expect(doc.getPage(0).getRotation().angle).toBe(90);
  });

  test("merge-pdf", async ({ page }) => {
    await parts(page);
    await choose(page, "merge-pdf", [await FILES.cjk(), await FILES.jpx()]);
    await run(page);
    const doc = await PDFDocument.load(await saved(page));
    expect(doc.getPageCount()).toBe(4);
  });
});

test("with the wasm decoder alone blocked the script version is enough", async ({
  page,
}) => {
  test.setTimeout(RUN_TIMEOUT * 2);
  let refused = 0;
  await page.context().route(/\.wasm$/, (route) => {
    refused += 1;
    return route.abort("connectionreset");
  });
  await choose(page, "flatten-pdf", [await FILES.jbig2()]);
  await page.getByRole("radio", { name: "Flatten to images" }).click();
  await run(page);
  expectDrawn("jbig2", await darkPages(page, await saved(page)));
  expect(refused).toBeGreaterThan(0);
});

/**
 * The first try with both forms of the decoder missing, the second with only
 * the script version there, as behind a filter that stops .wasm. The first
 * try used to spoil pdf.js's worker for the visit: every picture was blank.
 */
for (const kind of ["jbig2", "jpx", "stencil"] as const)
  test(`pdf-to-jpg, ${kind}: a failed try, and then only the script version comes`, async ({
    page,
  }) => {
    test.setTimeout(RUN_TIMEOUT * 3);
    let blocked = PARTS;
    const scripts: string[] = [];
    await page.context().route(PARTS, (route) => {
      const url = route.request().url();
      if (blocked.test(url)) return route.abort("connectionreset");
      if (url.endsWith("_nowasm_fallback.js")) scripts.push(url);
      return route.continue();
    });
    await choose(page, "pdf-to-jpg", [await sharedPicturePdf(kind, 2)]);
    await run(page);
    await expect(refusal(page)).toBeVisible({ timeout: RUN_TIMEOUT });
    await expect(downloads(page)).toHaveCount(0);
    // A stencil keeps the worker busy for good, so that one is ended.
    if (kind === "stencil")
      await expect.poll(() => page.workers().length).toBe(0);
    blocked = /\.wasm$/;
    await run(page);
    const zip = await JSZip.loadAsync(await saved(page));
    const names = Object.keys(zip.files);
    expect(names).toHaveLength(2);
    for (const name of names)
      expect(
        await darkShare(page, await zip.file(name)!.async("uint8array")),
      ).toBeGreaterThan(0.1);
    expect(scripts.length).toBeGreaterThan(0);
  });

test("pdf-to-jpg: a slow page that needs no decoder is saved without one", async ({
  page,
}) => {
  test.setTimeout(RUN_TIMEOUT * 4);
  const line = await parts(page);
  await choose(page, "pdf-to-jpg", [await heavyPagePdf(150_000)]);
  // The board has asked for the second page's decoder, and not got it.
  await page.getByRole("button", { name: "Select pages" }).click();
  await expect(boardNote(page)).toBeVisible({ timeout: RUN_TIMEOUT });
  expect(line.refused).toBeGreaterThan(0);
  await page.getByRole("textbox", { name: /pages/i }).first().fill("1");
  await run(page);
  const picture = await saved(page);
  expect(await darkShare(page, picture)).toBeGreaterThan(0.1);
});

/** Asked for, and never answered. */
async function silent(page: Page) {
  const line = { hangs: true, asked: 0 };
  await page.context().route(PARTS, (route) => {
    if (!line.hangs) return route.continue();
    line.asked += 1;
  });
  return line;
}

for (const [slug, kind] of [
  ["pdf-to-html", "cjk"],
  ["pdf-to-epub", "cjk"],
  ["pdf-to-html", "stencil"],
] as const)
  test(`${slug}, ${kind}: Cancel comes back while a part never answers`, async ({
    page,
  }) => {
    test.setTimeout(RUN_TIMEOUT * 3);
    const line = await silent(page);
    await choose(page, slug, [
      kind === "cjk" ? await FILES.cjk() : await pictureAndTextPdf(kind),
    ]);
    await run(page);
    await expect.poll(() => line.asked).toBeGreaterThan(0);
    await page
      .locator("main")
      .getByRole("button", { name: /^Cancel/ })
      .first()
      .click();
    await expect(page.locator("main [data-run-trigger]").first()).toBeEnabled({
      timeout: 5_000,
    });
    line.hangs = false;
    await run(page);
    expect((await saved(page)).length).toBeGreaterThan(0);
  });

test("pdf-to-text: a part that never answers is given up by itself", async ({
  page,
}) => {
  test.setTimeout(PART_WAIT_MS + RUN_TIMEOUT * 2);
  const line = await silent(page);
  await choose(page, "pdf-to-text", [await FILES.cjk()]);
  await run(page);
  await expect(refusal(page)).toBeVisible({
    timeout: PART_WAIT_MS + RUN_TIMEOUT,
  });
  line.hangs = false;
  await run(page);
  expect(new TextDecoder().decode(await saved(page))).toContain(CHINESE);
});

test("pdf-to-jpg: Cancel comes back while a character map is on its way", async ({
  page,
}) => {
  test.setTimeout(RUN_TIMEOUT * 3);
  const line = { hangs: true, asked: 0 };
  await page.context().route(PARTS, (route) => {
    if (!line.hangs) return route.continue();
    line.asked += 1;
  });
  await choose(page, "pdf-to-jpg", [await FILES.cjk()]);
  await run(page);
  await expect.poll(() => line.asked).toBeGreaterThan(0);
  await page
    .locator("main")
    .getByRole("button", { name: /^Cancel/ })
    .first()
    .click();
  await expect(page.locator("main [data-run-trigger]").first()).toBeEnabled({
    timeout: 5_000,
  });
  line.hangs = false;
  await run(page);
  const zip = await JSZip.loadAsync(await saved(page));
  const shares: number[] = [];
  for (const name of Object.keys(zip.files))
    shares.push(
      await darkShare(page, await zip.file(name)!.async("uint8array")),
    );
  expectDrawn("cjk", shares);
});
