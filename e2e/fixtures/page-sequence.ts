import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { expect, type Page } from "@playwright/test";
import JSZip from "jszip";
import { PDFDocument, StandardFonts } from "pdf-lib";
import { PDFJS_DOCUMENT_DEFAULTS } from "../../src/lib/pdf/wasm-assets";
import { fileInput, waitForHydration } from "../helpers";

/**
 * Files, and an independent reading of what came back, for the proofs of one
 * page-number sequence across several PDFs (audit page-numbers#4): every
 * page of a source says which file and page it is, so a number on the wrong
 * page, or a file out of order, cannot pass.
 */

/** Every wait of these specs: a lazy chunk, a count, a run. */
export const SEQUENCE_WAIT_MS = 30_000;

export const SEQUENCE_PAGE = { width: 612, height: 792 };

export async function sourcePdf(name: string, pages: number) {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  for (let i = 1; i <= pages; i += 1)
    doc
      .addPage([SEQUENCE_PAGE.width, SEQUENCE_PAGE.height])
      .drawText(`${name} page ${i}`, { x: 72, y: 700, size: 18, font });
  return {
    name: `${name}.pdf`,
    mimeType: "application/pdf",
    buffer: Buffer.from(await doc.save()),
  };
}

export async function openPageNumbers(
  page: Page,
  files: Awaited<ReturnType<typeof sourcePdf>>[],
) {
  await page.goto("/tools/page-numbers");
  const input = fileInput(page);
  await waitForHydration(input);
  await input.setInputFiles(files);
}

export const batchRows = (page: Page) =>
  page.getByRole("list", { name: "Files in this batch" }).getByRole("listitem");

export interface ReadPage {
  /** The page's own marker, drawn by `sourcePdf`. */
  source: string;
  /** The stamped label: the text nearest the bottom edge. */
  label: string;
  /** Its left edge and baseline, from the bottom-left corner. */
  x: number;
  y: number;
  width: number;
  /** The base font its last text run is set in. */
  font: string;
}

/** Every page of a saved PDF as pdf.js reads it, in the test process. */
export async function readNumbered(bytes: Uint8Array): Promise<ReadPage[]> {
  const pdfjs = await import("pdfjs-dist/legacy/build/pdf.mjs");
  const require = createRequire(join(process.cwd(), "package.json"));
  const dir = dirname(require.resolve("pdfjs-dist/package.json"));
  const task = pdfjs.getDocument({
    data: bytes.slice(),
    ...PDFJS_DOCUMENT_DEFAULTS,
    useWorkerFetch: false,
    standardFontDataUrl: `${join(dir, "standard_fonts").replaceAll("\\", "/")}/`,
  });
  const doc = await task.promise;
  try {
    const out: ReadPage[] = [];
    for (let n = 1; n <= doc.numPages; n += 1) {
      const page = await doc.getPage(n);
      const ops = await page.getOperatorList();
      const fonts = ops.fnArray.flatMap((fn, i) =>
        fn === pdfjs.OPS.setFont ? [(ops.argsArray[i] as [string])[0]] : [],
      );
      const items = (await page.getTextContent()).items.flatMap((i) =>
        "str" in i && i.str.trim() ? [i] : [],
      );
      const baseline = Math.min(...items.map((i) => i.transform[5] as number));
      const label = items.filter((i) => i.transform[5] === baseline);
      const source = items.filter((i) => i.transform[5] !== baseline);
      out.push({
        source: source.map((i) => i.str).join(""),
        label: label.map((i) => i.str).join(""),
        x: label[0]!.transform[4] as number,
        y: baseline,
        width: label.reduce((sum, i) => sum + i.width, 0),
        font: (page.commonObjs.get(fonts.at(-1)!) as { name: string }).name,
      });
    }
    return out;
  } finally {
    await task.destroy();
  }
}

/** Press a download button and take the file a person would get. */
export async function downloaded(page: Page, name: RegExp) {
  const [download] = await Promise.all([
    page.waitForEvent("download"),
    page.getByRole("button", { name }).click(),
  ]);
  return {
    name: download.suggestedFilename(),
    bytes: new Uint8Array(readFileSync(await download.path())),
  };
}

/** "Download all": the archive's name and each entry, read, in its order. */
export async function downloadedArchive(page: Page) {
  const { name, bytes } = await downloaded(page, /^Download all/);
  const zip = await JSZip.loadAsync(bytes);
  const entries: { name: string; pages: ReadPage[] }[] = [];
  for (const entry of Object.keys(zip.files))
    entries.push({
      name: entry,
      pages: await readNumbered(await zip.file(entry)!.async("uint8array")),
    });
  return { name, entries };
}

/**
 * Labels centered at the foot of the page. Within a point: pdf-lib centers
 * by a width that counts the font's kerning pairs, and pdf.js reports one
 * that does not (0.55 pt apart for "Page 1 of 2" in Times-Italic).
 */
export function expectCentered(pages: ReadPage[]) {
  for (const p of pages) {
    expect(Math.abs(p.x + p.width / 2 - SEQUENCE_PAGE.width / 2)).toBeLessThan(
      1,
    );
    expect(p.y).toBeGreaterThan(10);
    expect(p.y).toBeLessThan(80);
  }
}
