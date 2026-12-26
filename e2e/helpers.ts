import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, type Locator, type Page, type Route } from "@playwright/test";
import { PDFDocument, StandardFonts } from "pdf-lib";
import { drawRasterImage, embedRasterImage } from "../src/lib/pdf/raster-image";

/**
 * Generate a tiny, valid multi-page PDF in-process with pdf-lib. We never ship
 * or commit sample documents — fixtures are synthesized per run and written to
 * the OS temp dir, satisfying "generate fixtures safely" for the upload flow.
 */
export async function makePdfBytes(
  label: string,
  pageCount = 2,
): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  for (let i = 0; i < pageCount; i++) {
    const page = doc.addPage([320, 240]);
    page.drawText(`${label} — page ${i + 1}`, {
      x: 24,
      y: 200,
      size: 16,
      font,
    });
  }
  return doc.save();
}

/** Write a generated PDF to a temp file and return its path. */
export async function writeTempPdf(name: string, pages = 2): Promise<string> {
  const dir = mkdtempSync(join(tmpdir(), "pdfxyz-e2e-"));
  const path = join(dir, name);
  writeFileSync(path, await makePdfBytes(name, pages));
  return path;
}

/**
 * Generate a single-page PDF carrying a fillable AcroForm (one text field and
 * one checkbox), so the flatten runner has real fields to flatten end-to-end.
 */
export async function makeFormPdfBytes(label: string): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const page = doc.addPage([320, 240]);
  page.drawText(label, { x: 24, y: 210, size: 12, font });
  const form = doc.getForm();
  const name = form.createTextField("e2e.name");
  name.setText("Ada Lovelace");
  name.addToPage(page, { x: 24, y: 160, width: 200, height: 20 });
  const agree = form.createCheckBox("e2e.agree");
  agree.check();
  agree.addToPage(page, { x: 24, y: 130, width: 16, height: 16 });
  return doc.save();
}

/** Write a generated form PDF to a temp file and return its path. */
export async function writeTempFormPdf(name: string): Promise<string> {
  const dir = mkdtempSync(join(tmpdir(), "pdfxyz-e2e-"));
  const path = join(dir, name);
  writeFileSync(path, await makeFormPdfBytes(name));
  return path;
}

/** A 1×1 opaque PNG: the whole of a generated scan's page. */
const PNG_1PX = Uint8Array.from(
  Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
    "base64",
  ),
);

/**
 * What a scanner produces: each page one full-bleed image, and no text
 * operator anywhere — so no text layer to select. Embedded through the
 * product's own raster boundary, which `raster-embedder-boundary.test.ts`
 * holds every caller to (e2e included).
 */
export async function makeScanPdfBytes(pageCount = 1): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  const image = await embedRasterImage(doc, PNG_1PX, "png");
  for (let i = 0; i < pageCount; i++) {
    await drawRasterImage(doc.addPage([612, 792]), image, {
      x: 0,
      y: 0,
      width: 612,
      height: 792,
    });
  }
  return doc.save();
}

/** Write a generated scan to a temp file and return its path. */
export async function writeTempScanPdf(
  name: string,
  pages = 1,
): Promise<string> {
  const dir = mkdtempSync(join(tmpdir(), "pdfxyz-e2e-"));
  const path = join(dir, name);
  writeFileSync(path, await makeScanPdfBytes(pages));
  return path;
}

/** The runner/workspace file picker — every upload flow goes through this. */
export function fileInput(page: Page): Locator {
  return page.locator('input[type="file"]').first();
}

/**
 * Resolve once React has actually claimed `target`, i.e. the node is wired up
 * and will respond to events.
 *
 * Waiting for server-rendered copy to appear does NOT prove this: that markup
 * ships in the SSR HTML and is visible while hydration is still pending. React
 * instead tags every host node it hydrates with an internal `__reactFiber$…`
 * key, so the presence of that key is a direct signal about this exact element.
 */
export async function waitForHydration(target: Locator): Promise<void> {
  await target.waitFor({ state: "attached" });
  try {
    await expect
      .poll(
        () =>
          target.evaluate((el) =>
            Object.keys(el).some((k) => k.startsWith("__reactFiber$")),
          ),
        {
          message:
            "element never hydrated — the page is inert, so interactions are silently dropped",
        },
      )
      .toBe(true);
  } catch (error) {
    console.log(`NOT_HYDRATED ${await loadingState(target)}`);
    throw error;
  }
}

/**
 * What a page that stayed inert was waiting for, for the log. Seen in CI
 * (pdf-viewer, 2026-12-23) and here (merge-pdf, 2026-12-26).
 *
 * `failed` is the one to read first. The browser keeps a timing entry for a
 * request that FAILED too, with no bytes in it, so the first version of this
 * line, which asked only whether an entry was there, answered "unfinished: []"
 * for the very page whose script had not come. The page asks again for such a
 * script (`components/layout/script-retry.tsx`); one that is still in the list
 * failed every time. The number behind it is the server's answer, 0 for none.
 * `next` and `root` tell a page whose scripts never ran
 * from one that React began and did not finish; `hidden` a page that the
 * browser held back.
 */
