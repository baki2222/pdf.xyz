import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test, type Page } from "@playwright/test";
import {
  PDFArray,
  PDFDict,
  PDFDocument,
  PDFHexString,
  PDFName,
  PDFRef,
  PDFString,
} from "pdf-lib";
import { injectAxe } from "./axe-inject";
import { uploadFiles } from "./helpers";

/**
 * Multiple Pages per Sheet, read from the DOWNLOADED file and the panel.
 *
 * Audit n-up-pdf#5 (2026-12-06): the author and the bookmarks were dropped.
 * Audit n-up-pdf#6 (2026-12-06): Auto followed the first page alone, and the
 * panel showed no picture of where the pages land.
 */

const UI_TIMEOUT = 30_000;

/** A landscape cover, five portrait pages, an author, and three bookmarks. */
async function deckPdf(): Promise<string> {
  const doc = await PDFDocument.create();
  doc.addPage([842, 595]);
  for (let i = 0; i < 5; i += 1) doc.addPage([595, 842]);
  doc.setAuthor("A. Teacher");
  const ctx = doc.context;
  const pages = doc.getPages();
  const marks = [
    ["Cover", 0],
    ["Chapter 1", 2],
    ["Chapter 2", 5],
  ] as const;
  const root = ctx.nextRef();
  const refs = marks.map(() => ctx.nextRef());
  marks.forEach(([title, page], i) => {
    const dict: Record<string, unknown> = {
      Title: PDFHexString.fromText(title),
      Parent: root,
      Dest: [pages[page]!.ref, PDFName.of("Fit")],
    };
    if (i > 0) dict.Prev = refs[i - 1];
    if (i < refs.length - 1) dict.Next = refs[i + 1];
    ctx.assign(refs[i]!, ctx.obj(dict as never));
  });
  ctx.assign(
    root,
    ctx.obj({
      Type: "Outlines",
      First: refs[0]!,
      Last: refs[refs.length - 1]!,
      Count: refs.length,
    }),
  );
  doc.catalog.set(PDFName.of("Outlines"), root);
  const path = join(mkdtempSync(join(tmpdir(), "pdfxyz-e2e-")), "deck.pdf");
  writeFileSync(path, await doc.save());
  return path;
}

/** Each bookmark's title and the sheet number (0-based) it opens. */
async function outlineOf(bytes: Uint8Array) {
  const doc = await PDFDocument.load(bytes);
  const sheetOf = new Map(doc.getPages().map((p, i) => [p.ref, i]));
  const root = doc.catalog.lookupMaybe(PDFName.of("Outlines"), PDFDict);
  const out: [string, number][] = [];
  let ref = root?.get(PDFName.of("First"));
  for (let guard = 0; ref && guard < 100; guard += 1) {
    const item = doc.context.lookup(ref, PDFDict);
    const title = item.lookup(PDFName.of("Title"));
    const dest = item.lookup(PDFName.of("Dest"));
    out.push([
      title instanceof PDFHexString || title instanceof PDFString
        ? title.decodeText()
        : "",
      dest instanceof PDFArray
        ? (sheetOf.get(dest.get(0) as PDFRef) ?? -1)
        : -1,
    ]);
    ref = item.get(PDFName.of("Next"));
  }
  const first = doc.getPage(0);
  return {
    out,
    author: doc.getAuthor(),
    sheets: doc.getPageCount(),
    portrait: first.getWidth() < first.getHeight(),
  };
}

async function violations(page: Page): Promise<string[]> {
  await injectAxe(page);
  return page.evaluate(async () => {
    const axe = (
      window as unknown as {
        axe: {
          run: (
            ctx: Document,
            opts: object,
          ) => Promise<{ violations: { id: string; nodes: unknown[] }[] }>;
        };
      }
    ).axe;
    const r = await axe.run(document, {
      runOnly: {
        type: "tag",
        values: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"],
      },
    });
    return r.violations.map((v) => `${v.id} (${v.nodes.length})`);
  });
}

test("4 per sheet: portrait sheets despite a landscape cover, author and bookmarks kept", async ({
  page,
}) => {
  await page.goto("/tools/n-up-pdf");
  await uploadFiles(page, await deckPdf());
  await page.getByRole("button", { name: "4 per sheet" }).click();
  const diagram = page.getByRole("img", { name: /where the pages land/i });
  await expect(diagram).toHaveAttribute(
    "aria-label",
    /portrait sheet, 2 across and 2 down/,
    { timeout: UI_TIMEOUT },
  );
  expect(await violations(page)).toEqual([]);

  await page.getByRole("button", { name: /^create sheets$/i }).click();
  const button = page.getByRole("button", { name: /^download pdf$/i });
  await expect(button).toBeVisible({ timeout: UI_TIMEOUT });
  const [file] = await Promise.all([
    page.waitForEvent("download", { timeout: UI_TIMEOUT }),
    button.click(),
  ]);
  const read = await outlineOf(readFileSync((await file.path())!));
  expect(read.sheets).toBe(2);
  expect(read.portrait).toBe(true);
  expect(read.author).toBe("A. Teacher");
  // Page i is on sheet floor(i / 4).
  expect(read.out).toEqual([
    ["Cover", 0],
    ["Chapter 1", 0],
    ["Chapter 2", 1],
  ]);
});