async function loadingState(target: Locator): Promise<string> {
  return target
    .evaluate(() => {
      const entries = performance.getEntriesByType(
        "resource",
      ) as PerformanceResourceTiming[];
      const done = new Set(entries.map((entry) => entry.name));
      const came = new Set(
        entries.filter((e) => e.decodedBodySize > 0).map((e) => e.name),
      );
      const path = (url: string) => new URL(url).pathname;
      const asked = [...document.querySelectorAll("script")]
        .filter((script) => script.src && !script.noModule)
        .map((script) => script.src);
      return JSON.stringify({
        at: Math.round(performance.now()),
        readyState: document.readyState,
        scripts: asked.length,
        unfinished: asked.filter((src) => !done.has(src)).map(path),
        failed: [...done]
          .filter((name) => /\.js($|\?)/.test(name) && !came.has(name))
          .map((name) => {
            const last = entries.filter((e) => e.name === name).at(-1);
            return `${path(name)} ${last?.responseStatus}`;
          }),
        next: "next" in window,
        root: Object.keys(document).some((k) =>
          k.startsWith("__reactContainer$"),
        ),
        hidden: document.hidden,
      });
    })
    .catch((error: Error) => `unknown: ${error.message.split("\n")[0]}`);
}

/**
 * For a `page.route` handler that fetches a file itself. When the page has
 * closed with the request in flight there is nothing left to answer. Any other
 * failure used to be dropped the same way, and the page then waited for a
 * script that would never come; it is logged, and the browser asks itself.
 */
export async function letThrough(
  page: Page,
  route: Route,
  error: unknown,
): Promise<void> {
  if (page.isClosed()) return;
  console.log(
    `ROUTE_FETCH_FAILED ${new URL(route.request().url()).pathname}: ${String((error as Error).message).split("\n")[0]}`,
  );
  await route.continue().catch(() => {});
}

/**
 * Stage files through the page's file picker the way a user would.
 *
 * `setInputFiles` writes the file list and dispatches `change` synchronously.
 * Immediately after `page.goto` the input already exists in the server-rendered
 * HTML while hydration is still pending (~60ms locally, and far longer under
 * parallel-worker CPU contention), so there is no listener to receive that
 * event: the file is dropped without a trace and the spec fails seconds later
 * on a missing filename, pointing nowhere near the real cause. Gate the upload
 * on the input actually being live.
 */
export async function uploadFiles(
  page: Page,
  files: string | string[],
): Promise<void> {
  const input = fileInput(page);
  await waitForHydration(input);
  await input.setInputFiles(files);
}

/**
 * Attach a guard that records console errors and uncaught page errors. Used to
 * assert a page loads cleanly under the production CSP (a blocked script,
 * worker, or wasm surfaces here as a "Content Security Policy" console error).
 */
/**
 * Edit PDF's editor (since 2026-10-24): choose Text, click on page 1 as
 * drawn, type, and leave the box — one text box placed, the way a reader
 * places it. Resolves once the editor has said it was added.
 */
export async function placeEditorText(
  page: Page,
  words: string,
  tool: "Text" | "Note" = "Text",
) {
  await page.getByRole("button", { name: tool, exact: true }).click();
  await page.mouse.click(...(await editorPagePoint(page)));
  await page.keyboard.type(words);
  await page.keyboard.press("Escape");
  await expect(
    page.locator("[data-wysiwyg-editor] > [role=status]"),
  ).toContainText(tool === "Note" ? "Note added" : "Text box added");
}

/** A point on page 1 as drawn, a fifth of the way across and 60 px down. */
async function editorPagePoint(page: Page): Promise<[number, number]> {
  const sheet = page.locator('[data-editor-page="0"]');
  await sheet.scrollIntoViewIfNeeded();
  const box = (await sheet.boundingBox())!;
  return [box.x + box.width * 0.2, box.y + 60];
}

/**
 * Sign PDF (since 2026-10-24, the shared editor opened on Sign): type a
 * signature in the panel the editor opens with, use it, and click page 1.
 */
export async function placeTypedSignature(page: Page, name: string) {
  await page.getByRole("tab", { name: "Type" }).click();
  await page.getByLabel("Your name").fill(name);
  await page.getByRole("button", { name: "Use signature" }).click();
  await expect(page.locator("[data-signature-ready]")).toBeVisible();
  await page.mouse.click(...(await editorPagePoint(page)));
  await expect(
    page.locator("[data-wysiwyg-editor] > [role=status]"),
  ).toContainText("Signature placed");
}

export function attachConsoleGuard(page: Page) {
  const consoleErrors: string[] = [];
  const pageErrors: string[] = [];
  page.on("console", (msg) => {
    if (msg.type() === "error") consoleErrors.push(msg.text());
  });
  page.on("pageerror", (err) => pageErrors.push(err.message));
  return {
    consoleErrors,
    pageErrors,
    cspViolations: () =>
      consoleErrors.filter((t) =>
        /content security policy|refused to/i.test(t),
      ),
  };
}
